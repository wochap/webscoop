import type { ExtensionMode, ExtensionScope } from '@webscoop/core/page';
import {
  classifyCssSelector,
  countDocumentNodes,
  countSelectorMatches,
  formatAge,
  formatCountdown,
  generateCssSelectorForElement,
  maskToken,
  shortElementLabel,
  validateCssSelector,
} from './dom-helpers';
import { createIcon, type ExtIconName } from './icons';
import type { ExtensionOverlay } from './overlay';
import type { ExtPickerHover } from './picker';
import {
  buildScope,
  checkShareReadiness,
  nextRuleId,
  rulesFromScope,
  scopeLabel,
  type RuleItem,
  type ScopeKind,
  type SidebarSessionInfo,
  type TabUiSnapshot,
} from './sidebar-state';

export interface SidebarCallbacks {
  onClose(): void;
  onShare(mode: ExtensionMode, scope: ExtensionScope): Promise<SidebarSessionInfo>;
  onUpdate(mode: ExtensionMode, scope: ExtensionScope): Promise<SidebarSessionInfo>;
  onRotate(): Promise<SidebarSessionInfo>;
  onRevoke(): Promise<void>;
  onRetryHost(): Promise<void>;
  onDismissOriginRevoked(): Promise<void>;
  onCopyToken(token: string): Promise<boolean>;
  onShareSucceeded(session: SidebarSessionInfo): void;
  onPickingChange(active: boolean): void;
}

/**
 * Renders and manages the 400px right-docked Nocturne sidebar (`A1`–`A4b`, `B1`–`B5b`, `C1`).
 */
export class ExtensionSidebar {
  private mode: ExtensionMode = 'read-only';
  private scopeKind: ScopeKind = 'all';
  private rules: RuleItem[] = [];
  private pendingScopeSwitch: ScopeKind | null = null;
  private editingRuleId: string | null = null;
  private editingValue = '';
  private quickAddValue = '';
  private quickAddError: string | null = null;
  private hoveredRuleId: string | null = null;
  private picking = false;
  private pickHover: ExtPickerHover | null = null;
  private editingActiveRules = false;
  private copiedBadge = false;
  private busy = false;
  private errorBanner: string | null = null;

  private snapshot: TabUiSnapshot = {
    session: null,
    expired: null,
    originRevoked: null,
    hostOffline: null,
  };

  private tickTimer: ReturnType<typeof setInterval> | null = null;
  private open = false;

  constructor(
    private readonly doc: Document,
    private readonly root: HTMLElement,
    private readonly overlay: ExtensionOverlay,
    private readonly callbacks: SidebarCallbacks,
  ) {
    this.doc.defaultView?.addEventListener('keydown', this.onGlobalKeyDown, { capture: true });
  }

  dispose(): void {
    this.stopTicker();
    this.doc.defaultView?.removeEventListener('keydown', this.onGlobalKeyDown, { capture: true });
    this.overlay.clear();
  }

  setOpen(open: boolean): void {
    this.open = open;
    if (!open) {
      if (this.picking) this.setPicking(false);
      this.hoveredRuleId = null;
      this.overlay.clear();
      this.stopTicker();
      return;
    }
    this.ensureTicker();
    this.render();
    this.syncOverlay();
  }

  isOpen(): boolean {
    return this.open;
  }

  isPicking(): boolean {
    return this.picking;
  }

  applySnapshot(next: TabUiSnapshot): void {
    const prevHadSession = this.snapshot.session !== null;
    this.snapshot = next;
    if (next.session) {
      this.mode = next.session.mode;
      this.scopeKind = next.session.scope.kind;
      if (!this.editingRuleId && !this.picking) {
        this.rules = rulesFromScope(next.session.scope);
      }
    } else if (next.expired) {
      // B4: Preserve Mode + Scope + Rules when unclaimed token expires!
      this.mode = next.expired.mode;
      this.scopeKind = next.expired.scope.kind;
      this.rules = rulesFromScope(next.expired.scope);
      this.editingActiveRules = false;
    } else if (prevHadSession && !next.expired && !next.originRevoked) {
      this.editingActiveRules = false;
    }
    if (this.open) {
      this.ensureTicker();
      this.render();
      this.syncOverlay();
    }
  }

  setPickHover(hover: ExtPickerHover | null): void {
    this.pickHover = hover;
    if (this.open && this.picking) {
      this.render();
      this.syncOverlay();
    }
  }

  handlePickedElement(el: Element): void {
    if (!this.picking) return;
    if (this.scopeKind === 'all') {
      this.scopeKind = 'whitelist';
    }
    const generated = generateCssSelectorForElement(this.doc, el);
    const exists = this.rules.some((r) => r.selector === generated.selector);
    if (!exists) {
      this.rules.push({
        id: nextRuleId(),
        selector: generated.selector,
        source: 'picked',
      });
      void this.syncLiveRulesIfShared();
    }
    this.render();
    this.syncOverlay();
  }

  exitPicking(): void {
    if (!this.picking) return;
    this.setPicking(false);
    this.render();
    this.syncOverlay();
  }

  private setPicking(active: boolean): void {
    if (this.picking === active) return;
    this.picking = active;
    if (!active) this.pickHover = null;
    this.callbacks.onPickingChange(active);
  }

  private ensureTicker(): void {
    if (this.tickTimer !== null) return;
    this.tickTimer = setInterval(() => {
      if (!this.open) return;
      if (this.snapshot.session && !this.editingRuleId && !this.picking) {
        this.render();
      }
    }, 1_000);
  }

  private stopTicker(): void {
    if (this.tickTimer !== null) {
      clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
  }

  private isTypingInSidebar(): boolean {
    const active = this.root.getRootNode() instanceof ShadowRoot
      ? (this.root.getRootNode() as ShadowRoot).activeElement
      : this.doc.activeElement;
    if (!active) return false;
    const tag = active.tagName.toLowerCase();
    return tag === 'input' || tag === 'textarea';
  }

  private readonly onGlobalKeyDown = (e: KeyboardEvent): void => {
    if (!this.open) return;
    if (this.picking) return; // Picker owns Escape & walk keys while picking.

    if (e.key === 'Escape') {
      if (this.pendingScopeSwitch !== null) {
        e.preventDefault();
        e.stopPropagation();
        this.pendingScopeSwitch = null;
        this.render();
        return;
      }
      if (this.editingRuleId !== null) {
        e.preventDefault();
        e.stopPropagation();
        this.editingRuleId = null;
        this.editingValue = '';
        this.render();
        return;
      }
    }

    if (this.isTypingInSidebar()) return;

    // `P` shortcut starts multi-element visual Picker when in Whitelist or Blacklist mode.
    if (
      (e.key === 'p' || e.key === 'P') &&
      !e.ctrlKey &&
      !e.metaKey &&
      !e.altKey &&
      (this.scopeKind === 'whitelist' || this.scopeKind === 'blacklist') &&
      !this.snapshot.originRevoked &&
      !this.snapshot.hostOffline
    ) {
      e.preventDefault();
      e.stopPropagation();
      this.setPicking(true);
      this.render();
      this.syncOverlay();
      return;
    }

    // `Enter` copies token & shares when ready in idle or expired state.
    if (
      e.key === 'Enter' &&
      !e.ctrlKey &&
      !e.metaKey &&
      !e.altKey &&
      !this.snapshot.session &&
      !this.snapshot.originRevoked &&
      !this.snapshot.hostOffline &&
      this.pendingScopeSwitch === null &&
      this.editingRuleId === null
    ) {
      const readiness = checkShareReadiness(this.doc, this.scopeKind, this.rules, false);
      if (readiness.ok) {
        e.preventDefault();
        e.stopPropagation();
        void this.triggerShare();
      }
    }
  };

  private syncOverlay(): void {
    if (!this.open || this.snapshot.originRevoked || this.snapshot.hostOffline) {
      this.overlay.clear();
      return;
    }
    const overlayRules = this.rules.map((r) => {
      const sel = this.editingRuleId === r.id ? this.editingValue : r.selector;
      return {
        id: r.id,
        selector: sel,
        valid: validateCssSelector(this.doc, sel) === null,
      };
    });

    let pickHoverInfo: { el: Element; selector: string; matchCount: number } | null = null;
    if (this.picking && this.pickHover) {
      const gen = generateCssSelectorForElement(this.doc, this.pickHover.target);
      pickHoverInfo = {
        el: this.pickHover.target,
        selector: gen.selector,
        matchCount: gen.matchCount,
      };
    }

    this.overlay.update({
      visible: this.picking || this.scopeKind === 'whitelist' || this.scopeKind === 'blacklist',
      scopeKind: this.scopeKind,
      rules: overlayRules,
      hoveredRuleId: this.hoveredRuleId,
      picking: this.picking,
      pickHover: pickHoverInfo,
    });
  }

  private async syncLiveRulesIfShared(): Promise<void> {
    if (!this.snapshot.session) return;
    const readiness = checkShareReadiness(this.doc, this.scopeKind, this.rules, false);
    if (!readiness.ok) return;
    try {
      const updated = await this.callbacks.onUpdate(this.mode, buildScope(this.scopeKind, this.rules));
      this.snapshot = { ...this.snapshot, session: updated };
    } catch (err: unknown) {
      this.errorBanner = err instanceof Error ? err.message : String(err);
    }
  }

  private async triggerShare(): Promise<void> {
    if (this.busy) return;
    const readiness = checkShareReadiness(this.doc, this.scopeKind, this.rules, false);
    if (!readiness.ok) return;
    this.busy = true;
    this.errorBanner = null;
    this.render();
    try {
      const session = await this.callbacks.onShare(this.mode, buildScope(this.scopeKind, this.rules));
      this.snapshot = { session, expired: null, originRevoked: null, hostOffline: null };
      await this.callbacks.onCopyToken(session.token);
      this.copiedBadge = true;
      this.busy = false;
      this.callbacks.onShareSucceeded(session);
    } catch (err: unknown) {
      this.busy = false;
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.toLowerCase().includes('native') || msg.toLowerCase().includes('host') || msg.toLowerCase().includes('disconnect')) {
        this.snapshot = {
          ...this.snapshot,
          hostOffline: {
            message: msg,
            browser: typeof navigator !== 'undefined' && navigator.userAgent.toLowerCase().includes('firefox') ? 'firefox' : 'chromium',
          },
        };
      } else {
        this.errorBanner = msg;
      }
      this.render();
    }
  }

  private handleScopeClick(target: ScopeKind): void {
    if (target === this.scopeKind) {
      this.pendingScopeSwitch = null;
      this.render();
      return;
    }
    if ((this.scopeKind === 'whitelist' || this.scopeKind === 'blacklist') && this.rules.length > 0) {
      this.pendingScopeSwitch = target;
      this.render();
      return;
    }
    this.scopeKind = target;
    this.pendingScopeSwitch = null;
    this.editingRuleId = null;
    this.quickAddError = null;
    void this.syncLiveRulesIfShared();
    this.render();
    this.syncOverlay();
  }

  private confirmScopeSwitch(): void {
    if (this.pendingScopeSwitch === null) return;
    this.scopeKind = this.pendingScopeSwitch;
    this.rules = [];
    this.pendingScopeSwitch = null;
    this.editingRuleId = null;
    this.editingValue = '';
    this.quickAddError = null;
    void this.syncLiveRulesIfShared();
    this.render();
    this.syncOverlay();
  }

  private handleModeClick(nextMode: ExtensionMode): void {
    if (this.mode === nextMode) return;
    this.mode = nextMode;
    void this.syncLiveRulesIfShared();
    this.render();
  }

  private addQuickRule(): void {
    const val = this.quickAddValue.trim();
    if (!val) return;
    const err = validateCssSelector(this.doc, val);
    if (err) {
      // Add as an inline invalid rule card so A3 error guard is shown and editable.
      const id = nextRuleId();
      this.rules.push({ id, selector: val, source: 'typed' });
      this.editingRuleId = id;
      this.editingValue = val;
      this.quickAddValue = '';
      this.quickAddError = null;
      this.render();
      this.syncOverlay();
      return;
    }
    this.rules.push({ id: nextRuleId(), selector: val, source: 'typed' });
    this.quickAddValue = '';
    this.quickAddError = null;
    void this.syncLiveRulesIfShared();
    this.render();
    this.syncOverlay();
  }

  private commitInlineEdit(ruleId: string): void {
    const val = this.editingValue.trim();
    if (validateCssSelector(this.doc, val) !== null) return;
    const rule = this.rules.find((r) => r.id === ruleId);
    if (rule) rule.selector = val;
    this.editingRuleId = null;
    this.editingValue = '';
    void this.syncLiveRulesIfShared();
    this.render();
    this.syncOverlay();
  }

  private discardInlineEdit(ruleId: string): void {
    const rule = this.rules.find((r) => r.id === ruleId);
    if (rule && validateCssSelector(this.doc, rule.selector) !== null) {
      this.rules = this.rules.filter((r) => r.id !== ruleId);
    }
    this.editingRuleId = null;
    this.editingValue = '';
    this.render();
    this.syncOverlay();
  }

  private removeRule(ruleId: string): void {
    this.rules = this.rules.filter((r) => r.id !== ruleId);
    if (this.editingRuleId === ruleId) {
      this.editingRuleId = null;
      this.editingValue = '';
    }
    if (this.hoveredRuleId === ruleId) {
      this.hoveredRuleId = null;
    }
    void this.syncLiveRulesIfShared();
    this.render();
    this.syncOverlay();
  }

  // --- DOM Builders ---

  private el<K extends keyof HTMLElementTagNameMap>(
    tag: K,
    className?: string,
    text?: string,
  ): HTMLElementTagNameMap[K] {
    const node = this.doc.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  private renderBrand(): HTMLElement {
    const brand = this.el('span', 'ws-brand');
    const mark = this.el('span', 'ws-brand-mark');
    const name = this.el('span');
    name.append(this.doc.createTextNode('web'), this.el('span', 'ws-brand-accent', 'scoop'));
    brand.append(mark, name);
    return brand;
  }

  private renderOriginStrip(): HTMLElement {
    const strip = this.el('div', 'ws-origin');
    strip.dataset.ws = 'origin-strip';
    strip.append(createIcon(this.doc, 'lock-key', 12, '#d2cefd'));

    let host = 'unknown';
    let path = '';
    try {
      const u = new URL(this.doc.defaultView?.location.href ?? 'http://localhost/');
      host = u.host;
      path = u.pathname === '/' ? '' : u.pathname;
    } catch {
      // ignore
    }

    const urlSpan = this.el('span', 'ws-origin-url');
    urlSpan.append(this.el('span', 'ws-origin-host', host), this.el('span', 'ws-origin-path', path));

    const tag = this.el('span', 'ws-origin-tag', 'Origin-locked');
    tag.title = 'Same-origin navigation keeps rules · leaving domain revokes token';

    strip.append(urlSpan, tag);
    return strip;
  }

  private renderSelectorChip(selector: string, scope: ScopeKind): HTMLElement {
    const info = classifyCssSelector(selector);
    const chip = this.el('span', 'ws-sel-chip');
    chip.dataset.ws = 'selector-chip';
    chip.dataset.scope = scope;
    chip.title = `${info.strategy}=${selector} · ${info.stability}`;

    const tag = this.el('span', 'ws-sel-tag');
    if (info.strategy === 'testid') {
      tag.append(createIcon(this.doc, 'flask', 11));
    } else if (info.strategy === 'id') {
      tag.textContent = '#';
    } else if (info.strategy === 'class') {
      tag.textContent = '.';
    } else {
      tag.textContent = '{}';
    }

    const body = this.el('span', 'ws-sel-body');
    const displayVal =
      info.strategy === 'id'
        ? selector.replace(/^#/, '')
        : info.strategy === 'class'
          ? selector.replace(/^\./, '')
          : selector;
    const val = this.el('span', 'ws-sel-val', displayVal);
    const dot = this.el('span', 'ws-sel-dot');
    dot.dataset.stab = info.stability;

    body.append(val, dot);
    chip.append(tag, body);
    return chip;
  }

  private renderModeBlock(activeTone?: 'ro' | 'rw', liveSynced = false): HTMLElement {
    const block = this.el('div', 'ws-mode-block');
    block.dataset.ws = 'mode-block';

    const row = this.el('div', 'ws-mode-row');
    row.append(this.el('span', 'ws-kicker', 'Mode'));

    const seg = this.el('div', 'ws-mode-seg');
    const roBtn = this.el('button', 'ws-mode-btn');
    roBtn.type = 'button';
    roBtn.dataset.ws = 'mode-read-only';
    if (activeTone === 'ro') roBtn.dataset.activeTone = 'ro';
    roBtn.setAttribute('aria-pressed', String(this.mode === 'read-only'));
    roBtn.append(createIcon(this.doc, 'eye', 12), this.doc.createTextNode('Read-only'));
    roBtn.addEventListener('click', () => this.handleModeClick('read-only'));

    const rwBtn = this.el('button', 'ws-mode-btn');
    rwBtn.type = 'button';
    rwBtn.dataset.ws = 'mode-interactive';
    if (activeTone === 'rw') rwBtn.dataset.activeTone = 'rw';
    rwBtn.setAttribute('aria-pressed', String(this.mode === 'interactive'));
    rwBtn.append(createIcon(this.doc, 'cursor-click', 12), this.doc.createTextNode('Interactive'));
    rwBtn.addEventListener('click', () => this.handleModeClick('interactive'));

    seg.append(roBtn, rwBtn);
    row.append(seg, this.el('span', 'ws-spacer'));

    const evalEl = this.el('span', 'ws-eval-indicator');
    evalEl.dataset.ws = 'eval-indicator';
    if (liveSynced && this.mode === 'read-only') {
      evalEl.textContent = 'Live-synced';
    } else if (this.mode === 'read-only') {
      evalEl.append(createIcon(this.doc, 'shield-check', 11, '#9fdcbc'), this.doc.createTextNode('eval off'));
    } else if (this.scopeKind !== 'all') {
      evalEl.append(createIcon(this.doc, 'shield-check', 11, '#9fdcbc'), this.doc.createTextNode('eval blocked'));
    } else {
      evalEl.append(createIcon(this.doc, 'warning', 11, '#e6c98f'), this.doc.createTextNode('eval on'));
    }
    row.append(evalEl);

    const sub = this.el('span', 'ws-mode-sub');
    if (this.mode === 'read-only') {
      sub.textContent = 'Reads outline, text, attrs & HTML · clicks, fill & JS eval blocked';
    } else if (this.scopeKind === 'whitelist') {
      sub.textContent = 'Clicks, fill, keys & scroll in scope · raw JS eval blocked by Whitelist';
    } else if (this.scopeKind === 'blacklist') {
      sub.textContent = 'Clicks, fill, keys & scroll in scope · raw JS eval blocked by Blacklist';
    } else {
      sub.textContent = 'Clicks, fill, keys, scroll & JS eval allowed on this origin';
    }

    block.append(row, sub);
    return block;
  }

  private renderScopeControls(): DocumentFragment {
    const frag = this.doc.createDocumentFragment();

    const header = this.el('div', 'ws-scope-header');
    header.dataset.ws = 'scope-header';
    header.append(this.el('span', 'ws-kicker', 'DOM access scope'), this.el('span', 'ws-spacer'));

    const badge = this.el('span', 'ws-scope-badge');
    if (this.pendingScopeSwitch !== null) {
      badge.dataset.tone = 'warn';
      badge.textContent = 'Confirm switch';
    } else if (this.scopeKind === 'whitelist') {
      badge.dataset.tone = 'whitelist';
      badge.textContent = 'Allow only';
    } else if (this.scopeKind === 'blacklist') {
      badge.dataset.tone = 'blacklist';
      badge.textContent = 'Block / Redact';
    } else {
      badge.dataset.tone = 'muted';
      badge.textContent = '1 mode per tab';
    }
    header.append(badge);

    const barWrap = this.el('div', 'ws-scope-bar-wrap');
    const bar = this.el('div', 'ws-scope-bar');
    bar.dataset.ws = 'scope-bar';

    const items: Array<{ kind: ScopeKind; label: string; icon: ExtIconName }> = [
      { kind: 'all', label: 'All DOM', icon: 'globe-simple' },
      { kind: 'whitelist', label: 'Whitelist', icon: 'funnel' },
      { kind: 'blacklist', label: 'Blacklist', icon: 'prohibit' },
    ];

    for (const item of items) {
      const btn = this.el('button', 'ws-scope-btn');
      btn.type = 'button';
      btn.dataset.ws = `scope-${item.kind}`;
      if (this.pendingScopeSwitch === item.kind) {
        btn.dataset.state = 'pending';
      } else if (this.scopeKind === item.kind) {
        btn.dataset.state = `active-${item.kind}`;
      }
      btn.append(createIcon(this.doc, item.icon, 12), this.doc.createTextNode(item.label));
      btn.addEventListener('click', () => this.handleScopeClick(item.kind));
      bar.append(btn);
    }

    barWrap.append(bar);
    frag.append(header, barWrap);
    return frag;
  }

  private renderSwitchGuard(): HTMLElement {
    const target = this.pendingScopeSwitch!;
    const card = this.el('div', 'ws-switch-guard');
    card.dataset.ws = 'scope-switch-guard';

    const top = this.el('div');
    top.style.display = 'flex';
    top.style.alignItems = 'flex-start';
    top.style.gap = '7px';
    top.append(createIcon(this.doc, 'warning', 14, '#e6c98f'));

    const textCol = this.el('div');
    textCol.style.display = 'flex';
    textCol.style.flexDirection = 'column';
    textCol.style.gap = '2px';
    const currentLabel = scopeLabel(this.scopeKind);
    const targetLabel = scopeLabel(target);
    textCol.append(
      this.el(
        'span',
        'ws-switch-guard-title',
        `Switch to ${targetLabel} and clear ${this.rules.length} ${currentLabel} ${this.rules.length === 1 ? 'rule' : 'rules'}?`,
      ),
      this.el(
        'span',
        'ws-switch-guard-sub',
        'A tab holds one rule list at a time — picked selectors will not carry over.',
      ),
    );
    top.append(textCol);

    const actions = this.el('div', 'ws-switch-guard-actions');
    const cancelBtn = this.el('button', 'ws-btn');
    cancelBtn.type = 'button';
    cancelBtn.dataset.ws = 'switch-guard-cancel';
    cancelBtn.append(this.doc.createTextNode('Cancel '), this.el('span', 'ws-kbd-muted', 'Esc'));
    cancelBtn.addEventListener('click', () => {
      this.pendingScopeSwitch = null;
      this.render();
    });

    const confirmBtn = this.el('button', 'ws-btn ws-btn-danger', 'Switch & clear');
    confirmBtn.type = 'button';
    confirmBtn.dataset.ws = 'switch-guard-confirm';
    confirmBtn.addEventListener('click', () => this.confirmScopeSwitch());

    actions.append(cancelBtn, confirmBtn);
    card.append(top, actions);
    return card;
  }

  private renderRuleBuilder(): HTMLElement {
    const section = this.el('div', 'ws-rules-section');
    const isDimmed = this.pendingScopeSwitch !== null;
    if (isDimmed) section.classList.add('ws-dimmed');
    section.dataset.ws = 'rule-builder';

    const isWhitelist = this.scopeKind === 'whitelist';

    if (this.rules.length === 0) {
      // A4 (Empty Whitelist) or A4b (Empty Blacklist)
      const emptyCard = this.el('div', 'ws-card-dashed');
      emptyCard.style.margin = '0';
      emptyCard.dataset.ws = isWhitelist ? 'empty-whitelist' : 'empty-blacklist';

      const titleRow = this.el('div');
      titleRow.style.display = 'flex';
      titleRow.style.alignItems = 'center';
      titleRow.style.gap = '7px';
      titleRow.append(
        createIcon(this.doc, isWhitelist ? 'funnel' : 'prohibit', 15, isWhitelist ? '#d2cefd' : '#f0a9a9'),
        this.el('span', 'ws-card-title', isWhitelist ? 'No allowed elements yet' : 'No redacted elements yet'),
      );

      const copy = this.el(
        'span',
        'ws-card-copy',
        isWhitelist
          ? 'Everything outside your Whitelist is hidden from the agent. Pick 1 or more elements on the page, or enter a CSS selector below.'
          : 'Without Blacklist rules, the entire page is visible. Pick sensitive bars, chats, or tokens to prune them from HTML & outline.',
      );

      const pickBtn = this.el('button', 'ws-btn ws-btn-accent');
      pickBtn.type = 'button';
      pickBtn.dataset.ws = 'pick-element-btn';
      pickBtn.append(
        createIcon(this.doc, 'crosshair-simple', 13),
        this.doc.createTextNode(isWhitelist ? 'Pick element on page' : 'Pick element'),
        this.el('span', 'ws-kbd', 'P'),
      );
      pickBtn.addEventListener('click', () => {
        this.setPicking(true);
        this.render();
        this.syncOverlay();
      });

      emptyCard.append(titleRow, copy, pickBtn);
      section.append(emptyCard);
      section.append(this.renderQuickAddBar(isWhitelist ? 'or type CSS selector, e.g. #orders-table' : 'or type CSS selector, e.g. .secret-bar'));
      return section;
    }

    // Populated rule list header
    const header = this.el('div', 'ws-rules-header');
    header.append(
      this.el(
        'span',
        'ws-card-title',
        isDimmed
          ? `Existing ${scopeLabel(this.scopeKind)} rules`
          : isWhitelist
            ? 'Allowed selectors'
            : 'Redacted selectors',
      ),
      this.el('span', 'ws-count-badge', String(this.rules.length)),
      this.el('span', 'ws-spacer'),
    );

    if (!isDimmed) {
      const pickBtn = this.el('button', 'ws-btn ws-btn-accent');
      pickBtn.type = 'button';
      pickBtn.dataset.ws = 'pick-element-btn';
      pickBtn.style.height = '24px';
      pickBtn.append(
        createIcon(this.doc, 'crosshair-simple', 12),
        this.doc.createTextNode('Pick element'),
        this.el('span', 'ws-kbd', 'P'),
      );
      pickBtn.addEventListener('click', () => {
        this.setPicking(true);
        this.render();
        this.syncOverlay();
      });
      header.append(pickBtn);
    }
    section.append(header);

    // Rules
    const list = this.el('div', 'ws-rule-list');
    list.dataset.ws = 'rule-list';

    let validCount = 0;
    let totalMatches = 0;
    let unmatchedCount = 0;
    let invalidCount = 0;

    this.rules.forEach((rule, index) => {
      const isEditing = this.editingRuleId === rule.id;
      const cssErr = validateCssSelector(this.doc, isEditing ? this.editingValue : rule.selector);
      const matches = cssErr === null ? countSelectorMatches(this.doc, isEditing ? this.editingValue : rule.selector) : -1;

      if (cssErr !== null) {
        invalidCount++;
      } else {
        validCount++;
        if (matches === 0) unmatchedCount++;
        else totalMatches += matches;
      }

      if (isEditing || cssErr !== null) {
        // Inline SelectorInput editing card (A2 rule #3 / A3 rule #4 invalid CSS)
        const card = this.el('div', 'ws-edit-card');
        card.dataset.ws = cssErr ? 'rule-invalid-card' : 'rule-edit-card';
        if (cssErr) card.dataset.invalid = 'true';

        const top = this.el('div');
        top.style.display = 'flex';
        top.style.alignItems = 'center';
        top.style.gap = '6px';
        const heading = this.el(
          'span',
          undefined,
          cssErr ? 'Invalid CSS selector' : `Editing rule #${index + 1}`,
        );
        heading.style.fontSize = '11px';
        heading.style.fontWeight = '500';
        heading.style.color = cssErr ? '#f0a9a9' : '#cfd3e5';
        const hint = this.el('span', 'ws-mono', cssErr ? `rule #${index + 1}` : 'highlights matches live');
        hint.style.fontSize = '10px';
        hint.style.color = cssErr ? '#f0a9a9' : '#9397ab';
        top.append(heading, this.el('span', 'ws-spacer'), hint);

        const wrap = this.el('div', 'ws-sel-input-wrap');
        if (cssErr) wrap.dataset.state = 'invalid';

        const prefix = this.el('span', 'ws-sel-input-prefix', '{} css');
        const input = this.el('input', 'ws-sel-input');
        input.type = 'text';
        input.dataset.ws = 'rule-edit-input';
        input.value = isEditing ? this.editingValue : rule.selector;
        input.addEventListener('input', () => {
          this.editingRuleId = rule.id;
          this.editingValue = input.value;
          // Update validation UI live without losing focus!
          const nextErr = validateCssSelector(this.doc, input.value);
          const nextMatches = nextErr === null ? countSelectorMatches(this.doc, input.value) : -1;
          wrap.dataset.state = nextErr ? 'invalid' : 'typed';
          card.dataset.invalid = nextErr ? 'true' : 'false';
          countEl.textContent = nextErr ? 'err' : String(nextMatches);
          countEl.dataset.tone = nextErr ? 'invalid' : nextMatches === 0 ? 'zero' : 'ok';
          errLine.textContent = nextErr ?? '';
          errLine.hidden = !nextErr;
          applyBtn.disabled = nextErr !== null;
          this.syncOverlay();
        });
        input.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            this.commitInlineEdit(rule.id);
          } else if (e.key === 'Escape') {
            e.preventDefault();
            this.discardInlineEdit(rule.id);
          }
        });

        const countEl = this.el('span', 'ws-sel-input-count', cssErr ? 'err' : String(matches));
        countEl.dataset.tone = cssErr ? 'invalid' : matches === 0 ? 'zero' : 'ok';
        wrap.append(prefix, input, countEl);

        const errLine = this.el('div', 'ws-input-error', cssErr ?? '');
        errLine.dataset.ws = 'rule-error-msg';
        errLine.hidden = !cssErr;

        const actions = this.el('div');
        actions.style.display = 'flex';
        actions.style.alignItems = 'center';
        actions.style.justifyContent = 'flex-end';
        actions.style.gap = '6px';

        const cancelBtn = this.el('button', 'ws-btn');
        cancelBtn.type = 'button';
        cancelBtn.dataset.ws = 'rule-edit-cancel';
        cancelBtn.style.height = '22px';
        cancelBtn.append(
          this.doc.createTextNode(cssErr ? 'Discard ' : 'Cancel '),
          this.el('span', 'ws-kbd-muted', 'Esc'),
        );
        cancelBtn.addEventListener('click', () => this.discardInlineEdit(rule.id));

        const applyBtn = this.el('button', 'ws-btn ws-btn-accent');
        applyBtn.type = 'button';
        applyBtn.dataset.ws = 'rule-edit-apply';
        applyBtn.style.height = '22px';
        applyBtn.disabled = cssErr !== null;
        applyBtn.append(this.doc.createTextNode('Apply '), this.el('span', 'ws-kbd', 'Enter'));
        applyBtn.addEventListener('click', () => this.commitInlineEdit(rule.id));

        actions.append(cancelBtn, applyBtn);
        card.append(top, wrap, errLine, actions);
        list.append(card);
        return;
      }

      // 0-match amber warning row (A3 rule #3) vs normal rule row
      const isZero = matches === 0;
      const rowContainer = this.el('div', isZero ? 'ws-rule-row-warn' : 'ws-rule-row');
      rowContainer.dataset.ws = isZero ? 'rule-row-zero' : 'rule-row';
      rowContainer.dataset.ruleId = rule.id;
      if (this.hoveredRuleId === rule.id) rowContainer.dataset.hovered = 'true';

      rowContainer.addEventListener('mouseenter', () => {
        if (this.hoveredRuleId === rule.id) return;
        this.hoveredRuleId = rule.id;
        rowContainer.dataset.hovered = 'true';
        this.syncOverlay();
      });
      rowContainer.addEventListener('mouseleave', () => {
        if (this.hoveredRuleId !== rule.id) return;
        this.hoveredRuleId = null;
        delete rowContainer.dataset.hovered;
        this.syncOverlay();
      });

      const innerRow = isZero ? this.el('div', 'ws-rule-row-warn-top') : rowContainer;

      const chipWrap = this.el('div');
      chipWrap.style.flex = '1';
      chipWrap.style.minWidth = '0';
      chipWrap.append(this.renderSelectorChip(rule.selector, this.scopeKind));
      innerRow.append(chipWrap);

      if (rule.source === 'picked') {
        innerRow.append(this.el('span', 'ws-rule-tag', 'picked'));
      }
      if (this.hoveredRuleId === rule.id && !isZero) {
        const onPage = this.el('span', 'ws-rule-onpage');
        onPage.append(createIcon(this.doc, 'eye', 10), this.doc.createTextNode('on page'));
        innerRow.append(onPage);
      }

      const matchPill = this.el('span', 'ws-match-pill');
      matchPill.dataset.ws = 'rule-match-count';
      if (isZero) {
        matchPill.dataset.tone = 'zero';
        matchPill.title = '0 matches on current page';
        matchPill.append(createIcon(this.doc, 'warning', 10), this.doc.createTextNode('0'));
      } else {
        matchPill.dataset.tone = isWhitelist ? 'whitelist' : 'blacklist';
        matchPill.title = `${matches} ${matches === 1 ? 'match' : 'matches'} on page`;
        matchPill.textContent = String(matches);
      }
      innerRow.append(matchPill);

      if (!isDimmed) {
        const editBtn = this.el('button', 'ws-row-action');
        editBtn.type = 'button';
        editBtn.title = 'Edit selector';
        editBtn.dataset.ws = 'rule-edit-btn';
        editBtn.append(createIcon(this.doc, 'pencil-simple', 12));
        editBtn.addEventListener('click', () => {
          this.editingRuleId = rule.id;
          this.editingValue = rule.selector;
          this.render();
          const input = this.root.querySelector<HTMLInputElement>('[data-ws="rule-edit-input"]');
          input?.focus();
        });

        const delBtn = this.el('button', 'ws-row-action');
        delBtn.type = 'button';
        delBtn.title = 'Remove rule';
        delBtn.dataset.ws = 'rule-remove-btn';
        delBtn.dataset.danger = 'true';
        delBtn.append(createIcon(this.doc, 'trash', 12));
        delBtn.addEventListener('click', () => this.removeRule(rule.id));

        innerRow.append(editBtn, delBtn);
      }

      if (isZero) {
        rowContainer.append(
          innerRow,
          this.el('span', 'ws-rule-warn-msg', '0 matches right now · prunes automatically if mounted later'),
        );
      }
      list.append(rowContainer);
    });

    section.append(list);

    if (!isDimmed) {
      section.append(this.renderQuickAddBar('Add CSS selector, e.g. #summary'));

      // Summary bar
      const summary = this.el('div', 'ws-summary-bar');
      const dot = this.el('span');
      dot.style.width = '6px';
      dot.style.height = '6px';
      dot.style.borderRadius = '50%';
      dot.style.background = isWhitelist ? '#9fdcbc' : '#f0a9a9';
      const summaryText = this.el('span');
      if (isWhitelist) {
        summaryText.textContent = `${validCount} ${validCount === 1 ? 'rule' : 'rules'} · ${totalMatches} ${totalMatches === 1 ? 'element' : 'elements'} allowed · outside is invisible`;
      } else {
        const parts = [`${validCount} active · ${totalMatches} hidden`];
        if (unmatchedCount > 0) parts.push(`${unmatchedCount} unmatched`);
        if (invalidCount > 0) parts.push(`${invalidCount} invalid`);
        summaryText.textContent = parts.join(' · ');
      }
      summary.append(dot, summaryText);
      section.append(summary);
    }

    return section;
  }

  private renderQuickAddBar(placeholder: string): HTMLElement {
    const row = this.el('div', 'ws-quick-add');
    const wrap = this.el('div', 'ws-sel-input-wrap');
    wrap.style.flex = '1';

    const prefix = this.el('span', 'ws-sel-input-prefix', '{} css');
    const input = this.el('input', 'ws-sel-input');
    input.type = 'text';
    input.dataset.ws = 'quick-add-input';
    input.placeholder = placeholder;
    input.value = this.quickAddValue;
    input.addEventListener('input', () => {
      this.quickAddValue = input.value;
      this.quickAddError = null;
    });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        this.addQuickRule();
      }
    });

    wrap.append(prefix, input);

    const addBtn = this.el('button', 'ws-btn', 'Add');
    addBtn.type = 'button';
    addBtn.dataset.ws = 'quick-add-btn';
    addBtn.style.height = '28px';
    addBtn.addEventListener('click', () => this.addQuickRule());

    row.append(wrap, addBtn);
    return row;
  }

  private renderPickingView(): void {
    const header = this.el('div', 'ws-header');
    const pill = this.el('span', 'ws-pill');
    pill.dataset.tone = 'picking';
    pill.append(this.el('span', 'ws-pill-dot'), this.doc.createTextNode('Picking'));

    const doneBtn = this.el('button', 'ws-btn');
    doneBtn.type = 'button';
    doneBtn.dataset.ws = 'done-picking-btn';
    doneBtn.style.height = '24px';
    doneBtn.append(this.doc.createTextNode('Done picking '), this.el('span', 'ws-kbd-muted', 'Esc'));
    doneBtn.addEventListener('click', () => this.exitPicking());

    header.append(this.renderBrand(), pill, this.el('span', 'ws-spacer'), doneBtn);

    const body = this.el('div', 'ws-body');
    body.style.padding = '12px';
    body.style.gap = '10px';

    const pickCard = this.el('div', 'ws-pick-card');
    pickCard.dataset.ws = 'picking-card';

    const top = this.el('div');
    top.style.display = 'flex';
    top.style.alignItems = 'center';
    top.style.gap = '6px';
    const dot = this.el('span');
    dot.style.width = '7px';
    dot.style.height = '7px';
    dot.style.borderRadius = '50%';
    dot.style.background = '#9184d9';
    const prompt = this.el('span', undefined, `Click element to add to ${scopeLabel(this.scopeKind)}`);
    prompt.style.color = '#e7e5fe';
    prompt.style.fontWeight = '500';
    top.append(dot, prompt);
    pickCard.append(top);

    if (this.pickHover) {
      const crumb = this.el('div', 'ws-breadcrumb');
      const chainTopDown = [...this.pickHover.chain].reverse().slice(-3);
      chainTopDown.forEach((node, idx) => {
        if (idx > 0) crumb.append(createIcon(this.doc, 'caret-right', 9, '#75798c'));
        const isTarget = node === this.pickHover!.target;
        crumb.append(this.el('span', isTarget ? 'ws-breadcrumb-active' : undefined, shortElementLabel(node)));
      });
      pickCard.append(crumb);

      const gen = generateCssSelectorForElement(this.doc, this.pickHover.target);
      const sugRow = this.el('div');
      sugRow.style.display = 'flex';
      sugRow.style.alignItems = 'center';
      sugRow.style.gap = '6px';
      const sugLabel = this.el('span', undefined, 'Suggested rule:');
      sugLabel.style.fontSize = '11px';
      sugLabel.style.color = '#b2b6ca';
      const matchEl = this.el('span', 'ws-mono', `${gen.matchCount} ${gen.matchCount === 1 ? 'match' : 'matches'}`);
      matchEl.style.fontSize = '10.5px';
      matchEl.style.color = '#9fdcbc';
      sugRow.append(sugLabel, this.renderSelectorChip(gen.selector, this.scopeKind), this.el('span', 'ws-spacer'), matchEl);
      pickCard.append(sugRow);
    } else {
      const hint = this.el('span', 'ws-card-copy', 'Hover any element on the page. Use ↑/↓ or [/] to walk ancestors, Alt+click to pierce overlays.');
      pickCard.append(hint);
    }
    body.append(pickCard);

    const addedHeader = this.el('div', 'ws-rules-header');
    addedHeader.append(
      this.el('span', 'ws-kicker', 'Added so far'),
      this.el('span', 'ws-count-badge', String(this.rules.length)),
    );
    body.append(addedHeader);

    const addedList = this.el('div', 'ws-rule-list');
    for (const rule of this.rules) {
      const row = this.el('div', 'ws-rule-row');
      row.style.background = 'rgba(35, 37, 50, 0.45)';
      const chipWrap = this.el('div');
      chipWrap.style.flex = '1';
      chipWrap.style.minWidth = '0';
      chipWrap.append(this.renderSelectorChip(rule.selector, this.scopeKind));
      const count = countSelectorMatches(this.doc, rule.selector);
      const pillEl = this.el('span', 'ws-match-pill', String(Math.max(0, count)));
      pillEl.dataset.tone = this.scopeKind === 'blacklist' ? 'blacklist' : 'whitelist';
      row.append(chipWrap, pillEl);
      addedList.append(row);
    }
    body.append(addedList);

    const footer = this.el('div', 'ws-footer');
    const meta = this.el('div', 'ws-footer-meta');
    meta.append(
      this.el('span', undefined, 'Multi-pick stays active after click'),
      this.el('span', 'ws-mono', 'Esc finishes'),
    );
    footer.append(meta);

    this.root.replaceChildren(header, body, footer);
  }

  private renderOriginRevokedView(): void {
    const notice = this.snapshot.originRevoked!;
    const header = this.el('div', 'ws-header');
    const pill = this.el('span', 'ws-pill', 'Origin changed · revoked');
    pill.dataset.tone = 'danger';
    const closeBtn = this.el('button', 'ws-icon-btn');
    closeBtn.type = 'button';
    closeBtn.dataset.ws = 'close-btn';
    closeBtn.append(createIcon(this.doc, 'x', 14));
    closeBtn.addEventListener('click', () => this.callbacks.onClose());
    header.append(this.renderBrand(), pill, this.el('span', 'ws-spacer'), closeBtn);

    const body = this.el('div', 'ws-body');
    body.style.padding = '12px';
    body.style.gap = '10px';
    body.dataset.ws = 'origin-revoked-view';

    const strip = this.el('div', 'ws-summary-bar ws-mono');
    const oldEl = this.el('span', undefined, notice.previousOrigin.replace(/^https?:\/\//, ''));
    oldEl.style.textDecoration = 'line-through';
    const newHost = notice.currentOrigin.replace(/^https?:\/\//, '');
    const newEl = this.el('span', undefined, newHost);
    newEl.style.color = '#f2f4fc';
    strip.append(oldEl, createIcon(this.doc, 'arrow-right', 11, '#f0a9a9'), newEl);

    const copy = this.el(
      'span',
      'ws-card-copy',
      `This tab navigated to another origin, so capability token ${maskToken(notice.token)} was automatically revoked to prevent cross-site leaks.`,
    );

    const btn = this.el('button', 'ws-btn ws-btn-accent', `Configure for ${newHost}`);
    btn.type = 'button';
    btn.dataset.ws = 'configure-new-origin-btn';
    btn.style.height = '30px';
    btn.addEventListener('click', () => {
      void this.callbacks.onDismissOriginRevoked();
    });

    body.append(strip, copy, btn);
    this.root.replaceChildren(header, body);
  }

  private renderHostOfflineView(): void {
    const notice = this.snapshot.hostOffline!;
    const header = this.el('div', 'ws-header');
    const pill = this.el('span', 'ws-pill');
    pill.dataset.tone = 'danger';
    pill.append(createIcon(this.doc, 'warning', 10), this.doc.createTextNode('Host offline'));
    const closeBtn = this.el('button', 'ws-icon-btn');
    closeBtn.type = 'button';
    closeBtn.dataset.ws = 'close-btn';
    closeBtn.append(createIcon(this.doc, 'x', 14));
    closeBtn.addEventListener('click', () => this.callbacks.onClose());
    header.append(this.renderBrand(), pill, this.el('span', 'ws-spacer'), closeBtn);

    const body = this.el('div', 'ws-body');
    body.style.padding = '12px';
    body.style.gap = '9px';
    body.dataset.ws = 'host-offline-view';

    const top = this.el('div');
    top.style.display = 'flex';
    top.style.alignItems = 'flex-start';
    top.style.gap = '8px';
    top.append(createIcon(this.doc, 'plugs', 17, '#f0a9a9'));

    const textCol = this.el('div');
    textCol.style.display = 'flex';
    textCol.style.flexDirection = 'column';
    textCol.style.gap = '3px';
    textCol.append(
      this.el('span', 'ws-card-title', 'Local webscoop native host unreachable'),
      this.el(
        'span',
        'ws-card-copy',
        'Native Messaging port dev.wochap.webscoop failed to connect (daemon auto-starts on demand). Verify host manifest:',
      ),
    );
    top.append(textCol);

    const cmd = `webscoop native-host --print-manifest ${notice.browser}`;
    const cmdRow = this.el('div', 'ws-token-row');
    const cmdText = this.el('span', 'ws-token-text', cmd);
    cmdText.style.fontSize = '11px';
    cmdText.style.overflow = 'hidden';
    cmdText.style.textOverflow = 'ellipsis';
    cmdText.style.whiteSpace = 'nowrap';
    const copyCmdBtn = this.el('button', 'ws-icon-btn');
    copyCmdBtn.type = 'button';
    copyCmdBtn.title = 'Copy command';
    copyCmdBtn.append(createIcon(this.doc, 'copy', 12));
    copyCmdBtn.addEventListener('click', () => {
      void this.callbacks.onCopyToken(cmd);
    });
    cmdRow.append(cmdText, copyCmdBtn);

    const retryBtn = this.el('button', 'ws-btn');
    retryBtn.type = 'button';
    retryBtn.dataset.ws = 'retry-host-btn';
    retryBtn.style.height = '30px';
    retryBtn.append(createIcon(this.doc, 'arrows-clockwise', 12), this.doc.createTextNode('Retry native connection'));
    retryBtn.addEventListener('click', () => {
      void this.callbacks.onRetryHost();
    });

    body.append(top, cmdRow, retryBtn);
    this.root.replaceChildren(header, body);
  }

  private renderExpiredView(): void {
    const expired = this.snapshot.expired!;
    const header = this.el('div', 'ws-header');
    const pill = this.el('span', 'ws-pill');
    pill.dataset.tone = 'danger';
    pill.append(this.el('span', 'ws-pill-dot'), this.doc.createTextNode('Expired unused'));

    const closeBtn = this.el('button', 'ws-icon-btn');
    closeBtn.type = 'button';
    closeBtn.dataset.ws = 'close-btn';
    closeBtn.append(createIcon(this.doc, 'x', 14));
    closeBtn.addEventListener('click', () => this.callbacks.onClose());
    header.append(this.renderBrand(), pill, this.el('span', 'ws-spacer'), closeBtn);

    const body = this.el('div', 'ws-body');
    body.dataset.ws = 'expired-view';

    const saved = this.el('div');
    saved.style.display = 'flex';
    saved.style.flexDirection = 'column';
    saved.style.gap = '8px';
    saved.style.padding = '10px 12px';

    const headRow = this.el('div', 'ws-rules-header');
    const intact = this.el('span', 'ws-copied-badge');
    intact.append(createIcon(this.doc, 'check', 10), this.doc.createTextNode('Rules intact'));
    headRow.append(this.el('span', 'ws-kicker', 'Saved configuration'), this.el('span', 'ws-spacer'), intact);
    saved.append(headRow);

    const metaRow = this.el('div');
    metaRow.style.display = 'flex';
    metaRow.style.alignItems = 'center';
    metaRow.style.gap = '6px';
    const modeTag = this.el('span', 'ws-rule-tag', this.mode === 'interactive' ? 'Interactive' : 'Read-only');
    const scopeTag = this.el('span', 'ws-scope-badge', scopeLabel(this.scopeKind));
    scopeTag.dataset.tone = this.scopeKind === 'whitelist' ? 'whitelist' : this.scopeKind === 'blacklist' ? 'blacklist' : 'muted';
    metaRow.append(modeTag, this.doc.createTextNode('·'), scopeTag);
    if (this.rules.length > 0) {
      metaRow.append(this.el('span', 'ws-mono', `${this.rules.length} ${this.rules.length === 1 ? 'rule' : 'rules'}`));
    }
    saved.append(metaRow);

    if (this.rules.length > 0) {
      const list = this.el('div', 'ws-rule-list');
      for (const r of this.rules) {
        const row = this.el('div', 'ws-rule-row');
        row.style.background = 'rgba(35, 37, 50, 0.45)';
        const chipWrap = this.el('div');
        chipWrap.style.flex = '1';
        chipWrap.style.minWidth = '0';
        chipWrap.append(this.renderSelectorChip(r.selector, this.scopeKind));
        const count = Math.max(0, countSelectorMatches(this.doc, r.selector));
        const pillEl = this.el('span', 'ws-match-pill', String(count));
        pillEl.dataset.tone = this.scopeKind === 'blacklist' ? 'blacklist' : 'whitelist';
        row.append(chipWrap, pillEl);
        list.append(row);
      }
      saved.append(list);
    }
    body.append(saved);

    const dock = this.el('div', 'ws-dock');
    dock.dataset.tone = 'expired';
    const top = this.el('div');
    top.style.display = 'flex';
    top.style.alignItems = 'flex-start';
    top.style.gap = '8px';
    top.append(createIcon(this.doc, 'clock-countdown', 17, '#f0a9a9'));
    const textCol = this.el('div');
    textCol.style.display = 'flex';
    textCol.style.flexDirection = 'column';
    textCol.style.gap = '3px';
    textCol.append(
      this.el('span', 'ws-card-title', 'Token expired unused (3:00)'),
      this.el(
        'span',
        'ws-card-copy',
        `No agent used ${maskToken(expired.token)} in time, so it was revoked. Your Mode and ${this.rules.length} ${scopeLabel(this.scopeKind)} ${this.rules.length === 1 ? 'rule is' : 'rules are'} still intact.`,
      ),
    );
    top.append(textCol);

    const renewBtn = this.el('button', 'ws-cta');
    renewBtn.type = 'button';
    renewBtn.dataset.ws = 'copy-new-token-btn';
    renewBtn.disabled = this.busy;
    renewBtn.append(
      createIcon(this.doc, 'arrows-clockwise', 14, '#d2cefd'),
      this.el('span', undefined, 'Copy new token'),
      this.el('span', 'ws-kbd', 'Enter'),
    );
    renewBtn.addEventListener('click', () => {
      void this.triggerShare();
    });

    dock.append(top, renewBtn);
    body.append(dock);

    this.root.replaceChildren(header, this.renderOriginStrip(), body);
  }

  private renderSharedSessionView(session: SidebarSessionInfo): void {
    const isPending = session.state === 'unclaimed';
    const isInteractive = session.mode === 'interactive';
    const tone: 'pending' | 'ro' | 'rw' = isPending ? 'pending' : isInteractive ? 'rw' : 'ro';

    const header = this.el('div', 'ws-header');
    const pill = this.el('span', 'ws-pill');
    pill.dataset.tone = tone;
    pill.dataset.ws = 'session-status-pill';
    const remainingMs = Math.max(0, session.claimExpiresAt - Date.now());
    const pillText = isPending
      ? `Waiting for agent · ${formatCountdown(remainingMs)}`
      : isInteractive
        ? 'Active · Interactive'
        : 'Active · Read-only';
    pill.append(this.el('span', 'ws-pill-dot'), this.doc.createTextNode(pillText));

    const revokeHeaderBtn = this.el('button', 'ws-header-danger-btn', isPending ? 'Revoke' : 'Disconnect');
    revokeHeaderBtn.type = 'button';
    revokeHeaderBtn.dataset.ws = 'header-revoke-btn';
    revokeHeaderBtn.addEventListener('click', () => {
      void this.callbacks.onRevoke();
    });

    const closeBtn = this.el('button', 'ws-icon-btn');
    closeBtn.type = 'button';
    closeBtn.dataset.ws = 'close-btn';
    closeBtn.title = isPending ? 'Hide panel (keeps token waiting) · Alt+Shift+W' : 'Hide panel (keeps session active) · Alt+Shift+W';
    closeBtn.append(createIcon(this.doc, 'x', 14));
    closeBtn.addEventListener('click', () => this.callbacks.onClose());

    header.append(this.renderBrand(), pill, this.el('span', 'ws-spacer'), revokeHeaderBtn, closeBtn);

    const body = this.el('div', 'ws-body');
    body.dataset.ws = isPending ? 'pending-view' : isInteractive ? 'active-rw-view' : 'active-ro-view';

    body.append(
      this.renderModeBlock(isPending ? undefined : isInteractive ? 'rw' : 'ro', !isPending),
      this.el('div', 'ws-divider'),
    );

    if (this.editingActiveRules) {
      body.append(this.renderScopeControls());
      if (this.pendingScopeSwitch !== null) body.append(this.renderSwitchGuard());
      if (this.scopeKind !== 'all') body.append(this.renderRuleBuilder());
    } else {
      const scopeSummary = this.el('div');
      scopeSummary.style.display = 'flex';
      scopeSummary.style.flexDirection = 'column';
      scopeSummary.style.gap = '6px';
      scopeSummary.style.padding = '10px 12px';

      const row = this.el('div', 'ws-rules-header');
      row.append(this.el('span', 'ws-kicker', scopeLabel(this.scopeKind)));
      if (this.scopeKind !== 'all') {
        const countSpan = this.el(
          'span',
          'ws-mono',
          `${this.rules.length} ${this.rules.length === 1 ? 'rule' : 'rules'}`,
        );
        countSpan.style.fontSize = '10.5px';
        countSpan.style.color = this.scopeKind === 'whitelist' ? '#9fdcbc' : '#f0a9a9';
        row.append(countSpan);
      }
      row.append(this.el('span', 'ws-spacer'));

      const editRulesBtn = this.el('button', 'ws-btn');
      editRulesBtn.type = 'button';
      editRulesBtn.dataset.ws = 'edit-rules-btn';
      editRulesBtn.style.height = '22px';
      editRulesBtn.append(
        createIcon(this.doc, isPending ? 'pencil-simple' : 'plus', 11),
        this.doc.createTextNode(isPending ? 'Edit rules' : 'Rule'),
      );
      editRulesBtn.addEventListener('click', () => {
        this.editingActiveRules = true;
        this.render();
      });
      row.append(editRulesBtn);
      scopeSummary.append(row);

      if (this.rules.length > 0) {
        const list = this.el('div', 'ws-rule-list');
        for (const r of this.rules) {
          const rRow = this.el('div', 'ws-rule-row');
          rRow.style.background = 'rgba(35, 37, 50, 0.45)';
          const chipWrap = this.el('div');
          chipWrap.style.flex = '1';
          chipWrap.style.minWidth = '0';
          chipWrap.append(this.renderSelectorChip(r.selector, this.scopeKind));
          const cnt = Math.max(0, countSelectorMatches(this.doc, r.selector));
          const p = this.el('span', 'ws-match-pill', String(cnt));
          p.dataset.tone = this.scopeKind === 'blacklist' ? 'blacklist' : 'whitelist';
          rRow.append(chipWrap, p);
          list.append(rRow);
        }
        scopeSummary.append(list);
      }

      const liveNote = this.el('span', 'ws-mode-sub', 'Rule edits apply immediately to the next agent command.');
      scopeSummary.append(liveNote);
      body.append(scopeSummary);
    }

    // Session Dock (B1 Pending vs B2/B3 Active)
    const dock = this.el('div', 'ws-dock');
    dock.dataset.tone = tone;

    if (isPending) {
      const top = this.el('div');
      top.style.display = 'flex';
      top.style.alignItems = 'flex-start';
      top.style.gap = '8px';
      top.append(createIcon(this.doc, 'hourglass-medium', 16, '#e6c98f'));
      const textCol = this.el('div');
      textCol.style.flex = '1';
      textCol.style.minWidth = '0';
      textCol.style.display = 'flex';
      textCol.style.flexDirection = 'column';
      textCol.append(
        this.el('span', 'ws-card-title', "Waiting for agent's first command"),
        this.el('span', 'ws-mode-sub', 'Timer stops once claimed · auto-revokes at 0:00'),
      );
      const timerCol = this.el('div');
      timerCol.style.display = 'flex';
      timerCol.style.flexDirection = 'column';
      timerCol.style.alignItems = 'flex-end';
      const cd = this.el('span', 'ws-mono', formatCountdown(remainingMs));
      cd.dataset.ws = 'pending-countdown';
      cd.style.fontSize = '15px';
      cd.style.fontWeight = '600';
      cd.style.color = '#e6c98f';
      const ofEl = this.el('span', undefined, 'of 3:00');
      ofEl.style.fontSize = '9.5px';
      ofEl.style.color = '#9397ab';
      timerCol.append(cd, ofEl);
      top.append(textCol, timerCol);
      dock.append(top);

      const track = this.el('div', 'ws-progress-track');
      const fill = this.el('div', 'ws-progress-fill');
      fill.style.width = `${Math.max(0, Math.min(100, (remainingMs / 180_000) * 100)).toFixed(1)}%`;
      track.append(fill);
      dock.append(track);
    } else {
      const telRow = this.el('div');
      telRow.style.display = 'flex';
      telRow.style.alignItems = 'center';
      telRow.style.gap = '7px';
      const dot = this.el('span', 'ws-pill-dot');
      dot.style.background = isInteractive ? '#9fdcbc' : '#85cad4';
      const actionSpan = this.el(
        'span',
        undefined,
        session.lastAction ? `Last action: ${session.lastAction}` : 'Session claimed · ready',
      );
      actionSpan.dataset.ws = 'last-action';
      actionSpan.style.flex = '1';
      actionSpan.style.minWidth = '0';
      actionSpan.style.fontSize = '11.5px';
      actionSpan.style.overflow = 'hidden';
      actionSpan.style.textOverflow = 'ellipsis';
      actionSpan.style.whiteSpace = 'nowrap';

      const stats = this.el(
        'span',
        'ws-mono',
        `${session.lastActionAt ? `${formatAge(session.lastActionAt)} · ` : ''}${session.commandCount} cmds`,
      );
      stats.dataset.ws = 'cmd-stats';
      stats.style.fontSize = '10.5px';
      stats.style.color = isInteractive ? '#9fdcbc' : '#b2b6ca';
      telRow.append(dot, actionSpan, stats);
      dock.append(telRow);
    }

    // Token Row
    const tokenRow = this.el('div', 'ws-token-row');
    tokenRow.append(
      createIcon(this.doc, 'key', 13, isPending ? '#d2cefd' : isInteractive ? '#9fdcbc' : '#85cad4'),
      this.el('span', 'ws-token-text', maskToken(session.token)),
    );
    if (this.copiedBadge) {
      const badge = this.el('span', 'ws-copied-badge');
      badge.append(createIcon(this.doc, 'check', 10), this.doc.createTextNode('Copied'));
      tokenRow.append(badge);
    }

    const copyBtn = this.el('button', 'ws-btn');
    copyBtn.type = 'button';
    copyBtn.dataset.ws = 'copy-token-again-btn';
    copyBtn.title = 'Copy token';
    copyBtn.style.height = '24px';
    copyBtn.append(createIcon(this.doc, 'copy', 12), ...(isPending ? [] : [this.doc.createTextNode('Copy')]));
    copyBtn.addEventListener('click', () => {
      void this.callbacks.onCopyToken(session.token).then(() => {
        this.copiedBadge = true;
        this.render();
      });
    });

    const rotateBtn = this.el('button', 'ws-btn');
    rotateBtn.type = 'button';
    rotateBtn.dataset.ws = 'rotate-token-btn';
    rotateBtn.title = 'Rotate token';
    rotateBtn.style.height = '24px';
    rotateBtn.append(createIcon(this.doc, 'arrows-clockwise', 12), ...(isPending ? [] : [this.doc.createTextNode('Rotate')]));
    rotateBtn.addEventListener('click', () => {
      void this.callbacks.onRotate().then((next) => {
        this.snapshot = { ...this.snapshot, session: next };
        void this.callbacks.onCopyToken(next.token);
        this.copiedBadge = true;
        this.render();
      });
    });

    tokenRow.append(copyBtn, rotateBtn);
    dock.append(tokenRow);

    if (isPending) {
      const bottom = this.el('div');
      bottom.style.display = 'flex';
      bottom.style.alignItems = 'center';
      bottom.style.justifyContent = 'space-between';
      bottom.style.gap = '8px';
      const cliHint = this.el('span', 'ws-mono', `webscoop tab outline ${maskToken(session.token)}`);
      cliHint.style.fontSize = '10.5px';
      cliHint.style.color = '#9397ab';
      cliHint.style.overflow = 'hidden';
      cliHint.style.textOverflow = 'ellipsis';
      cliHint.style.whiteSpace = 'nowrap';

      const revokeBtn = this.el('button', 'ws-btn ws-btn-danger');
      revokeBtn.type = 'button';
      revokeBtn.dataset.ws = 'revoke-btn';
      revokeBtn.append(createIcon(this.doc, 'prohibit', 12), this.doc.createTextNode('Revoke'));
      revokeBtn.addEventListener('click', () => {
        void this.callbacks.onRevoke();
      });
      bottom.append(cliHint, revokeBtn);
      dock.append(bottom);
    } else {
      const disconnectBtn = this.el('button', 'ws-disconnect-btn');
      disconnectBtn.type = 'button';
      disconnectBtn.dataset.ws = 'disconnect-btn';
      disconnectBtn.append(createIcon(this.doc, 'plugs', 13), this.doc.createTextNode('Disconnect & revoke token'));
      disconnectBtn.addEventListener('click', () => {
        void this.callbacks.onRevoke();
      });
      dock.append(disconnectBtn);
    }

    body.append(dock);
    this.root.replaceChildren(header, this.renderOriginStrip(), body);
  }

  render(): void {
    if (!this.open) return;

    if (this.picking) {
      this.renderPickingView();
      return;
    }
    if (this.snapshot.originRevoked) {
      this.renderOriginRevokedView();
      return;
    }
    if (this.snapshot.hostOffline) {
      this.renderHostOfflineView();
      return;
    }
    if (this.snapshot.session) {
      this.renderSharedSessionView(this.snapshot.session);
      return;
    }
    if (this.snapshot.expired) {
      this.renderExpiredView();
      return;
    }

    // Core Configuration Views (A1, A2, A2b, A3, A4, A4b)
    const header = this.el('div', 'ws-header');
    const pill = this.el('span', 'ws-pill');
    pill.dataset.ws = 'session-status-pill';
    pill.append(this.el('span', 'ws-pill-dot'), this.doc.createTextNode('Not shared'));

    const closeBtn = this.el('button', 'ws-icon-btn');
    closeBtn.type = 'button';
    closeBtn.dataset.ws = 'close-btn';
    closeBtn.title = 'Hide panel · Alt+Shift+W';
    closeBtn.append(createIcon(this.doc, 'x', 14));
    closeBtn.addEventListener('click', () => this.callbacks.onClose());

    header.append(this.renderBrand(), pill, this.el('span', 'ws-spacer'), closeBtn);

    const body = this.el('div', 'ws-body');
    body.append(this.renderModeBlock(), this.el('div', 'ws-divider'), this.renderScopeControls());

    if (this.pendingScopeSwitch !== null) {
      body.append(this.renderSwitchGuard());
    }

    if (this.scopeKind === 'all') {
      const allCard = this.el('div', 'ws-card');
      allCard.dataset.ws = 'all-dom-card';
      const top = this.el('div');
      top.style.display = 'flex';
      top.style.alignItems = 'center';
      top.style.gap = '7px';
      const nodeCount = countDocumentNodes(this.doc).toLocaleString();
      const countEl = this.el('span', 'ws-mono', `${nodeCount} nodes`);
      countEl.style.fontSize = '10.5px';
      countEl.style.color = '#b2b6ca';
      top.append(
        createIcon(this.doc, 'file-html', 14, '#d2cefd'),
        this.el('span', 'ws-card-title', 'Entire document accessible'),
        this.el('span', 'ws-spacer'),
        countEl,
      );
      const host = this.doc.defaultView?.location.host ?? 'this origin';
      allCard.append(
        top,
        this.el(
          'span',
          'ws-card-copy',
          `Agent can read the full page DOM on ${host}. Switch to Whitelist or Blacklist to restrict subtrees.`,
        ),
      );
      body.append(allCard);
    } else {
      body.append(this.renderRuleBuilder());
    }

    const editingInvalid =
      this.editingRuleId !== null && validateCssSelector(this.doc, this.editingValue) !== null;
    const readiness = checkShareReadiness(this.doc, this.scopeKind, this.rules, editingInvalid);

    const children: HTMLElement[] = [header, this.renderOriginStrip(), body];

    if (this.errorBanner) {
      const errBanner = this.el('div', 'ws-guard-banner');
      errBanner.dataset.tone = 'danger';
      errBanner.append(createIcon(this.doc, 'warning-circle', 13), this.el('span', undefined, this.errorBanner));
      children.push(errBanner);
    } else if (!readiness.ok && readiness.reason === 'empty-whitelist') {
      const warnBanner = this.el('div', 'ws-guard-banner');
      warnBanner.dataset.tone = 'warn';
      warnBanner.dataset.ws = 'empty-whitelist-guard';
      warnBanner.append(
        createIcon(this.doc, 'warning', 13),
        this.el('span', undefined, 'Add at least 1 matching Whitelist rule to share'),
      );
      children.push(warnBanner);
    } else if (!readiness.ok && readiness.reason === 'invalid-css') {
      const errBanner = this.el('div', 'ws-guard-banner');
      errBanner.dataset.tone = 'danger';
      errBanner.dataset.ws = 'invalid-css-guard';
      errBanner.append(
        createIcon(this.doc, 'warning-circle', 13),
        this.el(
          'span',
          undefined,
          `Fix or discard ${readiness.invalidCount} invalid ${readiness.invalidCount === 1 ? 'selector' : 'selectors'} before sharing`,
        ),
      );
      children.push(errBanner);
    }

    // Footer CTA
    const footer = this.el('div', 'ws-footer');
    const meta = this.el('div', 'ws-footer-meta');
    const summaryLabel =
      this.scopeKind === 'all'
        ? `${this.mode === 'interactive' ? 'Interactive' : 'Read-only'} · All DOM`
        : this.scopeKind === 'blacklist' && this.rules.length === 0
          ? 'Blacklist (0 rules · full page)'
          : `${this.mode === 'interactive' ? 'Interactive' : 'Read-only'} · ${scopeLabel(this.scopeKind)} (${this.rules.length} ${this.rules.length === 1 ? 'rule' : 'rules'})`;
    meta.append(
      this.el('span', undefined, summaryLabel),
      this.el('span', 'ws-mono', '3:00 to claim · closes on copy'),
    );

    const cta = this.el('button', 'ws-cta');
    cta.type = 'button';
    cta.dataset.ws = 'copy-token-share-btn';
    cta.disabled = !readiness.ok || this.busy;
    cta.append(
      createIcon(this.doc, 'copy', 14, '#d2cefd'),
      this.el('span', undefined, this.busy ? 'Sharing…' : 'Copy token & share'),
      ...(readiness.ok ? [this.el('span', 'ws-kbd', 'Enter')] : []),
    );
    cta.addEventListener('click', () => {
      void this.triggerShare();
    });

    footer.append(meta, cta);
    children.push(footer);

    this.root.replaceChildren(...children);
  }
}
