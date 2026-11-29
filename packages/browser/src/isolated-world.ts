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
  frameTree: { frame: { id: string; loaderId?: string } };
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

/** CDP session itself died and must be detached and recreated. */
function isSessionClosedError(error: unknown): boolean {
  const msg = error instanceof Error ? error.message : String(error);
  return /Target closed|Session closed|Session detached|Inspected target navigated or closed/i.test(msg);
}

/** Execution context or frame was superseded mid-navigation while the CDP session stays healthy. */
function isContextDestroyedError(error: unknown): boolean {
  const msg = error instanceof Error ? error.message : String(error);
  return /Cannot find (?:execution )?context|Execution context was destroyed|No frame|frame was detached/i.test(msg);
}

function isTransientCdpError(error: unknown): boolean {
  return isSessionClosedError(error) || isContextDestroyedError(error);
}

/**
 * Manages a dedicated Chromium isolated world (`__webscoop_isolated`) for one
 * page without enabling `Runtime.enable`, without `addInitScript` HTML
 * rewriting, and without leaking bindings or globals into the page's main world.
 */
export class IsolatedWorldBridge {
  private cdp: CdpSessionLike | null = null;
  private lastContextKey: string | null = null;
  private shimInstalled = false;
  private initializing: Promise<number> | null = null;
  private disposed = false;
  private listenersAttached = false;
  private lastError: Error | null = null;

  private readonly bindings = new Map<string, (msg: unknown) => Promise<unknown>>();
  private readonly scripts = new Set<string>();
  private readonly installedBindings = new Set<string>();
  private readonly evaluatedScripts = new Set<string>();
  private readonly errorListeners = new Set<(error: Error) => void>();

  private readonly onFrameNavigated = (frame: Frame): void => {
    if (this.disposed || frame !== this.page.mainFrame()) return;
    if (this.bindings.size === 0 && this.scripts.size === 0) return;
    void this.ensureReady().catch((error) => this.handleBackgroundError(error));
  };

  private readonly onDomContentLoaded = (): void => {
    if (this.disposed) return;
    if (this.bindings.size === 0 && this.scripts.size === 0) return;
    void this.ensureReady().catch((error) => this.handleBackgroundError(error));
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

  /** Subscribe to non-transient injection or isolated-world evaluation errors. Returns an unsubscribe function. */
  onError(listener: (error: Error) => void): () => void {
    this.errorListeners.add(listener);
    return () => this.errorListeners.delete(listener);
  }

  /** Last non-transient injection error, cleared once initialization succeeds on a document. */
  lastInjectionError(): Error | null {
    return this.lastError;
  }

  /** Register an async binding in the isolated world (recorded synchronously). */
  async expose(name: string, fn: (msg: unknown) => Promise<unknown>): Promise<void> {
    this.bindings.set(name, fn);
    this.attachPageListeners();
    try {
      await this.ensureReady();
    } catch (error) {
      this.handleBackgroundError(error);
    }
  }

  /** Register and run a script in the isolated world on this and future documents (recorded synchronously, deduplicated). */
  async inject(source: string): Promise<void> {
    const keyBefore = this.lastContextKey;
    const alreadyInContext = this.scripts.has(source) && this.evaluatedScripts.has(source);
    this.scripts.add(source);
    this.attachPageListeners();
    try {
      const contextId = await this.ensureReady();
      if (alreadyInContext && this.lastContextKey === keyBefore && this.cdp) {
        await this.rawEvaluate(this.cdp, contextId, source);
      }
    } catch (error) {
      this.handleBackgroundError(error);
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
        const frame = tree.frameTree.frame;
        const { executionContextId } = (await cdp.send('Page.createIsolatedWorld', {
          frameId: frame.id,
          worldName: ISOLATED_WORLD_NAME,
          grantUniveralAccess: true,
        })) as CreateIsolatedWorldResult;

        const contextKey = `${frame.id}:${frame.loaderId ?? ''}:${executionContextId}`;
        if (contextKey !== this.lastContextKey) {
          this.resetContextState(contextKey);
        } else if (this.shimInstalled) {
          const alive = await this.rawEvaluate(cdp, executionContextId, 'Boolean(globalThis.__webscoopInstallBinding)');
          if (alive === false) {
            this.resetContextState(contextKey);
          }
        }

        const missingBindings = [...this.bindings.keys()].filter((name) => !this.installedBindings.has(name));
        if (this.bindings.size > 0 && (!this.shimInstalled || missingBindings.length > 0)) {
          if (!this.shimInstalled) {
            await cdp.send('Runtime.addBinding', { name: CDP_BINDING_NAME, executionContextId });
          }
          const installs = missingBindings
            .map((name) => `globalThis.__webscoopInstallBinding(${JSON.stringify(name)});`)
            .join('\n');
          const expr = this.shimInstalled ? installs : `${SHIM_SOURCE}\n${installs}`;
          if (expr) {
            await this.rawEvaluate(cdp, executionContextId, expr);
          }
          this.shimInstalled = true;
          for (const name of missingBindings) this.installedBindings.add(name);
        }

        for (const source of this.scripts) {
          if (this.evaluatedScripts.has(source)) continue;
          await this.rawEvaluate(cdp, executionContextId, source);
          this.evaluatedScripts.add(source);
        }

        this.lastError = null;
        return executionContextId;
      } catch (error) {
        if (attempt === 0 && !this.disposed && !this.page.isClosed()) {
          if (isSessionClosedError(error)) {
            this.resetCdp();
            continue;
          }
          if (isContextDestroyedError(error)) {
            this.resetContextState(null);
            continue;
          }
        }
        throw error;
      }
    }
    throw new Error('failed to initialize isolated world');
  }

  private handleBackgroundError(error: unknown): void {
    if (this.disposed || this.page.isClosed() || isTransientCdpError(error)) return;
    const err = error instanceof Error ? error : new Error(String(error));
    this.lastError = err;
    for (const listener of this.errorListeners) {
      try {
        listener(err);
      } catch {
        // Keep other listeners running.
      }
    }
  }

  private resetContextState(nextKey: string | null): void {
    this.lastContextKey = nextKey;
    this.shimInstalled = false;
    this.installedBindings.clear();
    this.evaluatedScripts.clear();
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
    this.resetContextState(null);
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
