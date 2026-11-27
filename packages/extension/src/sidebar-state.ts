import type { ExtensionClaimState, ExtensionMode, ExtensionScope } from '@webscoop/core/page';
import { validateCssSelector } from './dom-helpers';

export type ScopeKind = 'all' | 'whitelist' | 'blacklist';

export interface RuleItem {
  id: string;
  selector: string;
  source: 'picked' | 'typed';
}

export interface SidebarSessionInfo {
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

export interface ExpiredSessionNotice {
  token: string;
  mode: ExtensionMode;
  scope: ExtensionScope;
}

export interface OriginRevokedNotice {
  previousOrigin: string;
  currentOrigin: string;
  token: string;
}

export interface HostOfflineNotice {
  message: string;
  browser: 'firefox' | 'chromium';
}

export interface TabUiSnapshot {
  session: SidebarSessionInfo | null;
  expired: ExpiredSessionNotice | null;
  originRevoked: OriginRevokedNotice | null;
  hostOffline: HostOfflineNotice | null;
}

export interface ShareReadiness {
  ok: boolean;
  reason?: 'empty-whitelist' | 'invalid-css';
  invalidCount: number;
}

let ruleSeq = 0;
export function nextRuleId(): string {
  return `rule-${++ruleSeq}`;
}

export function rulesFromScope(scope: ExtensionScope): RuleItem[] {
  if (scope.kind === 'all') return [];
  return scope.selectors.map((selector) => ({
    id: nextRuleId(),
    selector,
    source: 'typed',
  }));
}

export function buildScope(scopeKind: ScopeKind, rules: readonly RuleItem[]): ExtensionScope {
  if (scopeKind === 'all') return { kind: 'all' };
  return {
    kind: scopeKind,
    selectors: rules.map((r) => r.selector.trim()).filter(Boolean),
  };
}

export function checkShareReadiness(
  doc: Document,
  scopeKind: ScopeKind,
  rules: readonly RuleItem[],
  editingInvalid = false,
): ShareReadiness {
  if (scopeKind === 'all') {
    return { ok: true, invalidCount: 0 };
  }
  let invalidCount = editingInvalid ? 1 : 0;
  for (const r of rules) {
    if (validateCssSelector(doc, r.selector) !== null) {
      invalidCount++;
    }
  }
  if (invalidCount > 0) {
    return { ok: false, reason: 'invalid-css', invalidCount };
  }
  if (scopeKind === 'whitelist' && rules.length === 0) {
    return { ok: false, reason: 'empty-whitelist', invalidCount: 0 };
  }
  return { ok: true, invalidCount: 0 };
}

export function scopeLabel(kind: ScopeKind): string {
  if (kind === 'whitelist') return 'Whitelist';
  if (kind === 'blacklist') return 'Blacklist';
  return 'All DOM';
}
