import type { Geometry, PageInfo, SerializedNode } from '../ports';
import type { SelectorCandidate } from '../recipe/schema';

/** Native Messaging host identifier registered with Firefox/Chrome/Chromium/Brave. */
export const NATIVE_HOST_NAME = 'dev.wochap.webscoop';

/** Default Firefox WebExtension add-on ID (`browser_specific_settings.gecko.id`). */
export const DEFAULT_FIREFOX_EXTENSION_ID = 'webscoop@wochap.dev';

/** Deterministic Chromium extension ID derived from `CHROMIUM_MANIFEST_KEY`. */
export const DEFAULT_CHROMIUM_EXTENSION_ID = 'himoeofibadflbelefkadfgnjjampomb';

/** Base64 DER-encoded RSA public key pinned in `dist/chromium/manifest.json`. */
export const CHROMIUM_MANIFEST_KEY =
  'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA4Csbk8WDFawozJkmYsMP813yHZZt5a7eQFaTPkkGdBBWvbQFMnutZMlLRmIzWXZ4Uu+pvTWN7ROO7LwNAwlR/3k6qS4WRnF52bu20u1h+V3tJgMsrrMXsJubA2N4erbRN0PWycqaHyVjp+6pc1VRXQGUIlOb6ixrUi+Ejnwzl9cAuP0sY5a8a5v44Yomcz9bmMT4lnvFsAoFRJCEmqCo/U4k+DFfjDL9gis40YacdRcRAv0VDQIuxAAruUKq264gRyImZrvaWu4/gvhvLdgf12YWFTLw0bOnIh96+16J9etnm/lJ3dI0jMGsUAXindBiu3T8MV5KbKNDLzEXc+lqnwIDAQAB';

/** Default unclaimed capability token Claim TTL (3 minutes). */
export const EXTENSION_CLAIM_TTL_MS = 180_000;

export type ExtensionBrowserFamily = 'firefox' | 'chrome' | 'chromium' | 'brave';
export type ExtensionMode = 'read-only' | 'interactive';
export type ExtensionClaimState = 'unclaimed' | 'active';

export type ExtensionScope =
  | { kind: 'all' }
  | { kind: 'whitelist'; selectors: string[] }
  | { kind: 'blacklist'; selectors: string[] };

export type ExtensionRevokeReason =
  | 'user-disconnected'
  | 'agent-closed'
  | 'claim-expired'
  | 'origin-changed'
  | 'tab-closed'
  | 'host-disconnected'
  | 'idle-timeout'
  | 'daemon-stopped'
  | 'rotated';

/** Compact human-readable scope summary for CLI listings and daemon status. */
export function formatExtensionScope(scope: ExtensionScope): string {
  if (scope.kind === 'all') return 'all';
  const count = scope.selectors.length;
  if (count === 0) return `${scope.kind} (none)`;
  return `${scope.kind} (${scope.selectors.join(', ')})`;
}

/** Validate a scope object; returns an error message or null when valid. */
export function validateExtensionScope(scope: ExtensionScope): string | null {
  if (scope.kind === 'all') return null;
  if (scope.kind === 'whitelist' && scope.selectors.length === 0) {
    return 'whitelist scope requires at least one CSS selector';
  }
  for (const sel of scope.selectors) {
    if (typeof sel !== 'string' || sel.trim().length === 0) {
      return `${scope.kind} scope selectors must be non-empty strings`;
    }
  }
  return null;
}

/** RPC operations invoked by the daemon on an attached extension tab. */
export type ExtensionRpcOp =
  | { method: 'snapshot'; scope: ExtensionScope; boundOrigin: string; withinDomRefId?: string }
  | { method: 'resolve'; scope: ExtensionScope; boundOrigin: string; candidate: SelectorCandidate; withinDomRefId?: string }
  | { method: 'resolveDomRef'; scope: ExtensionScope; boundOrigin: string; domRefId: string }
  | { method: 'read'; scope: ExtensionScope; boundOrigin: string; domRefId: string; mode: 'text' | 'html' | 'outer' | 'value'; attr?: string }
  | { method: 'same'; boundOrigin: string; a: string; b: string }
  | { method: 'isEnabled'; scope: ExtensionScope; boundOrigin: string; domRefId: string }
  | { method: 'matches'; scope: ExtensionScope; boundOrigin: string; domRefId: string; selector: string }
  | { method: 'geometry'; scope: ExtensionScope; boundOrigin: string; domRefId: string }
  | { method: 'click'; scope: ExtensionScope; boundOrigin: string; domRefId: string; visual?: boolean; label?: string }
  | { method: 'fill'; scope: ExtensionScope; boundOrigin: string; domRefId: string; value: string; visual?: boolean; label?: string }
  | { method: 'press'; scope: ExtensionScope; boundOrigin: string; key: string; domRefId?: string; visual?: boolean; label?: string }
  | { method: 'scroll'; boundOrigin: string; direction: 'down' | 'up' | 'bottom'; domRefId?: string }
  | { method: 'wait'; scope: ExtensionScope; boundOrigin: string; text?: string; url?: string; ms?: number; timeoutMs?: number }
  | { method: 'pageInfo'; boundOrigin: string }
  | { method: 'pageText'; scope: ExtensionScope; boundOrigin: string }
  | { method: 'goto'; boundOrigin: string; url: string; timeoutMs?: number }
  | { method: 'back'; boundOrigin: string; timeoutMs?: number }
  | { method: 'eval'; boundOrigin: string; expression: string };

export interface ExtensionResolvedRef {
  domRefId: string;
  description: string;
}

export type ExtensionRpcResultMap = {
  snapshot: SerializedNode;
  resolve: ExtensionResolvedRef[];
  resolveDomRef: ExtensionResolvedRef | null;
  read: string;
  same: boolean;
  isEnabled: boolean;
  matches: boolean;
  geometry: Geometry;
  click: void;
  fill: void;
  press: void;
  scroll: void;
  wait: PageInfo;
  pageInfo: PageInfo;
  pageText: string;
  goto: PageInfo;
  back: PageInfo;
  eval: unknown;
};

/** Messages sent from the WebExtension (via `native-host`) to the daemon. */
export type ExtensionToDaemonMessage =
  | { type: 'ext.hello'; browser: ExtensionBrowserFamily; version?: string }
  | { type: 'ext.ping'; requestId?: string }
  | {
      type: 'ext.share';
      requestId: string;
      browserTabId: number;
      browser: ExtensionBrowserFamily;
      origin: string;
      url: string;
      title: string;
      mode: ExtensionMode;
      scope: ExtensionScope;
    }
  | {
      type: 'ext.update';
      requestId: string;
      publicTabId: string;
      mode?: ExtensionMode;
      scope?: ExtensionScope;
      url?: string;
      title?: string;
    }
  | { type: 'ext.rotate'; requestId: string; publicTabId: string }
  | { type: 'ext.revoke'; requestId?: string; publicTabId: string; reason: ExtensionRevokeReason }
  | { type: 'ext.rpc.result'; requestId: string; ok: true; result: unknown }
  | { type: 'ext.rpc.result'; requestId: string; ok: false; error: string; code?: string };

/** Messages sent from the daemon (via `native-host`) to the WebExtension. */
export type DaemonToExtensionMessage =
  | { type: 'ext.pong'; requestId?: string }
  | {
      type: 'ext.shared';
      requestId: string;
      publicTabId: string;
      token: string;
      state: ExtensionClaimState;
      claimExpiresAt: number;
      mode: ExtensionMode;
      scope: ExtensionScope;
      origin: string;
    }
  | {
      type: 'ext.session.updated';
      requestId?: string;
      publicTabId: string;
      state: ExtensionClaimState;
      mode: ExtensionMode;
      scope: ExtensionScope;
      token?: string;
      claimExpiresAt?: number;
      url?: string;
      title?: string;
    }
  | {
      type: 'ext.session.expired';
      publicTabId: string;
      reason: ExtensionRevokeReason;
      message: string;
    }
  | { type: 'ext.error'; requestId?: string; message: string }
  | {
      type: 'ext.rpc.call';
      requestId: string;
      publicTabId: string;
      browserTabId: number;
      op: ExtensionRpcOp;
    };

/** Messages exchanged between the extension background worker and a tab's content script. */
export type ContentScriptRequest = {
  type: 'ws.content.rpc';
  op: ExtensionRpcOp;
};

export type ContentScriptResponse =
  | { ok: true; result: unknown }
  | { ok: false; error: string; code?: string };
