import type {
  ElementRef,
  ExtensionRpcOp,
  ExtensionRpcResultMap,
  ExtensionScope,
  FillOptions,
  Geometry,
  GotoOptions,
  InteractiveSession,
  NextDownloadOptions,
  PageInfo,
  ReadOptions,
  RecorderWindow,
  RequestEvent,
  SavedDownload,
  SelectorCandidate,
  SerializedNode,
  Session,
  SettleOptions,
} from '@webscoop/core';

export interface ExtensionElementRef extends ElementRef {
  readonly domRefId: string;
}

export function isExtensionElementRef(ref: ElementRef): ref is ExtensionElementRef {
  return typeof (ref as Partial<ExtensionElementRef>).domRefId === 'string';
}

export type ExtensionRpcCaller = <M extends ExtensionRpcOp['method']>(
  op: Extract<ExtensionRpcOp, { method: M }>,
  timeoutMs?: number,
) => Promise<ExtensionRpcResultMap[M]>;

export interface RemoteExtensionSessionContext {
  readonly publicTabId: string;
  getOrigin(): string;
  getScope(): ExtensionScope;
  getUrl(): string;
  getTitle(): string;
  updatePageInfo(url: string, title: string): void;
  isClosed(): boolean;
  callRpc: ExtensionRpcCaller;
}

/**
 * `Session` / `InteractiveSession` adapter backed by a live browser tab over
 * the WebExtension Native Messaging RPC link.
 */
export class RemoteExtensionSession implements InteractiveSession {
  private readonly closedListeners = new Set<() => void>();

  constructor(private readonly ctx: RemoteExtensionSessionContext) {}

  get publicTabId(): string {
    return this.ctx.publicTabId;
  }

  notifyClosed(): void {
    for (const cb of this.closedListeners) cb();
    this.closedListeners.clear();
  }

  private domRefIdOf(ref: ElementRef): string {
    if (!isExtensionElementRef(ref)) {
      throw new Error(`invalid extension element reference: ${ref.description}`);
    }
    return ref.domRefId;
  }

  async resolveDomRef(domRefId: string): Promise<ExtensionElementRef | null> {
    return await this.ctx.callRpc({
      method: 'resolveDomRef',
      scope: this.ctx.getScope(),
      boundOrigin: this.ctx.getOrigin(),
      domRefId,
    });
  }

  async goto(url: string, opts: GotoOptions): Promise<PageInfo> {
    const info = await this.ctx.callRpc(
      {
        method: 'goto',
        boundOrigin: this.ctx.getOrigin(),
        url,
        timeoutMs: opts.timeoutMs,
      },
      opts.timeoutMs,
    );
    this.ctx.updatePageInfo(info.url, info.title);
    return info;
  }

  async back(timeoutMs = 30_000): Promise<PageInfo> {
    const info = await this.ctx.callRpc(
      {
        method: 'back',
        boundOrigin: this.ctx.getOrigin(),
        timeoutMs,
      },
      timeoutMs,
    );
    this.ctx.updatePageInfo(info.url, info.title);
    return info;
  }

  async resolve(candidate: SelectorCandidate, within?: ElementRef): Promise<ElementRef[]> {
    const withinDomRefId = within ? this.domRefIdOf(within) : undefined;
    return await this.ctx.callRpc({
      method: 'resolve',
      scope: this.ctx.getScope(),
      boundOrigin: this.ctx.getOrigin(),
      candidate,
      ...(withinDomRefId ? { withinDomRefId } : {}),
    });
  }

  async read(ref: ElementRef, opts: ReadOptions): Promise<string> {
    return await this.ctx.callRpc({
      method: 'read',
      scope: this.ctx.getScope(),
      boundOrigin: this.ctx.getOrigin(),
      domRefId: this.domRefIdOf(ref),
      mode: opts.mode,
      ...(opts.attr !== undefined ? { attr: opts.attr } : {}),
    });
  }

  async readValue(ref: ElementRef): Promise<string> {
    return await this.ctx.callRpc({
      method: 'read',
      scope: this.ctx.getScope(),
      boundOrigin: this.ctx.getOrigin(),
      domRefId: this.domRefIdOf(ref),
      mode: 'value',
    });
  }

  async same(a: ElementRef, b: ElementRef): Promise<boolean> {
    return await this.ctx.callRpc({
      method: 'same',
      boundOrigin: this.ctx.getOrigin(),
      a: this.domRefIdOf(a),
      b: this.domRefIdOf(b),
    });
  }

  async isEnabled(ref: ElementRef): Promise<boolean> {
    return await this.ctx.callRpc({
      method: 'isEnabled',
      scope: this.ctx.getScope(),
      boundOrigin: this.ctx.getOrigin(),
      domRefId: this.domRefIdOf(ref),
    });
  }

  async matches(ref: ElementRef, selector: string): Promise<boolean> {
    return await this.ctx.callRpc({
      method: 'matches',
      scope: this.ctx.getScope(),
      boundOrigin: this.ctx.getOrigin(),
      domRefId: this.domRefIdOf(ref),
      selector,
    });
  }

  async snapshot(within?: ElementRef): Promise<SerializedNode> {
    const withinDomRefId = within ? this.domRefIdOf(within) : undefined;
    return await this.ctx.callRpc({
      method: 'snapshot',
      scope: this.ctx.getScope(),
      boundOrigin: this.ctx.getOrigin(),
      ...(withinDomRefId ? { withinDomRefId } : {}),
    });
  }

  async frameRoot(): Promise<ElementRef | null> {
    return null;
  }

  async click(ref: ElementRef, opts?: { visual?: boolean; label?: string }): Promise<void> {
    await this.ctx.callRpc({
      method: 'click',
      scope: this.ctx.getScope(),
      boundOrigin: this.ctx.getOrigin(),
      domRefId: this.domRefIdOf(ref),
      ...(opts?.visual !== undefined ? { visual: opts.visual } : {}),
      ...(opts?.label !== undefined ? { label: opts.label } : {}),
    });
  }

  async hover(): Promise<void> {
    // No-op on synthetic extension session.
  }

  async fill(ref: ElementRef, value: string, opts?: FillOptions & { visual?: boolean; label?: string }): Promise<void> {
    await this.ctx.callRpc({
      method: 'fill',
      scope: this.ctx.getScope(),
      boundOrigin: this.ctx.getOrigin(),
      domRefId: this.domRefIdOf(ref),
      value,
      ...(opts?.visual !== undefined ? { visual: opts.visual } : {}),
      ...(opts?.label !== undefined ? { label: opts.label } : {}),
    });
  }

  async press(key: string, ref?: ElementRef, opts?: { visual?: boolean; label?: string }): Promise<void> {
    const domRefId = ref ? this.domRefIdOf(ref) : undefined;
    await this.ctx.callRpc({
      method: 'press',
      scope: this.ctx.getScope(),
      boundOrigin: this.ctx.getOrigin(),
      key,
      ...(domRefId ? { domRefId } : {}),
      ...(opts?.visual !== undefined ? { visual: opts.visual } : {}),
      ...(opts?.label !== undefined ? { label: opts.label } : {}),
    });
  }

  async scrollToBottom(ref?: ElementRef): Promise<void> {
    const domRefId = ref ? this.domRefIdOf(ref) : undefined;
    await this.ctx.callRpc({
      method: 'scroll',
      boundOrigin: this.ctx.getOrigin(),
      direction: 'bottom',
      ...(domRefId ? { domRefId } : {}),
    });
  }

  async scrollBy(direction: 'down' | 'up'): Promise<void> {
    await this.ctx.callRpc({
      method: 'scroll',
      boundOrigin: this.ctx.getOrigin(),
      direction,
    });
  }

  async settle(opts: SettleOptions): Promise<PageInfo> {
    const info = await this.ctx.callRpc(
      {
        method: 'pageInfo',
        boundOrigin: this.ctx.getOrigin(),
      },
      opts.timeoutMs,
    );
    this.ctx.updatePageInfo(info.url, info.title);
    return info;
  }

  async url(): Promise<string> {
    try {
      const info = await this.ctx.callRpc({
        method: 'pageInfo',
        boundOrigin: this.ctx.getOrigin(),
      });
      this.ctx.updatePageInfo(info.url, info.title);
      return info.url;
    } catch {
      return this.ctx.getUrl();
    }
  }

  async title(): Promise<string> {
    try {
      const info = await this.ctx.callRpc({
        method: 'pageInfo',
        boundOrigin: this.ctx.getOrigin(),
      });
      this.ctx.updatePageInfo(info.url, info.title);
      return info.title;
    } catch {
      return this.ctx.getTitle();
    }
  }

  async pageText(): Promise<string> {
    return await this.ctx.callRpc({
      method: 'pageText',
      scope: this.ctx.getScope(),
      boundOrigin: this.ctx.getOrigin(),
    });
  }

  async wait(opts: { text?: string; url?: string; ms?: number; timeoutMs?: number }): Promise<void> {
    const timeoutMs = opts.timeoutMs ?? 30_000;
    const info = await this.ctx.callRpc(
      {
        method: 'wait',
        scope: this.ctx.getScope(),
        boundOrigin: this.ctx.getOrigin(),
        ...(opts.text !== undefined ? { text: opts.text } : {}),
        ...(opts.url !== undefined ? { url: opts.url } : {}),
        ...(opts.ms !== undefined ? { ms: opts.ms } : {}),
        timeoutMs,
      },
      timeoutMs + 5_000,
    );
    this.ctx.updatePageInfo(info.url, info.title);
  }

  async geometry(ref: ElementRef): Promise<Geometry> {
    return await this.ctx.callRpc({
      method: 'geometry',
      scope: this.ctx.getScope(),
      boundOrigin: this.ctx.getOrigin(),
      domRefId: this.domRefIdOf(ref),
    });
  }

  async evaluate(source: string): Promise<unknown> {
    return await this.ctx.callRpc({
      method: 'eval',
      boundOrigin: this.ctx.getOrigin(),
      expression: source,
    });
  }

  async focus(): Promise<void> {}
  async setTitle(): Promise<void> {}
  onPopup(_cb: (popup: Session) => void): () => void {
    return () => {};
  }
  isClosed(): boolean {
    return this.ctx.isClosed();
  }
  downloadMark(): number {
    return 0;
  }
  async nextDownload(_opts: NextDownloadOptions): Promise<SavedDownload> {
    throw new Error('downloads are not supported on attached extension tabs');
  }
  onDownload(_cb: (download: SavedDownload) => void): () => void {
    return () => {};
  }
  async settleDownloads(): Promise<void> {}
  onRequest(_listener: (event: RequestEvent) => void): () => void {
    return () => {};
  }
  async inject(): Promise<void> {}
  async expose(): Promise<void> {}
  onWindow(_cb: (win: RecorderWindow) => void): () => void {
    return () => {};
  }
  async dispatch(): Promise<void> {}
  onNavigated(_cb: (url: string) => void): () => void {
    return () => {};
  }
  onClosed(cb: () => void): () => void {
    this.closedListeners.add(cb);
    return () => this.closedListeners.delete(cb);
  }
  async close(): Promise<void> {
    this.notifyClosed();
  }
}
