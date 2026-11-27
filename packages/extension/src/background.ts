import {
  NATIVE_HOST_NAME,
  type ContentScriptRequest,
  type ContentScriptResponse,
  type DaemonToExtensionMessage,
  type ExtensionBrowserFamily,
  type ExtensionClaimState,
  type ExtensionMode,
  type ExtensionRevokeReason,
  type ExtensionRpcOp,
  type ExtensionScope,
  type ExtensionToDaemonMessage,
} from '@webscoop/core/page';
import { isHttpUrl, syncTabAction, type ToolbarVisualState } from './action-controller';
import type {
  ExpiredSessionNotice,
  HostOfflineNotice,
  OriginRevokedNotice,
  TabUiSnapshot,
} from './sidebar-state';
import { getWebExt, type BrowserTab, type NativePort } from './webext';

declare const __WEBSCOOP_BROWSER__: 'firefox' | 'chromium';
declare const __WEBSCOOP_EXT_VERSION__: string;

export interface SharedTabSession {
  publicTabId: string;
  browserTabId: number;
  origin: string;
  url: string;
  title: string;
  token: string;
  state: ExtensionClaimState;
  claimExpiresAt: number;
  mode: ExtensionMode;
  scope: ExtensionScope;
  commandCount: number;
  lastAction?: string;
  lastActionAt?: number;
}

type PendingControlRequest = {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
};

const KEEPALIVE_INTERVAL_MS = 20_000;

function parseHttpOrigin(rawUrl: string | undefined): string | null {
  if (!rawUrl) return null;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed.origin === 'null' ? null : parsed.origin;
  } catch {
    return null;
  }
}

function detectBrowserFamily(): ExtensionBrowserFamily {
  if (typeof __WEBSCOOP_BROWSER__ !== 'undefined' && __WEBSCOOP_BROWSER__ === 'firefox') {
    return 'firefox';
  }
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent.toLowerCase() : '';
  if (ua.includes('firefox')) return 'firefox';
  if (ua.includes('brave')) return 'brave';
  if (ua.includes('chromium')) return 'chromium';
  return 'chrome';
}

const PRIMARY_AGENT_RPC_METHODS = new Set<ExtensionRpcOp['method']>([
  'snapshot',
  'read',
  'click',
  'fill',
  'press',
  'scroll',
  'wait',
  'goto',
  'back',
  'eval',
]);

function summarizeRpcAction(op: ExtensionRpcOp): string {
  switch (op.method) {
    case 'snapshot':
      return 'outline';
    case 'click':
      return op.label ? `click "${op.label}"` : `click ${op.domRefId}`;
    case 'fill':
      return op.label ? `fill "${op.label}"` : `fill ${op.domRefId}`;
    case 'press':
      return op.label ? `press ${op.key} "${op.label}"` : `press ${op.key}`;
    case 'scroll':
      return `scroll ${op.direction}`;
    case 'read':
      return `get ${op.mode}`;
    case 'wait':
      if (op.text !== undefined) return `wait "${op.text}"`;
      if (op.url !== undefined) return `wait ${op.url}`;
      if (op.ms !== undefined) return `wait ${op.ms}ms`;
      return 'wait';
    case 'goto':
      return 'goto';
    case 'back':
      return 'back';
    case 'eval':
      return 'eval';
    default:
      return op.method;
  }
}

const ext = getWebExt();
const browserFamily: ExtensionBrowserFamily = detectBrowserFamily();
const sessionsByTabId = new Map<number, SharedTabSession>();
const tabIdByPublicId = new Map<string, number>();
const pendingControl = new Map<string, PendingControlRequest>();

// Per-tab UI state for sidebar lifecycle screens & D1 badges
const sidebarOpenTabs = new Set<number>();
const expiredByTabId = new Map<number, ExpiredSessionNotice>();
const originRevokedByTabId = new Map<number, OriginRevokedNotice>();
const hostOfflineByTabId = new Map<number, HostOfflineNotice>();

let port: NativePort | null = null;
let keepaliveTimer: ReturnType<typeof setInterval> | null = null;
let disconnectTimer: ReturnType<typeof setTimeout> | null = null;
let requestSeq = 0;

function nextRequestId(): string {
  return `ext-req-${++requestSeq}`;
}

function getTabSnapshot(browserTabId: number): TabUiSnapshot {
  return {
    session: sessionsByTabId.get(browserTabId) ?? null,
    expired: expiredByTabId.get(browserTabId) ?? null,
    originRevoked: originRevokedByTabId.get(browserTabId) ?? null,
    hostOffline: hostOfflineByTabId.get(browserTabId) ?? null,
  };
}

function computeToolbarState(browserTabId: number): ToolbarVisualState {
  const session = sessionsByTabId.get(browserTabId);
  if (session) {
    if (session.state === 'unclaimed') return 'pending';
    return session.mode === 'interactive' ? 'active-rw' : 'active-ro';
  }
  if (expiredByTabId.has(browserTabId)) return 'expired';
  if (sidebarOpenTabs.has(browserTabId)) return 'configuring';
  return 'idle';
}

async function refreshTabAction(browserTabId: number, knownUrl?: string): Promise<void> {
  if (!ext) return;
  let url = knownUrl;
  if (url === undefined) {
    const tab = await ext.tabs.get(browserTabId).catch(() => null);
    url = tab?.url;
  }
  await syncTabAction(ext, browserTabId, url, computeToolbarState(browserTabId));
}

function pushSnapshotToTab(browserTabId: number): void {
  if (!ext) return;
  void ext.tabs
    .sendMessage(browserTabId, {
      type: 'ws.content.state',
      snapshot: getTabSnapshot(browserTabId),
    })
    .catch(() => {
      // Content script may not be mounted on this tab yet.
    });
}

function stopKeepalive(): void {
  if (keepaliveTimer !== null) {
    clearInterval(keepaliveTimer);
    keepaliveTimer = null;
  }
}

function cancelScheduledDisconnect(): void {
  if (disconnectTimer !== null) {
    clearTimeout(disconnectTimer);
    disconnectTimer = null;
  }
}

function ensureKeepalive(): void {
  cancelScheduledDisconnect();
  if (keepaliveTimer !== null) return;
  keepaliveTimer = setInterval(() => {
    if (sessionsByTabId.size === 0) {
      stopKeepalive();
      disconnectPort();
      return;
    }
    port?.postMessage({ type: 'ext.ping' } satisfies ExtensionToDaemonMessage);
  }, KEEPALIVE_INTERVAL_MS);
}

function disconnectPort(): void {
  cancelScheduledDisconnect();
  stopKeepalive();
  if (port) {
    const current = port;
    port = null;
    try {
      current.disconnect();
    } catch {
      // Ignore disconnect errors.
    }
  }
}

function dropSession(browserTabId: number, flushBeforeDisconnect = false): SharedTabSession | undefined {
  const session = sessionsByTabId.get(browserTabId);
  if (!session) return undefined;
  sessionsByTabId.delete(browserTabId);
  tabIdByPublicId.delete(session.publicTabId);
  if (sessionsByTabId.size === 0) {
    stopKeepalive();
    if (flushBeforeDisconnect) {
      cancelScheduledDisconnect();
      disconnectTimer = setTimeout(() => {
        disconnectTimer = null;
        if (sessionsByTabId.size === 0) disconnectPort();
      }, 150);
    } else {
      disconnectPort();
    }
  }
  return session;
}

function postToDaemon(msg: ExtensionToDaemonMessage): void {
  const active = ensurePort();
  active.postMessage(msg);
}

function sendControlRequest<T>(msg: ExtensionToDaemonMessage & { requestId: string }, timeoutMs = 15_000): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      pendingControl.delete(msg.requestId);
      reject(new Error(`native host request "${msg.type}" timed out`));
    }, timeoutMs);
    pendingControl.set(msg.requestId, {
      resolve: resolve as (v: unknown) => void,
      reject,
      timer,
    });
    try {
      postToDaemon(msg);
    } catch (err: unknown) {
      clearTimeout(timer);
      pendingControl.delete(msg.requestId);
      reject(err instanceof Error ? err : new Error(String(err)));
    }
  });
}

function ensurePort(): NativePort {
  if (port) return port;
  if (!ext) throw new Error('WebExtension runtime API unavailable');
  const next = ext.runtime.connectNative(NATIVE_HOST_NAME);
  port = next;

  next.onMessage.addListener((raw) => {
    const msg = raw as DaemonToExtensionMessage | null;
    if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string') return;
    void handleDaemonMessage(msg);
  });

  next.onDisconnect.addListener(() => {
    if (port === next) port = null;
    stopKeepalive();
    const errMsg = ext.runtime.lastError?.message ?? 'native host disconnected';
    for (const [id, pending] of pendingControl.entries()) {
      clearTimeout(pending.timer);
      pending.reject(new Error(errMsg));
      pendingControl.delete(id);
    }
    const affectedTabs = [...sessionsByTabId.keys()];
    sessionsByTabId.clear();
    tabIdByPublicId.clear();
    for (const tabId of affectedTabs) {
      hostOfflineByTabId.set(tabId, {
        message: errMsg,
        browser: browserFamily === 'firefox' ? 'firefox' : 'chromium',
      });
      void refreshTabAction(tabId);
      pushSnapshotToTab(tabId);
    }
  });

  next.postMessage({
    type: 'ext.hello',
    browser: browserFamily,
    version: typeof __WEBSCOOP_EXT_VERSION__ !== 'undefined' ? __WEBSCOOP_EXT_VERSION__ : '0.1.0',
  } satisfies ExtensionToDaemonMessage);
  ensureKeepalive();
  return next;
}

async function waitForTabComplete(browserTabId: number, timeoutMs: number): Promise<BrowserTab> {
  if (!ext) throw new Error('WebExtension API unavailable');
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const tab = await ext.tabs.get(browserTabId);
    if (tab.status === 'complete') return tab;
    await new Promise((r) => setTimeout(r, 100));
  }
  return await ext.tabs.get(browserTabId);
}

async function ensureContentScriptInjected(browserTabId: number): Promise<void> {
  if (!ext?.scripting) return;
  await ext.scripting.executeScript({ target: { tabId: browserTabId }, files: ['content.js'] });
}

async function sendToContentScript(browserTabId: number, op: ExtensionRpcOp): Promise<ContentScriptResponse> {
  if (!ext) throw new Error('WebExtension API unavailable');
  const payload: ContentScriptRequest = { type: 'ws.content.rpc', op };
  try {
    const resp = (await ext.tabs.sendMessage(browserTabId, payload)) as ContentScriptResponse | undefined;
    if (resp) return resp;
  } catch {
    // Content script not yet injected on this tab.
  }
  if (ext.scripting) {
    await ensureContentScriptInjected(browserTabId);
    const resp = (await ext.tabs.sendMessage(browserTabId, payload)) as ContentScriptResponse | undefined;
    if (resp) return resp;
  }
  return { ok: false, error: 'content script did not respond' };
}

async function toggleSidebarOnTab(tab: BrowserTab): Promise<void> {
  if (!ext || tab.id === undefined) return;
  if (!isHttpUrl(tab.url)) {
    await refreshTabAction(tab.id, tab.url);
    return;
  }
  const msg = { type: 'ws.content.toggle', snapshot: getTabSnapshot(tab.id) };
  try {
    const resp = (await ext.tabs.sendMessage(tab.id, msg)) as { open?: boolean } | undefined;
    if (resp && typeof resp.open === 'boolean') {
      if (resp.open) sidebarOpenTabs.add(tab.id);
      else sidebarOpenTabs.delete(tab.id);
      await refreshTabAction(tab.id, tab.url);
      return;
    }
  } catch {
    // Inject content script lazily on first click.
  }
  await ensureContentScriptInjected(tab.id);
  const resp = (await ext.tabs.sendMessage(tab.id, msg).catch(() => undefined)) as { open?: boolean } | undefined;
  if (resp?.open) sidebarOpenTabs.add(tab.id);
  else sidebarOpenTabs.delete(tab.id);
  await refreshTabAction(tab.id, tab.url);
}

async function executeRpcOnTab(session: SharedTabSession, op: ExtensionRpcOp): Promise<ContentScriptResponse> {
  if (!ext) return { ok: false, error: 'WebExtension API unavailable' };

  const tab = await ext.tabs.get(session.browserTabId).catch(() => null);
  if (!tab) {
    revokeLocallyAndNotify(session.browserTabId, 'tab-closed');
    return { ok: false, error: 'browser tab was closed' };
  }
  const currentOrigin = parseHttpOrigin(tab.url);
  if (!currentOrigin || currentOrigin !== session.origin) {
    revokeLocallyAndNotify(session.browserTabId, 'origin-changed', currentOrigin ?? tab.url ?? 'unknown');
    return {
      ok: false,
      code: 'ORIGIN_CHANGED',
      error: `tab left its bound origin (${session.origin})`,
    };
  }

  if (PRIMARY_AGENT_RPC_METHODS.has(op.method)) {
    session.commandCount += 1;
    session.lastAction = summarizeRpcAction(op);
    session.lastActionAt = Date.now();
    pushSnapshotToTab(session.browserTabId);
  }

  if (op.method === 'wait' && op.url !== undefined) {
    const timeoutMs = op.timeoutMs ?? 30_000;
    const deadline = Date.now() + timeoutMs;
    while (true) {
      const current = await ext.tabs.get(session.browserTabId).catch(() => null);
      if (!current) {
        revokeLocallyAndNotify(session.browserTabId, 'tab-closed');
        return { ok: false, error: 'browser tab was closed' };
      }
      const origin = parseHttpOrigin(current.url);
      if (!origin || origin !== session.origin) {
        revokeLocallyAndNotify(session.browserTabId, 'origin-changed', origin ?? current.url ?? 'unknown');
        return {
          ok: false,
          code: 'ORIGIN_CHANGED',
          error: `tab left its bound origin (${session.origin})`,
        };
      }
      if ((current.url ?? '').includes(op.url)) {
        const remainingForComplete = Math.max(100, deadline - Date.now());
        const settled =
          current.status === 'complete'
            ? current
            : await waitForTabComplete(session.browserTabId, remainingForComplete).catch(() => current);
        const settledOrigin = parseHttpOrigin(settled.url);
        if (!settledOrigin || settledOrigin !== session.origin) {
          revokeLocallyAndNotify(session.browserTabId, 'origin-changed', settledOrigin ?? settled.url ?? 'unknown');
          return {
            ok: false,
            code: 'ORIGIN_CHANGED',
            error: `tab left its bound origin (${session.origin})`,
          };
        }
        session.url = settled.url ?? current.url ?? session.url;
        session.title = settled.title ?? current.title ?? session.title;
        return { ok: true, result: { url: session.url, title: session.title, status: 200 } };
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        return { ok: false, error: `timed out after ${timeoutMs} ms waiting for URL "${op.url}"` };
      }
      await new Promise((r) => setTimeout(r, Math.min(100, remaining)));
    }
  }

  if (op.method === 'goto') {
    const nextOrigin = parseHttpOrigin(op.url);
    if (!nextOrigin || nextOrigin !== session.origin) {
      return { ok: false, error: `goto rejected: ${op.url} leaves bound origin (${session.origin})` };
    }
    await ext.tabs.update(session.browserTabId, { url: op.url });
    const settled = await waitForTabComplete(session.browserTabId, op.timeoutMs ?? 30_000);
    const settledOrigin = parseHttpOrigin(settled.url);
    if (!settledOrigin || settledOrigin !== session.origin) {
      revokeLocallyAndNotify(session.browserTabId, 'origin-changed', settledOrigin ?? settled.url ?? 'unknown');
      return { ok: false, code: 'ORIGIN_CHANGED', error: `navigation left bound origin (${session.origin})` };
    }
    session.url = settled.url ?? op.url;
    session.title = settled.title ?? '';
    return { ok: true, result: { url: session.url, title: session.title, status: 200 } };
  }

  if (op.method === 'back') {
    if (ext.tabs.goBack) {
      await ext.tabs.goBack(session.browserTabId);
    } else if (ext.scripting) {
      await ext.scripting.executeScript({
        target: { tabId: session.browserTabId },
        world: 'MAIN',
        func: () => {
          window.history.back();
        },
      });
    }
    const settled = await waitForTabComplete(session.browserTabId, op.timeoutMs ?? 30_000);
    const settledOrigin = parseHttpOrigin(settled.url);
    if (!settledOrigin || settledOrigin !== session.origin) {
      revokeLocallyAndNotify(session.browserTabId, 'origin-changed', settledOrigin ?? settled.url ?? 'unknown');
      return { ok: false, code: 'ORIGIN_CHANGED', error: `back navigation left bound origin (${session.origin})` };
    }
    session.url = settled.url ?? session.url;
    session.title = settled.title ?? session.title;
    return { ok: true, result: { url: session.url, title: session.title, status: 200 } };
  }

  if (op.method === 'eval') {
    if (!ext.scripting) {
      return { ok: false, error: 'scripting API unavailable; use outline, find, get, or html' };
    }
    try {
      const results = await ext.scripting.executeScript({
        target: { tabId: session.browserTabId },
        world: 'MAIN',
        func: (expr: string) => {
          try {
            return { ok: true, value: (0, eval)(expr) };
          } catch (e: unknown) {
            return { ok: false, error: e instanceof Error ? e.message : String(e) };
          }
        },
        args: [op.expression],
      });
      const first = results[0]?.result as { ok: boolean; value?: unknown; error?: string } | undefined;
      if (!first) return { ok: true, result: undefined };
      if (!first.ok) {
        return {
          ok: false,
          error: `eval failed (may be blocked by page CSP; use outline, get, or html instead): ${first.error ?? 'unknown error'}`,
        };
      }
      return { ok: true, result: first.value };
    } catch (err: unknown) {
      return {
        ok: false,
        error: `eval failed (use outline, get, or html instead): ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }

  return await sendToContentScript(session.browserTabId, op);
}

function revokeLocallyAndNotify(
  browserTabId: number,
  reason: ExtensionRevokeReason,
  newOrigin?: string,
): void {
  const session = sessionsByTabId.get(browserTabId);
  if (!session) return;
  if (reason === 'origin-changed') {
    originRevokedByTabId.set(browserTabId, {
      previousOrigin: session.origin,
      currentOrigin: newOrigin ?? 'another origin',
      token: session.token,
    });
  }
  if (port) {
    port.postMessage({
      type: 'ext.revoke',
      publicTabId: session.publicTabId,
      reason,
    } satisfies ExtensionToDaemonMessage);
  }
  dropSession(browserTabId, true);
  void refreshTabAction(browserTabId);
  pushSnapshotToTab(browserTabId);
}

async function handleDaemonMessage(msg: DaemonToExtensionMessage): Promise<void> {
  switch (msg.type) {
    case 'ext.pong':
      break;

    case 'ext.shared': {
      const pending = pendingControl.get(msg.requestId);
      if (pending) {
        clearTimeout(pending.timer);
        pendingControl.delete(msg.requestId);
        pending.resolve(msg);
      }
      break;
    }

    case 'ext.session.updated': {
      const tabId = tabIdByPublicId.get(msg.publicTabId);
      if (tabId !== undefined) {
        const session = sessionsByTabId.get(tabId);
        if (session) {
          session.state = msg.state;
          session.mode = msg.mode;
          session.scope = msg.scope;
          if (msg.token) session.token = msg.token;
          if (msg.claimExpiresAt !== undefined) session.claimExpiresAt = msg.claimExpiresAt;
          if (msg.url !== undefined) session.url = msg.url;
          if (msg.title !== undefined) session.title = msg.title;
          void refreshTabAction(tabId, session.url);
          pushSnapshotToTab(tabId);
        }
      }
      if (msg.requestId) {
        const pending = pendingControl.get(msg.requestId);
        if (pending) {
          clearTimeout(pending.timer);
          pendingControl.delete(msg.requestId);
          pending.resolve(msg);
        }
      }
      break;
    }

    case 'ext.session.expired': {
      const tabId = tabIdByPublicId.get(msg.publicTabId);
      if (tabId !== undefined) {
        const dropped = dropSession(tabId);
        if (dropped && msg.reason === 'claim-expired') {
          expiredByTabId.set(tabId, {
            token: dropped.token,
            mode: dropped.mode,
            scope: dropped.scope,
          });
        }
        void refreshTabAction(tabId);
        pushSnapshotToTab(tabId);
      }
      break;
    }

    case 'ext.error': {
      if (msg.requestId) {
        const pending = pendingControl.get(msg.requestId);
        if (pending) {
          clearTimeout(pending.timer);
          pendingControl.delete(msg.requestId);
          pending.reject(new Error(msg.message));
        }
      }
      break;
    }

    case 'ext.rpc.call': {
      const tabId = tabIdByPublicId.get(msg.publicTabId) ?? msg.browserTabId;
      const session = sessionsByTabId.get(tabId);
      if (!session) {
        port?.postMessage({
          type: 'ext.rpc.result',
          requestId: msg.requestId,
          ok: false,
          error: `extension tab ${msg.publicTabId} is not shared`,
        } satisfies ExtensionToDaemonMessage);
        return;
      }
      const response = await executeRpcOnTab(session, msg.op);
      port?.postMessage({
        type: 'ext.rpc.result',
        requestId: msg.requestId,
        ...response,
      } satisfies ExtensionToDaemonMessage);
      break;
    }
  }
}

async function resolveTargetTab(tabId?: number): Promise<BrowserTab> {
  if (!ext) throw new Error('WebExtension API unavailable');
  if (tabId !== undefined) return await ext.tabs.get(tabId);
  const tabs = await ext.tabs.query({ active: true, currentWindow: true });
  const active = tabs[0];
  if (!active || active.id === undefined) throw new Error('no active browser tab found');
  return active;
}

export async function shareBrowserTab(opts: {
  tabId?: number;
  mode?: ExtensionMode;
  scope?: ExtensionScope;
} = {}): Promise<SharedTabSession> {
  const tab = await resolveTargetTab(opts.tabId);
  if (tab.id === undefined) throw new Error('tab has no id');
  const url = tab.url ?? '';
  const origin = parseHttpOrigin(url);
  if (!origin) throw new Error(`cannot share non-http(s) tab: ${url || 'unknown'}`);

  const requestId = nextRequestId();
  const mode: ExtensionMode = opts.mode ?? 'read-only';
  const scope: ExtensionScope = opts.scope ?? { kind: 'all' };

  const shared = await sendControlRequest<Extract<DaemonToExtensionMessage, { type: 'ext.shared' }>>({
    type: 'ext.share',
    requestId,
    browserTabId: tab.id,
    browser: browserFamily,
    origin,
    url,
    title: tab.title ?? '',
    mode,
    scope,
  });

  const session: SharedTabSession = {
    publicTabId: shared.publicTabId,
    browserTabId: tab.id,
    origin: shared.origin,
    url,
    title: tab.title ?? '',
    token: shared.token,
    state: shared.state,
    claimExpiresAt: shared.claimExpiresAt,
    mode: shared.mode,
    scope: shared.scope,
    commandCount: 0,
  };
  sessionsByTabId.set(tab.id, session);
  tabIdByPublicId.set(shared.publicTabId, tab.id);
  expiredByTabId.delete(tab.id);
  originRevokedByTabId.delete(tab.id);
  hostOfflineByTabId.delete(tab.id);
  ensureKeepalive();
  await refreshTabAction(tab.id, url);
  pushSnapshotToTab(tab.id);
  return session;
}

export async function updateSharedTab(opts: {
  tabId?: number;
  mode?: ExtensionMode;
  scope?: ExtensionScope;
}): Promise<SharedTabSession> {
  const tab = await resolveTargetTab(opts.tabId);
  if (tab.id === undefined) throw new Error('tab has no id');
  const session = sessionsByTabId.get(tab.id);
  if (!session) throw new Error(`tab ${tab.id} is not shared`);
  const requestId = nextRequestId();
  await sendControlRequest({
    type: 'ext.update',
    requestId,
    publicTabId: session.publicTabId,
    ...(opts.mode !== undefined ? { mode: opts.mode } : {}),
    ...(opts.scope !== undefined ? { scope: opts.scope } : {}),
  });
  await refreshTabAction(tab.id, session.url);
  pushSnapshotToTab(tab.id);
  return session;
}

export async function rotateSharedTab(tabId?: number): Promise<SharedTabSession> {
  const tab = await resolveTargetTab(tabId);
  if (tab.id === undefined) throw new Error('tab has no id');
  const session = sessionsByTabId.get(tab.id);
  if (!session) throw new Error(`tab ${tab.id} is not shared`);
  const requestId = nextRequestId();
  await sendControlRequest({
    type: 'ext.rotate',
    requestId,
    publicTabId: session.publicTabId,
  });
  await refreshTabAction(tab.id, session.url);
  pushSnapshotToTab(tab.id);
  return session;
}

export async function revokeSharedTab(tabId?: number): Promise<void> {
  const tab = await resolveTargetTab(tabId);
  if (tab.id === undefined) return;
  expiredByTabId.delete(tab.id);
  originRevokedByTabId.delete(tab.id);
  revokeLocallyAndNotify(tab.id, 'user-disconnected');
}

// Wire browser event listeners when running inside the WebExtension background context.
if (ext) {
  ext.action?.onClicked?.addListener((tab) => {
    void toggleSidebarOnTab(tab);
  });

  ext.commands?.onCommand.addListener((command, tab) => {
    if (command !== 'toggle-sidebar') return;
    if (tab && tab.id !== undefined) {
      void toggleSidebarOnTab(tab);
    } else {
      void resolveTargetTab().then((active) => toggleSidebarOnTab(active)).catch(() => {});
    }
  });

  ext.tabs.onActivated?.addListener(({ tabId }) => {
    void refreshTabAction(tabId);
  });

  ext.tabs.onCreated?.addListener((tab) => {
    if (tab.id !== undefined) {
      void refreshTabAction(tab.id, tab.url);
    }
  });

  ext.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
    const nextUrl = changeInfo.url ?? tab.url;
    if (changeInfo.url !== undefined || changeInfo.status === 'complete') {
      void refreshTabAction(tabId, nextUrl);
    }

    const session = sessionsByTabId.get(tabId);
    if (!session) return;

    if (nextUrl) {
      const nextOrigin = parseHttpOrigin(nextUrl);
      if (!nextOrigin || nextOrigin !== session.origin) {
        revokeLocallyAndNotify(tabId, 'origin-changed', nextOrigin ?? nextUrl);
        return;
      }
      if (nextUrl !== session.url || (changeInfo.title && changeInfo.title !== session.title)) {
        session.url = nextUrl;
        if (changeInfo.title !== undefined) session.title = changeInfo.title;
        if (port) {
          port.postMessage({
            type: 'ext.update',
            requestId: nextRequestId(),
            publicTabId: session.publicTabId,
            url: session.url,
            title: session.title,
          } satisfies ExtensionToDaemonMessage);
        }
      }
      // Re-inject content script lazily on same-origin navigation while shared.
      if (changeInfo.status === 'complete') {
        void ensureContentScriptInjected(tabId)
          .then(() => pushSnapshotToTab(tabId))
          .catch(() => {});
      }
    }
  });

  ext.tabs.onRemoved.addListener((tabId) => {
    sidebarOpenTabs.delete(tabId);
    expiredByTabId.delete(tabId);
    originRevokedByTabId.delete(tabId);
    hostOfflineByTabId.delete(tabId);
    if (sessionsByTabId.has(tabId)) {
      revokeLocallyAndNotify(tabId, 'tab-closed');
    }
  });

  ext.runtime.onMessage.addListener((raw, sender, sendResponse) => {
    const msg = raw as {
      type?: string;
      tabId?: number;
      mode?: ExtensionMode;
      scope?: ExtensionScope;
      open?: boolean;
    } | null;
    if (!msg || typeof msg.type !== 'string' || !msg.type.startsWith('ws.ext.')) return;

    const targetTabId = msg.tabId ?? sender.tab?.id;
    const handle = async (): Promise<unknown> => {
      switch (msg.type) {
        case 'ws.ext.share':
          return {
            ok: true,
            session: await shareBrowserTab({ tabId: targetTabId, mode: msg.mode, scope: msg.scope }),
          };
        case 'ws.ext.update':
          return {
            ok: true,
            session: await updateSharedTab({ tabId: targetTabId, mode: msg.mode, scope: msg.scope }),
          };
        case 'ws.ext.rotate':
          return { ok: true, session: await rotateSharedTab(targetTabId) };
        case 'ws.ext.revoke':
          await revokeSharedTab(targetTabId);
          return {
            ok: true,
            snapshot: targetTabId !== undefined ? getTabSnapshot(targetTabId) : undefined,
          };
        case 'ws.ext.sidebarState':
          if (targetTabId !== undefined) {
            if (msg.open) sidebarOpenTabs.add(targetTabId);
            else sidebarOpenTabs.delete(targetTabId);
            await refreshTabAction(targetTabId);
          }
          return { ok: true };
        case 'ws.ext.dismissOriginRevoked':
          if (targetTabId !== undefined) {
            originRevokedByTabId.delete(targetTabId);
            await refreshTabAction(targetTabId);
            return { ok: true, snapshot: getTabSnapshot(targetTabId) };
          }
          return { ok: true };
        case 'ws.ext.retryHost':
          if (targetTabId !== undefined) {
            try {
              ensurePort();
              hostOfflineByTabId.delete(targetTabId);
            } catch (err: unknown) {
              hostOfflineByTabId.set(targetTabId, {
                message: err instanceof Error ? err.message : String(err),
                browser: browserFamily === 'firefox' ? 'firefox' : 'chromium',
              });
            }
            return { ok: true, snapshot: getTabSnapshot(targetTabId) };
          }
          return { ok: true };
        case 'ws.ext.status':
          return {
            ok: true,
            session: targetTabId !== undefined ? (sessionsByTabId.get(targetTabId) ?? null) : null,
            snapshot: targetTabId !== undefined ? getTabSnapshot(targetTabId) : undefined,
            sessions: [...sessionsByTabId.values()],
          };
        default:
          return { ok: false, error: `unknown extension command: ${msg.type}` };
      }
    };

    void handle()
      .then((res) => sendResponse(res))
      .catch((err: unknown) => sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) }));
    return true;
  });

  // Expose helper on background globalThis for Playwright service-worker integration tests.
  (globalThis as unknown as Record<string, unknown>).__webscoopExtension = {
    shareBrowserTab,
    updateSharedTab,
    rotateSharedTab,
    revokeSharedTab,
    toggleSidebarOnTab,
    getTabSnapshot,
    computeToolbarState,
    getSessions: () => [...sessionsByTabId.values()],
  };
}
