import type { BrowserContext, CDPSession, Frame, Page } from 'playwright';

/** Name of the dedicated Chromium isolated world used for injected scripts and bindings. */
export const ISOLATED_WORLD_NAME = '__webscoop_isolated';

/** Internal CDP binding name scoped strictly to the isolated world's execution context. */
export const CDP_BINDING_NAME = '__webscoopCdpSend';

export interface CdpSessionLike {
  send(method: string, params?: Record<string, unknown>): Promise<unknown>;
  on(event: string, listener: (payload: unknown) => void): void;
  off?(event: string, listener: (payload: unknown) => void): void;
  detach?(): Promise<void>;
}

export interface ContextLike {
  newCDPSession(page: Page): Promise<CdpSessionLike>;
}

interface BindingCallEvent {
  name: string;
  payload: string;
  executionContextId: number;
}

interface FrameTreeResult {
  frameTree: { frame: { id: string } };
}

interface CreateIsolatedWorldResult {
  executionContextId: number;
}

interface RuntimeEvaluateResult {
  result?: { value?: unknown; description?: string };
  exceptionDetails?: {
    text?: string;
    exception?: { description?: string; value?: unknown };
  };
}

/**
 * Installed once per isolated world context: turns the synchronous string-only
 * CDP binding (`__webscoopCdpSend`) into async `window[name](payload)` helpers.
 */
const SHIM_SOURCE = `(() => {
  if (globalThis.__webscoopInstallBinding) return;
  let nextSeq = 0;
  const pending = new Map();
  globalThis.__webscoopResolveBinding = (seq, ok, value) => {
    const entry = pending.get(seq);
    if (!entry) return;
    pending.delete(seq);
    if (ok) entry.resolve(value);
    else entry.reject(new Error(String(value)));
  };
  globalThis.__webscoopInstallBinding = (name) => {
    globalThis[name] = (payload) => new Promise((resolve, reject) => {
      const seq = ++nextSeq;
      pending.set(seq, { resolve, reject });
      try {
        globalThis[${JSON.stringify(CDP_BINDING_NAME)}](JSON.stringify({ name, seq, payload }));
      } catch (err) {
        pending.delete(seq);
        reject(err);
      }
    });
  };
})();`;

function formatException(details: NonNullable<RuntimeEvaluateResult['exceptionDetails']>): string {
  const desc = details.exception?.description;
  if (typeof desc === 'string' && desc.length > 0) return desc;
  const val = details.exception?.value;
  if (val !== undefined) return String(val);
  return details.text || 'Evaluation failed';
}

function isDetachedCdpError(error: unknown): boolean {
  const msg = error instanceof Error ? error.message : String(error);
  return /Target closed|Session closed|detached|Cannot find context|Execution context was destroyed|No frame/i.test(msg);
}

/**
 * Manages a dedicated Chromium isolated world (`__webscoop_isolated`) for one
 * page without enabling `Runtime.enable`, without `addInitScript` HTML
 * rewriting, and without leaking bindings or globals into the page's main world.
 */
export class IsolatedWorldBridge {
  private cdp: CdpSessionLike | null = null;
  private lastContextId: number | null = null;
  private shimInstalled = false;
  private initializing: Promise<number> | null = null;
  private disposed = false;
  private listenersAttached = false;

  private readonly bindings = new Map<string, (msg: unknown) => Promise<unknown>>();
  private readonly scripts = new Set<string>();
  private readonly installedBindings = new Set<string>();
  private readonly evaluatedScripts = new Set<string>();

  private readonly onFrameNavigated = (frame: Frame): void => {
    if (this.disposed || frame !== this.page.mainFrame()) return;
    if (this.bindings.size === 0 && this.scripts.size === 0) return;
    void this.ensureReady().catch(() => {});
  };

  private readonly onDomContentLoaded = (): void => {
    if (this.disposed) return;
    if (this.bindings.size === 0 && this.scripts.size === 0) return;
    void this.ensureReady().catch(() => {});
  };

  private readonly onClose = (): void => {
    this.dispose();
  };

  private readonly onBindingCalled = (raw: unknown): void => {
    const event = raw as BindingCallEvent;
    if (this.disposed || event.name !== CDP_BINDING_NAME) return;
    let parsed: { name: string; seq: number; payload: unknown };
    try {
      parsed = JSON.parse(event.payload) as { name: string; seq: number; payload: unknown };
    } catch {
      return;
    }
    const handler = this.bindings.get(parsed.name);
    const cdp = this.cdp;
    if (!cdp) return;
    const settle = (ok: boolean, value: unknown) => {
      if (this.disposed || this.cdp !== cdp) return;
      const encoded = value === undefined ? 'undefined' : JSON.stringify(value);
      const expr = `globalThis.__webscoopResolveBinding?.(${parsed.seq}, ${ok ? 'true' : 'false'}, ${encoded})`;
      void cdp.send('Runtime.evaluate', { contextId: event.executionContextId, expression: expr }).catch(() => {});
    };
    if (!handler) {
      settle(false, `unknown binding: ${parsed.name}`);
      return;
    }
    Promise.resolve()
      .then(() => handler(parsed.payload))
      .then(
        (result) => settle(true, result),
        (err: unknown) => settle(false, err instanceof Error ? err.message : String(err)),
      );
  };

  constructor(
    private readonly context: BrowserContext | ContextLike,
    private readonly page: Page,
  ) {}

  /** Register an async binding in the isolated world (recorded synchronously). */
  async expose(name: string, fn: (msg: unknown) => Promise<unknown>): Promise<void> {
    this.bindings.set(name, fn);
    this.attachPageListeners();
    try {
      await this.ensureReady();
    } catch {
      // Mid-navigation or already closing; the next navigation event will attach it.
    }
  }

  /** Register and run a script in the isolated world on this and future documents (recorded synchronously, deduplicated). */
  async inject(source: string): Promise<void> {
    const alreadyEvaluated = this.scripts.has(source) && this.evaluatedScripts.has(source);
    this.scripts.add(source);
    this.attachPageListeners();
    try {
      const contextId = await this.ensureReady();
      if (alreadyEvaluated && this.cdp) {
        await this.rawEvaluate(this.cdp, contextId, source);
      }
    } catch {
      // Mid-navigation or already closing; the next navigation event will inject it.
    }
  }

  /** Evaluate an expression in the current document's isolated world after all bindings and injected scripts are ready. */
  async evaluate(expression: string): Promise<unknown> {
    this.attachPageListeners();
    const contextId = await this.ensureReady();
    const cdp = this.cdp;
    if (!cdp) throw new Error('isolated world session is not available');
    return this.rawEvaluate(cdp, contextId, expression);
  }

  /** Snapshot of registered binding names (for popup carry-over). */
  bindingNames(): string[] {
    return [...this.bindings.keys()];
  }

  /** Snapshot of registered scripts in insertion order (for popup carry-over). */
  injectedScripts(): string[] {
    return [...this.scripts];
  }

  /** Detach page and CDP listeners. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.listenersAttached) {
      this.page.off('framenavigated', this.onFrameNavigated);
      this.page.off('domcontentloaded', this.onDomContentLoaded);
      this.page.off('close', this.onClose);
      this.listenersAttached = false;
    }
    const cdp = this.cdp;
    this.cdp = null;
    if (cdp) {
      cdp.off?.('Runtime.bindingCalled', this.onBindingCalled);
      void cdp.detach?.().catch(() => {});
    }
  }

  private attachPageListeners(): void {
    if (this.listenersAttached || this.disposed) return;
    this.listenersAttached = true;
    this.page.on('framenavigated', this.onFrameNavigated);
    this.page.on('domcontentloaded', this.onDomContentLoaded);
    this.page.on('close', this.onClose);
  }

  /** Serialize initialization so concurrent navigation/inject/evaluate calls share one pass per document. */
  private async ensureReady(): Promise<number> {
    if (this.disposed) throw new Error('isolated world closed');
    while (this.initializing) {
      await this.initializing.catch(() => {});
      if (this.disposed) throw new Error('isolated world closed');
    }
    const task = this.initCurrentDocument();
    this.initializing = task;
    try {
      return await task;
    } finally {
      if (this.initializing === task) this.initializing = null;
    }
  }

  private async initCurrentDocument(): Promise<number> {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const cdp = await this.getCdp();
        const tree = (await cdp.send('Page.getFrameTree')) as FrameTreeResult;
        const frameId = tree.frameTree.frame.id;
        const { executionContextId } = (await cdp.send('Page.createIsolatedWorld', {
          frameId,
          worldName: ISOLATED_WORLD_NAME,
          grantUniveralAccess: true,
        })) as CreateIsolatedWorldResult;

        if (executionContextId !== this.lastContextId) {
          this.lastContextId = executionContextId;
          this.shimInstalled = false;
          this.installedBindings.clear();
          this.evaluatedScripts.clear();
        }

        if (this.bindings.size > 0 && !this.shimInstalled) {
          await cdp.send('Runtime.addBinding', { name: CDP_BINDING_NAME, executionContextId });
          await this.rawEvaluate(cdp, executionContextId, SHIM_SOURCE);
          this.shimInstalled = true;
        }

        for (const name of this.bindings.keys()) {
          if (this.installedBindings.has(name)) continue;
          await this.rawEvaluate(cdp, executionContextId, `globalThis.__webscoopInstallBinding(${JSON.stringify(name)})`);
          this.installedBindings.add(name);
        }

        for (const source of this.scripts) {
          if (this.evaluatedScripts.has(source)) continue;
          await this.rawEvaluate(cdp, executionContextId, source);
          this.evaluatedScripts.add(source);
        }

        return executionContextId;
      } catch (error) {
        if (attempt === 0 && !this.disposed && !this.page.isClosed() && isDetachedCdpError(error)) {
          this.resetCdp();
          continue;
        }
        throw error;
      }
    }
    throw new Error('failed to initialize isolated world');
  }

  private async getCdp(): Promise<CdpSessionLike> {
    if (this.cdp) return this.cdp;
    const cdp = (await this.context.newCDPSession(this.page)) as CDPSession | CdpSessionLike;
    if (this.disposed) {
      void cdp.detach?.().catch(() => {});
      throw new Error('isolated world closed');
    }
    cdp.on('Runtime.bindingCalled', this.onBindingCalled);
    this.cdp = cdp;
    return cdp;
  }

  private resetCdp(): void {
    const old = this.cdp;
    this.cdp = null;
    this.lastContextId = null;
    this.shimInstalled = false;
    this.installedBindings.clear();
    this.evaluatedScripts.clear();
    if (old) {
      old.off?.('Runtime.bindingCalled', this.onBindingCalled);
      void old.detach?.().catch(() => {});
    }
  }

  private async rawEvaluate(cdp: CdpSessionLike, contextId: number, expression: string): Promise<unknown> {
    const res = (await cdp.send('Runtime.evaluate', {
      contextId,
      expression,
      returnByValue: true,
      awaitPromise: true,
    })) as RuntimeEvaluateResult;
    if (res?.exceptionDetails) {
      throw new Error(formatException(res.exceptionDetails));
    }
    return res?.result?.value;
  }
}
