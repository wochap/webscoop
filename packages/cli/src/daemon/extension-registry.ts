import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import {
  EXTENSION_CLAIM_TTL_MS,
  validateExtensionScope,
  type ExtensionBrowserFamily,
  type ExtensionClaimState,
  type ExtensionMode,
  type ExtensionRevokeReason,
  type ExtensionRpcOp,
  type ExtensionRpcResultMap,
  type ExtensionScope,
  type ExtensionToDaemonMessage,
} from '@webscoop/core';
import { RemoteExtensionSession } from './extension-session';
import type { ServerLink, TabSummary } from './protocol';
import type { InteractiveTab } from './scheduler';

export interface AttachedExtensionTab {
  readonly publicTabId: string;
  token: string;
  readonly browserTabId: number;
  readonly browser: ExtensionBrowserFamily;
  readonly origin: string;
  url: string;
  title: string;
  mode: ExtensionMode;
  scope: ExtensionScope;
  claimState: ExtensionClaimState;
  claimExpiresAt: number;
  claimTimer: NodeJS.Timeout | undefined;
  lastActiveAt: number;
  closed: boolean;
  readonly link: ServerLink;
  readonly session: RemoteExtensionSession;
  readonly interactiveTab: InteractiveTab;
}

export type ExtensionTargetResolution =
  | { kind: 'attached'; entry: AttachedExtensionTab }
  | { kind: 'requires-token'; publicTabId: string }
  | { kind: 'revoked'; message: string }
  | { kind: 'none' };

export interface ExtensionRegistryOptions {
  /** Clock, injectable for tests. */
  now?: () => number;
  /** Unclaimed Claim TTL in ms. Default 180000 (3 minutes). */
  claimTtlMs?: number;
  /** Idle active session timeout in ms. Default 1800000 (30 minutes). */
  idleTabTimeoutMs?: number;
  /** Default per-RPC timeout in ms. Default 30000. */
  rpcTimeoutMs?: number;
  /** Called whenever the set of attached tabs transitions to empty. */
  onEmpty?: () => void;
  /** Called when a tab is attached (keeps daemon alive). */
  onAttached?: () => void;
}

interface PendingRpc {
  publicTabId: string;
  link: ServerLink;
  timer: NodeJS.Timeout;
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
}

const MAX_REVOKED_HISTORY = 128;

function generateCapabilityToken(): string {
  return `ws_${randomBytes(12).toString('hex')}`;
}

function constantTimeEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

/** Parse and validate an `http:` or `https:` URL's origin; returns null for other schemes. */
export function parseHttpOrigin(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    if (!parsed.origin || parsed.origin === 'null') return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

function revokeMessage(reason: ExtensionRevokeReason, origin: string): string {
  switch (reason) {
    case 'origin-changed':
      return `capability token revoked: tab left its bound origin (${origin})`;
    case 'claim-expired':
      return 'capability token expired unused after the 3-minute claim window';
    case 'rotated':
      return 'capability token was rotated; request the new token from the user';
    case 'agent-closed':
      return 'capability token was disconnected';
    case 'idle-timeout':
      return 'capability token expired due to inactivity';
    case 'tab-closed':
      return 'capability token revoked: browser tab was closed';
    case 'host-disconnected':
      return 'capability token revoked: browser extension disconnected';
    case 'daemon-stopped':
      return 'capability token revoked: daemon stopped';
    case 'user-disconnected':
    default:
      return 'capability token was revoked by the user';
  }
}

/**
 * Tracks browser extension tabs attached over Native Messaging, manages their
 * capability token lifecycle (3m Claim TTL -> active session, rotation, origin
 * revocation), and correlates daemon-to-extension RPC calls.
 */
export class ExtensionRegistry {
  private readonly entries = new Map<string, AttachedExtensionTab>();
  private readonly pendingRpcs = new Map<string, PendingRpc>();
  private readonly revokedTokens = new Map<string, string>();
  private readonly now: () => number;
  private readonly claimTtlMs: number;
  private readonly idleTabTimeoutMs: number;
  private readonly rpcTimeoutMs: number;
  private nextPublicId = 0;
  private reaperTimer: NodeJS.Timeout | undefined;

  constructor(private readonly opts: ExtensionRegistryOptions = {}) {
    this.now = opts.now ?? Date.now;
    this.claimTtlMs = opts.claimTtlMs ?? EXTENSION_CLAIM_TTL_MS;
    this.idleTabTimeoutMs = opts.idleTabTimeoutMs ?? 1_800_000;
    this.rpcTimeoutMs = opts.rpcTimeoutMs ?? 30_000;
    this.reaperTimer = setInterval(() => this.reapIdle(), Math.min(this.idleTabTimeoutMs, 60_000));
    this.reaperTimer.unref?.();
  }

  get empty(): boolean {
    return this.entries.size === 0;
  }

  get size(): number {
    return this.entries.size;
  }

  /** Handle an incoming `ext.*` message from a `native-host` link. */
  handleMessage(link: ServerLink, msg: ExtensionToDaemonMessage): void {
    switch (msg.type) {
      case 'ext.hello':
        break;

      case 'ext.ping':
        link.send({ type: 'ext.pong', ...(msg.requestId ? { requestId: msg.requestId } : {}) });
        break;

      case 'ext.share': {
        const origin = parseHttpOrigin(msg.url);
        if (!origin || origin !== msg.origin) {
          link.send({
            type: 'ext.error',
            requestId: msg.requestId,
            message: `cannot share tab with non-http(s) or mismatched origin: ${msg.url}`,
          });
          return;
        }
        const scopeError = validateExtensionScope(msg.scope);
        if (scopeError) {
          link.send({ type: 'ext.error', requestId: msg.requestId, message: scopeError });
          return;
        }
        // Replace any existing share for the same link + browserTabId.
        for (const existing of [...this.entries.values()]) {
          if (existing.link === link && existing.browserTabId === msg.browserTabId) {
            this.revokeEntry(existing, 'user-disconnected', false);
          }
        }
        const publicTabId = `ext_${++this.nextPublicId}`;
        const token = generateCapabilityToken();
        const now = this.now();
        const claimExpiresAt = now + this.claimTtlMs;

        const entry: AttachedExtensionTab = {
          publicTabId,
          token,
          browserTabId: msg.browserTabId,
          browser: msg.browser,
          origin,
          url: msg.url,
          title: msg.title,
          mode: msg.mode,
          scope: msg.scope,
          claimState: 'unclaimed',
          claimExpiresAt,
          claimTimer: undefined,
          lastActiveAt: now,
          closed: false,
          link,
          session: null as unknown as RemoteExtensionSession,
          interactiveTab: null as unknown as InteractiveTab,
        };

        const session = new RemoteExtensionSession({
          publicTabId,
          getOrigin: () => entry.origin,
          getScope: () => entry.scope,
          getUrl: () => entry.url,
          getTitle: () => entry.title,
          updatePageInfo: (url, title) => {
            const nextOrigin = parseHttpOrigin(url);
            if (!nextOrigin || nextOrigin !== entry.origin) {
              this.revokeEntry(entry, 'origin-changed', true);
              return;
            }
            entry.url = url;
            entry.title = title;
            entry.interactiveTab.outlineUrl = url;
            entry.interactiveTab.title = title;
          },
          isClosed: () => entry.closed,
          callRpc: (op, timeoutMs) => this.callRpc(entry, op, timeoutMs),
        });

        const interactiveTab: InteractiveTab = {
          tabId: publicTabId,
          profile: 'extension',
          profileDir: '',
          session,
          visual: true,
          isPopup: false,
          lastOutline: null,
          outlineUrl: msg.url,
          history: [msg.url],
          lastActiveAt: now,
          lock: Promise.resolve(),
          title: msg.title,
        };

        (entry as { session: RemoteExtensionSession }).session = session;
        (entry as { interactiveTab: InteractiveTab }).interactiveTab = interactiveTab;

        this.armClaimTimer(entry);
        this.entries.set(publicTabId, entry);
        this.opts.onAttached?.();

        link.send({
          type: 'ext.shared',
          requestId: msg.requestId,
          publicTabId,
          token,
          state: entry.claimState,
          claimExpiresAt,
          mode: entry.mode,
          scope: entry.scope,
          origin: entry.origin,
        });
        break;
      }

      case 'ext.update': {
        const entry = this.entries.get(msg.publicTabId);
        if (!entry || entry.link !== link) {
          link.send({ type: 'ext.error', requestId: msg.requestId, message: `unknown extension tab: ${msg.publicTabId}` });
          return;
        }
        if (msg.scope !== undefined) {
          const scopeError = validateExtensionScope(msg.scope);
          if (scopeError) {
            link.send({ type: 'ext.error', requestId: msg.requestId, message: scopeError });
            return;
          }
          entry.scope = msg.scope;
          entry.interactiveTab.lastOutline = null;
        }
        if (msg.mode !== undefined) {
          entry.mode = msg.mode;
        }
        if (msg.url !== undefined) {
          const nextOrigin = parseHttpOrigin(msg.url);
          if (!nextOrigin || nextOrigin !== entry.origin) {
            this.revokeEntry(entry, 'origin-changed', true);
            return;
          }
          if (entry.url !== msg.url) {
            entry.interactiveTab.lastOutline = null;
          }
          entry.url = msg.url;
          entry.interactiveTab.outlineUrl = msg.url;
        }
        if (msg.title !== undefined) {
          entry.title = msg.title;
          entry.interactiveTab.title = msg.title;
        }
        link.send({
          type: 'ext.session.updated',
          requestId: msg.requestId,
          publicTabId: entry.publicTabId,
          state: entry.claimState,
          mode: entry.mode,
          scope: entry.scope,
          url: entry.url,
          title: entry.title,
        });
        break;
      }

      case 'ext.rotate': {
        const entry = this.entries.get(msg.publicTabId);
        if (!entry || entry.link !== link) {
          link.send({ type: 'ext.error', requestId: msg.requestId, message: `unknown extension tab: ${msg.publicTabId}` });
          return;
        }
        this.rememberRevoked(entry.token, revokeMessage('rotated', entry.origin));
        clearTimeout(entry.claimTimer);
        entry.token = generateCapabilityToken();
        entry.claimState = 'unclaimed';
        entry.claimExpiresAt = this.now() + this.claimTtlMs;
        entry.interactiveTab.lastOutline = null;
        this.armClaimTimer(entry);
        link.send({
          type: 'ext.session.updated',
          requestId: msg.requestId,
          publicTabId: entry.publicTabId,
          state: entry.claimState,
          mode: entry.mode,
          scope: entry.scope,
          token: entry.token,
          claimExpiresAt: entry.claimExpiresAt,
          url: entry.url,
          title: entry.title,
        });
        break;
      }

      case 'ext.revoke': {
        const entry = this.entries.get(msg.publicTabId);
        if (!entry || entry.link !== link) return;
        this.revokeEntry(entry, msg.reason, true);
        break;
      }

      case 'ext.rpc.result': {
        const pending = this.pendingRpcs.get(msg.requestId);
        if (!pending || pending.link !== link) return;
        this.pendingRpcs.delete(msg.requestId);
        clearTimeout(pending.timer);
        if (msg.ok) {
          pending.resolve(msg.result);
        } else {
          if (msg.code === 'ORIGIN_CHANGED') {
            const entry = this.entries.get(pending.publicTabId);
            if (entry) this.revokeEntry(entry, 'origin-changed', true);
          }
          pending.reject(new Error(msg.error));
        }
        break;
      }
    }
  }

  /** Called when a `native-host` link closes: revoke every tab owned by that link. */
  handleLinkClose(link: ServerLink): void {
    let changed = false;
    for (const entry of [...this.entries.values()]) {
      if (entry.link === link) {
        this.revokeEntry(entry, 'host-disconnected', false);
        changed = true;
      }
    }
    for (const [id, pending] of [...this.pendingRpcs.entries()]) {
      if (pending.link === link) {
        this.pendingRpcs.delete(id);
        clearTimeout(pending.timer);
        pending.reject(new Error('browser extension disconnected'));
      }
    }
    if (changed && this.empty) this.opts.onEmpty?.();
  }

  /** Resolve a CLI `<tab>` argument against attached extension tabs using constant-time token lookup. */
  resolveTarget(target: string): ExtensionTargetResolution {
    if (this.entries.has(target) || /^ext_\d+$/.test(target)) {
      return { kind: 'requires-token', publicTabId: target };
    }
    let matched: AttachedExtensionTab | null = null;
    for (const entry of this.entries.values()) {
      if (constantTimeEquals(entry.token, target)) {
        matched = entry;
      }
    }
    if (matched) return { kind: 'attached', entry: matched };
    for (const [revokedToken, message] of this.revokedTokens.entries()) {
      if (constantTimeEquals(revokedToken, target)) {
        return { kind: 'revoked', message };
      }
    }
    return { kind: 'none' };
  }

  /** Transition an unclaimed token to `active` on first valid agent command. */
  claim(entry: AttachedExtensionTab): void {
    entry.lastActiveAt = this.now();
    entry.interactiveTab.lastActiveAt = entry.lastActiveAt;
    if (entry.claimState === 'unclaimed') {
      clearTimeout(entry.claimTimer);
      entry.claimTimer = undefined;
      entry.claimState = 'active';
      entry.link.send({
        type: 'ext.session.updated',
        publicTabId: entry.publicTabId,
        state: 'active',
        mode: entry.mode,
        scope: entry.scope,
        url: entry.url,
        title: entry.title,
      });
    }
  }

  /** Disconnect an attached extension tab by its capability token without closing the user's browser tab. */
  disconnectByToken(token: string, reason: ExtensionRevokeReason = 'agent-closed'): string | null {
    const res = this.resolveTarget(token);
    if (res.kind !== 'attached') return null;
    const publicTabId = res.entry.publicTabId;
    this.revokeEntry(res.entry, reason, true);
    return publicTabId;
  }

  /** Revoke an attached tab by public ID (e.g. when cross-origin detected). */
  revokeByPublicId(publicTabId: string, reason: ExtensionRevokeReason): boolean {
    const entry = this.entries.get(publicTabId);
    if (!entry) return false;
    this.revokeEntry(entry, reason, true);
    return true;
  }

  /** Locked tab metadata for `webscoop tabs` and `webscoop daemon status` (never includes `ws_...`). */
  summaries(): TabSummary[] {
    return [...this.entries.values()].map((e) => ({
      tabId: e.publicTabId,
      profile: 'extension',
      url: e.url,
      title: e.title,
      isPopup: false,
      requiresToken: true,
      browser: e.browser,
      mode: e.mode,
      scope: e.scope,
      claimState: e.claimState,
    }));
  }

  /** Reap active extension tabs that exceeded `idleTabTimeoutMs`. */
  reapIdle(): string[] {
    const now = this.now();
    const reaped: string[] = [];
    for (const entry of [...this.entries.values()]) {
      if (entry.claimState === 'active' && now - entry.lastActiveAt >= this.idleTabTimeoutMs) {
        reaped.push(entry.publicTabId);
        this.revokeEntry(entry, 'idle-timeout', true);
      }
    }
    return reaped;
  }

  /** Stop all timers and revoke every attached tab (on daemon stop). */
  stopAll(): void {
    clearInterval(this.reaperTimer);
    for (const entry of [...this.entries.values()]) {
      this.revokeEntry(entry, 'daemon-stopped', true);
    }
  }

  private armClaimTimer(entry: AttachedExtensionTab): void {
    clearTimeout(entry.claimTimer);
    entry.claimTimer = setTimeout(() => {
      if (this.entries.get(entry.publicTabId) === entry && entry.claimState === 'unclaimed') {
        this.revokeEntry(entry, 'claim-expired', true);
      }
    }, this.claimTtlMs);
    entry.claimTimer.unref?.();
  }

  private rememberRevoked(token: string, message: string): void {
    if (this.revokedTokens.size >= MAX_REVOKED_HISTORY) {
      const oldest = this.revokedTokens.keys().next().value;
      if (oldest !== undefined) this.revokedTokens.delete(oldest);
    }
    this.revokedTokens.set(token, message);
  }

  private revokeEntry(entry: AttachedExtensionTab, reason: ExtensionRevokeReason, notifyExtension: boolean): void {
    if (entry.closed) return;
    entry.closed = true;
    clearTimeout(entry.claimTimer);
    entry.claimTimer = undefined;
    this.entries.delete(entry.publicTabId);
    const message = revokeMessage(reason, entry.origin);
    this.rememberRevoked(entry.token, message);
    entry.session.notifyClosed();

    for (const [id, pending] of [...this.pendingRpcs.entries()]) {
      if (pending.publicTabId === entry.publicTabId) {
        this.pendingRpcs.delete(id);
        clearTimeout(pending.timer);
        pending.reject(new Error(message));
      }
    }

    if (notifyExtension) {
      entry.link.send({
        type: 'ext.session.expired',
        publicTabId: entry.publicTabId,
        reason,
        message,
      });
    }
    if (this.empty) this.opts.onEmpty?.();
  }

  private callRpc<M extends ExtensionRpcOp['method']>(
    entry: AttachedExtensionTab,
    op: Extract<ExtensionRpcOp, { method: M }>,
    timeoutMs?: number,
  ): Promise<ExtensionRpcResultMap[M]> {
    if (entry.closed || !this.entries.has(entry.publicTabId)) {
      return Promise.reject(new Error(`extension tab ${entry.publicTabId} is no longer attached`));
    }
    const requestId = randomUUID();
    const limit = timeoutMs ?? this.rpcTimeoutMs;
    return new Promise<ExtensionRpcResultMap[M]>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingRpcs.delete(requestId);
        reject(new Error(`extension RPC "${op.method}" timed out after ${limit} ms`));
      }, limit);
      timer.unref?.();

      this.pendingRpcs.set(requestId, {
        publicTabId: entry.publicTabId,
        link: entry.link,
        timer,
        resolve: resolve as (v: unknown) => void,
        reject,
      });

      entry.link.send({
        type: 'ext.rpc.call',
        requestId,
        publicTabId: entry.publicTabId,
        browserTabId: entry.browserTabId,
        op,
      });
    });
  }
}
