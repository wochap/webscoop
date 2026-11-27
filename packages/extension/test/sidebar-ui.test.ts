import { JSDOM } from 'jsdom';
import { describe, expect, it, vi } from 'vitest';
import {
  isHttpUrl,
  RESTRICTED_POPUP_PATH,
  syncTabAction,
  TOOLBAR_STATE_SPECS,
  type ToolbarVisualState,
} from '../src/action-controller';
import {
  formatCountdown,
  generateCssSelectorForElement,
  ISOLATED_EVENTS,
  maskToken,
  validateCssSelector,
  walkChain,
} from '../src/dom-helpers';
import { ContentDomSession } from '../src/dom-session';
import { mountExtensionUi, PANEL_WIDTH } from '../src/mount';
import { ExtensionOverlay } from '../src/overlay';
import { ExtensionPicker } from '../src/picker';
import { ExtensionSidebar, type SidebarCallbacks } from '../src/sidebar';
import type { SidebarSessionInfo } from '../src/sidebar-state';
import { ExtensionToast } from '../src/toast';
import type { WebExtApi } from '../src/webext';

function createFixtureDom(bodyHtml: string, url = 'https://portal.example.test/orders') {
  const dom = new JSDOM(`<!doctype html><html><head><title>Orders</title></head><body>${bodyHtml}</body></html>`, {
    url,
    pretendToBeVisual: true,
  });
  return dom;
}

function mockCallbacks(overrides: Partial<SidebarCallbacks> = {}): SidebarCallbacks {
  return {
    onClose: vi.fn(),
    onShare: vi.fn(async (mode, scope): Promise<SidebarSessionInfo> => ({
      publicTabId: 'ext_1',
      browserTabId: 1,
      origin: 'https://portal.example.test',
      url: 'https://portal.example.test/orders',
      title: 'Orders',
      token: 'ws_7f3a11223344556677889c2e',
      state: 'unclaimed',
      claimExpiresAt: Date.now() + 180_000,
      mode,
      scope,
      commandCount: 0,
    })),
    onUpdate: vi.fn(async (mode, scope): Promise<SidebarSessionInfo> => ({
      publicTabId: 'ext_1',
      browserTabId: 1,
      origin: 'https://portal.example.test',
      url: 'https://portal.example.test/orders',
      title: 'Orders',
      token: 'ws_7f3a11223344556677889c2e',
      state: 'active',
      claimExpiresAt: Date.now() + 180_000,
      mode,
      scope,
      commandCount: 3,
      lastAction: 'outline',
      lastActionAt: Date.now() - 4_000,
    })),
    onRotate: vi.fn(async (): Promise<SidebarSessionInfo> => ({
      publicTabId: 'ext_1',
      browserTabId: 1,
      origin: 'https://portal.example.test',
      url: 'https://portal.example.test/orders',
      title: 'Orders',
      token: 'ws_aaaa1122334455667788bbbb',
      state: 'unclaimed',
      claimExpiresAt: Date.now() + 180_000,
      mode: 'read-only',
      scope: { kind: 'all' },
      commandCount: 0,
    })),
    onRevoke: vi.fn(async () => {}),
    onRetryHost: vi.fn(async () => {}),
    onDismissOriginRevoked: vi.fn(async () => {}),
    onCopyToken: vi.fn(async () => true),
    onShareSucceeded: vi.fn(),
    onPickingChange: vi.fn(),
    ...overrides,
  };
}

describe('Task 1.1: pure DOM helpers & formatting', () => {
  it('walks ancestor chain below body and generates CSS selectors via @webscoop/core', () => {
    const dom = createFixtureDom(
      '<main><section id="orders-sec"><table id="orders-table"><tbody><tr class="invoice-row"><td>INV-1</td></tr></tbody></table></section></main>',
    );
    const td = dom.window.document.querySelector('td')!;
    const chain = walkChain(td);
    expect(chain.map((e) => e.tagName.toLowerCase())).toEqual(['td', 'tr', 'tbody', 'table', 'section', 'main']);

    const table = dom.window.document.getElementById('orders-table')!;
    const generated = generateCssSelectorForElement(dom.window.document, table);
    expect(generated.selector).toBe('#orders-table');
    expect(generated.matchCount).toBe(1);

    expect(validateCssSelector(dom.window.document, 'div[data-secret=')).not.toBeNull();
    expect(validateCssSelector(dom.window.document, '#orders-table')).toBeNull();
    expect(maskToken('ws_7f3a11223344556677889c2e')).toBe('ws_7f3a…9c2e');
    expect(formatCountdown(162_000)).toBe('2:42');
    expect(ISOLATED_EVENTS).toContain('keydown');
    expect(ISOLATED_EVENTS).toContain('click');
  });
});

describe('Task 1.2: closed Shadow DOM mount, margin push/restore, and event isolation', () => {
  it('mounts three closed shadow roots, pushes/restores margin-right, and stops bubble events', () => {
    const dom = createFixtureDom('<div id="app">Hello</div>');
    const doc = dom.window.document;
    doc.documentElement.style.marginRight = '12px';

    const mounted = mountExtensionUi(doc);
    // Closed shadow roots return null on host.shadowRoot
    expect(mounted.panelHost.shadowRoot).toBeNull();
    expect(mounted.overlayHost.shadowRoot).toBeNull();
    expect(mounted.toastHost.shadowRoot).toBeNull();
    expect(doc.documentElement.contains(mounted.panelHost)).toBe(true);
    expect(doc.documentElement.contains(mounted.overlayHost)).toBe(true);
    expect(doc.documentElement.contains(mounted.toastHost)).toBe(true);

    // Opening pushes margin-right to 400px; closing restores original 12px.
    mounted.setSidebarOpen(true);
    expect(doc.documentElement.style.getPropertyValue('margin-right')).toBe(`${PANEL_WIDTH}px`);
    mounted.setSidebarOpen(false);
    expect(doc.documentElement.style.getPropertyValue('margin-right')).toBe('12px');

    // Bubble-phase isolation: keydown & click inside panel never reach host document listeners.
    let hostKeydowns = 0;
    let hostClicks = 0;
    doc.addEventListener('keydown', () => {
      hostKeydowns++;
    });
    doc.addEventListener('click', () => {
      hostClicks++;
    });

    const input = doc.createElement('input');
    mounted.panel.appendChild(input);
    input.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: '/', bubbles: true, composed: true }));
    input.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'p', bubbles: true, composed: true }));
    input.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, composed: true }));

    expect(hostKeydowns).toBe(0);
    expect(hostClicks).toBe(0);

    mounted.unmount();
    expect(doc.documentElement.contains(mounted.panelHost)).toBe(false);
  });
});

describe('Task 1.3 & 4.2: restricted-page popup switching and 6 per-tab toolbar badge states', () => {
  it('sets restricted.html on non-http(s) tabs and empty popup on http(s) tabs, with all 6 D1 badge states', async () => {
    expect(isHttpUrl('https://portal.example.test/orders')).toBe(true);
    expect(isHttpUrl('http://127.0.0.1:8080/')).toBe(true);
    expect(isHttpUrl('chrome://settings/passwords')).toBe(false);
    expect(isHttpUrl('about:config')).toBe(false);
    expect(isHttpUrl('moz-extension://abc-123/popup.html')).toBe(false);

    const setPopup = vi.fn();
    const setIcon = vi.fn();
    const setBadgeText = vi.fn();
    const setBadgeBackgroundColor = vi.fn();
    const setBadgeTextColor = vi.fn();
    const setTitle = vi.fn();

    const mockExt = {
      action: { setPopup, setIcon, setBadgeText, setBadgeBackgroundColor, setBadgeTextColor, setTitle },
    } as unknown as WebExtApi;

    // Restricted URL attaches restricted.html
    await syncTabAction(mockExt, 10, 'chrome://settings/passwords', 'idle');
    expect(setPopup).toHaveBeenLastCalledWith({ tabId: 10, popup: RESTRICTED_POPUP_PATH });
    expect(setBadgeText).toHaveBeenLastCalledWith({ tabId: 10, text: '' });

    await syncTabAction(mockExt, 11, 'about:config', 'idle');
    expect(setPopup).toHaveBeenLastCalledWith({ tabId: 11, popup: RESTRICTED_POPUP_PATH });

    // All 6 per-tab states on http(s) tabs keep popup: "" and apply exact D1 badge/colors
    const states: ToolbarVisualState[] = ['idle', 'configuring', 'pending', 'active-ro', 'active-rw', 'expired'];
    for (let i = 0; i < states.length; i++) {
      const st = states[i]!;
      const tabId = 20 + i;
      await syncTabAction(mockExt, tabId, 'https://portal.example.test/orders', st);
      const spec = TOOLBAR_STATE_SPECS[st];
      expect(setPopup).toHaveBeenLastCalledWith({ tabId, popup: '' });
      expect(setBadgeText).toHaveBeenLastCalledWith({ tabId, text: spec.badgeText });
      expect(setIcon).toHaveBeenLastCalledWith({
        tabId,
        path: {
          16: `icons/icon-${spec.iconPrefix}-16.png`,
          32: `icons/icon-${spec.iconPrefix}-32.png`,
        },
      });
      if (spec.badgeText) {
        expect(setBadgeBackgroundColor).toHaveBeenLastCalledWith({ tabId, color: spec.badgeColor });
        expect(setBadgeTextColor).toHaveBeenLastCalledWith({ tabId, color: '#161826' });
      }
    }
  });
});

describe('Tasks 2.1, 2.2, 2.3: sidebar controls, A2b switch guard, rule builder, and A4/A4b CTA gating', () => {
  it('enforces empty-Whitelist CTA disable vs empty-Blacklist enable, A2b switch guard, 0-match warning, and invalid CSS guard', () => {
    const dom = createFixtureDom(
      '<table id="orders-table"><tbody><tr class="invoice-row"><td>1</td></tr><tr class="invoice-row"><td>2</td></tr></tbody></table>',
    );
    const doc = dom.window.document;
    const mounted = mountExtensionUi(doc);
    const overlay = new ExtensionOverlay(doc, mounted.overlay);
    const sidebar = new ExtensionSidebar(doc, mounted.panel, overlay, mockCallbacks());
    mounted.setSidebarOpen(true);
    sidebar.setOpen(true);

    // A1 default: Read-only + All DOM -> CTA enabled
    expect(mounted.panel.querySelector('[data-ws="eval-indicator"]')?.textContent).toContain('eval off');
    expect(mounted.panel.querySelector<HTMLButtonElement>('[data-ws="copy-token-share-btn"]')?.disabled).toBe(false);

    // A4: Switch to Whitelist with 0 rules -> CTA disabled
    mounted.panel.querySelector<HTMLButtonElement>('[data-ws="scope-whitelist"]')?.click();
    expect(mounted.panel.querySelector('[data-ws="empty-whitelist-guard"]')).not.toBeNull();
    expect(mounted.panel.querySelector<HTMLButtonElement>('[data-ws="copy-token-share-btn"]')?.disabled).toBe(true);

    // A4b: Switch to Blacklist with 0 rules -> CTA enabled
    mounted.panel.querySelector<HTMLButtonElement>('[data-ws="scope-blacklist"]')?.click();
    expect(mounted.panel.querySelector('[data-ws="empty-blacklist"]')).not.toBeNull();
    expect(mounted.panel.querySelector<HTMLButtonElement>('[data-ws="copy-token-share-btn"]')?.disabled).toBe(false);

    // Switch back to Whitelist and add 2 rules via quick-add
    mounted.panel.querySelector<HTMLButtonElement>('[data-ws="scope-whitelist"]')?.click();
    const addRule = (sel: string) => {
      const inp = mounted.panel.querySelector<HTMLInputElement>('[data-ws="quick-add-input"]')!;
      inp.value = sel;
      inp.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
      mounted.panel.querySelector<HTMLButtonElement>('[data-ws="quick-add-btn"]')?.click();
    };
    addRule('#orders-table');
    addRule('.invoice-row');
    expect(mounted.panel.querySelectorAll('[data-ws="rule-row"]').length).toBe(2);
    expect(mounted.panel.querySelector<HTMLButtonElement>('[data-ws="copy-token-share-btn"]')?.disabled).toBe(false);

    // Interactive + Whitelist shows `eval blocked`
    mounted.panel.querySelector<HTMLButtonElement>('[data-ws="mode-interactive"]')?.click();
    expect(mounted.panel.querySelector('[data-ws="eval-indicator"]')?.textContent).toContain('eval blocked');

    // A2b: Clicking Blacklist with 2 Whitelist rules opens confirmation guard
    mounted.panel.querySelector<HTMLButtonElement>('[data-ws="scope-blacklist"]')?.click();
    const guard = mounted.panel.querySelector('[data-ws="scope-switch-guard"]');
    expect(guard?.textContent).toContain('Switch to Blacklist and clear 2 Whitelist rules?');

    // Cancel preserves the 2 Whitelist rules
    mounted.panel.querySelector<HTMLButtonElement>('[data-ws="switch-guard-cancel"]')?.click();
    expect(mounted.panel.querySelector('[data-ws="scope-switch-guard"]')).toBeNull();
    expect(mounted.panel.querySelectorAll('[data-ws="rule-row"]').length).toBe(2);

    // Confirm clears rules and switches to Blacklist
    mounted.panel.querySelector<HTMLButtonElement>('[data-ws="scope-blacklist"]')?.click();
    mounted.panel.querySelector<HTMLButtonElement>('[data-ws="switch-guard-confirm"]')?.click();
    expect(mounted.panel.querySelector('[data-ws="empty-blacklist"]')).not.toBeNull();

    // A3: 0-match amber warning & invalid CSS coral guard
    addRule('.nonexistent-bar');
    expect(mounted.panel.querySelector('[data-ws="rule-row-zero"]')?.textContent).toContain('0 matches right now');
    expect(mounted.panel.querySelector<HTMLButtonElement>('[data-ws="copy-token-share-btn"]')?.disabled).toBe(false);

    addRule('div[data-secret=');
    expect(mounted.panel.querySelector('[data-ws="rule-invalid-card"]')).not.toBeNull();
    expect(mounted.panel.querySelector('[data-ws="invalid-css-guard"]')).not.toBeNull();
    expect(mounted.panel.querySelector<HTMLButtonElement>('[data-ws="copy-token-share-btn"]')?.disabled).toBe(true);

    sidebar.dispose();
    overlay.dispose();
    mounted.unmount();
  });
});

describe('Tasks 3.1, 3.2, 3.3: multi-element visual picker, overlays, toast, and C4b ripples', () => {
  it('picks multiple elements with ancestor walk while suppressing host clicks and renders toast + C4b ripple', async () => {
    const dom = createFixtureDom(
      '<form role="search"><input id="q" /></form><table id="orders-table"><tbody><tr><td id="cell-1">INV-1</td></tr></tbody></table><button id="export">Export CSV</button>',
    );
    const doc = dom.window.document;
    let hostClicks = 0;
    doc.getElementById('orders-table')!.addEventListener('click', () => {
      hostClicks++;
    });

    const mounted = mountExtensionUi(doc);
    const overlay = new ExtensionOverlay(doc, mounted.overlay);
    const toast = new ExtensionToast(doc, mounted.toast);
    const cbs = mockCallbacks();
    const sidebar = new ExtensionSidebar(doc, mounted.panel, overlay, cbs);
    const picker = new ExtensionPicker(dom.window as unknown as Window, {
      isActive: () => sidebar.isPicking(),
      onHover: (h) => sidebar.setPickHover(h),
      onPick: (el) => sidebar.handlePickedElement(el),
      onExit: () => sidebar.exitPicking(),
    });

    mounted.setSidebarOpen(true);
    sidebar.setOpen(true);
    mounted.panel.querySelector<HTMLButtonElement>('[data-ws="scope-whitelist"]')?.click();
    mounted.panel.querySelector<HTMLButtonElement>('[data-ws="pick-element-btn"]')?.click();
    expect(sidebar.isPicking()).toBe(true);

    // Hover #cell-1, walk up 3 steps ([ -> tr -> tbody -> table#orders-table), click to append
    const cell = doc.getElementById('cell-1')!;
    cell.dispatchEvent(new dom.window.MouseEvent('mousemove', { bubbles: true }));
    for (let i = 0; i < 3; i++) {
      dom.window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: '[', bubbles: true }));
    }
    cell.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }));
    expect(hostClicks).toBe(0);
    // Multi-pick stays active after click!
    expect(sidebar.isPicking()).toBe(true);

    // Pick #q too
    const q = doc.getElementById('q')!;
    q.dispatchEvent(new dom.window.MouseEvent('mousemove', { bubbles: true }));
    q.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }));

    // Exit with Esc
    dom.window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(sidebar.isPicking()).toBe(false);
    expect(mounted.panel.querySelectorAll('[data-ws="rule-row"]').length).toBe(2);

    // C4a Toast with Open button
    const onOpen = vi.fn();
    toast.showCopied({
      token: 'ws_7f3a11223344556677889c2e',
      claimExpiresAt: Date.now() + 180_000,
      onOpen,
      durationMs: 4_000,
    });
    expect(mounted.toast.querySelector('[data-ws="copied-toast"]')?.textContent).toContain('ws_7f3a…9c2e');
    mounted.toast.querySelector<HTMLButtonElement>('[data-ws="toast-open"]')?.click();
    expect(onOpen).toHaveBeenCalledTimes(1);

    // C4b Interactive click renders agent action flash + ripple in <webscoop-visuals>
    const btn = doc.getElementById('export')!;
    btn.getBoundingClientRect = () =>
      ({ left: 100, top: 50, width: 90, height: 28, right: 190, bottom: 78, x: 100, y: 50, toJSON: () => ({}) }) as DOMRect;
    const domSession = new ContentDomSession(doc, () => 'https://portal.example.test', () => 'https://portal.example.test/orders');
    const resolved = (await domSession.execute({
      method: 'resolve',
      scope: { kind: 'all' },
      boundOrigin: 'https://portal.example.test',
      candidate: { strategy: 'id', value: 'export', stability: 'stable' },
    })) as Array<{ domRefId: string }>;
    await domSession.execute({
      method: 'click',
      scope: { kind: 'all' },
      boundOrigin: 'https://portal.example.test',
      domRefId: resolved[0]!.domRefId,
      visual: true,
    });
    expect(doc.documentElement.querySelector('webscoop-visuals')).not.toBeNull();

    picker.dispose();
    toast.dispose();
    sidebar.dispose();
    overlay.dispose();
    mounted.unmount();
  });
});

describe('Task 4.1: session lifecycle views (B1–B5b)', () => {
  it('renders B1 Pending, B2 Active RO, B3 Active RW, B4 Expired preserving rules, B5a Origin changed, and B5b Host offline', () => {
    const dom = createFixtureDom('<table id="orders-table"></table>');
    const doc = dom.window.document;
    const mounted = mountExtensionUi(doc);
    const overlay = new ExtensionOverlay(doc, mounted.overlay);
    const sidebar = new ExtensionSidebar(doc, mounted.panel, overlay, mockCallbacks());
    mounted.setSidebarOpen(true);
    sidebar.setOpen(true);

    // B1 Pending claim
    sidebar.applySnapshot({
      session: {
        publicTabId: 'ext_1',
        browserTabId: 1,
        origin: 'https://portal.example.test',
        url: 'https://portal.example.test/orders',
        title: 'Orders',
        token: 'ws_7f3a11223344556677889c2e',
        state: 'unclaimed',
        claimExpiresAt: Date.now() + 162_000,
        mode: 'read-only',
        scope: { kind: 'whitelist', selectors: ['#orders-table'] },
        commandCount: 0,
      },
      expired: null,
      originRevoked: null,
      hostOffline: null,
    });
    expect(mounted.panel.querySelector('[data-ws="pending-view"]')).not.toBeNull();
    expect(mounted.panel.querySelector('[data-ws="pending-countdown"]')?.textContent).toMatch(/^\d:\d{2}$/);

    // B2 Active Read-only
    sidebar.applySnapshot({
      session: {
        publicTabId: 'ext_1',
        browserTabId: 1,
        origin: 'https://portal.example.test',
        url: 'https://portal.example.test/orders',
        title: 'Orders',
        token: 'ws_7f3a11223344556677889c2e',
        state: 'active',
        claimExpiresAt: Date.now() + 162_000,
        mode: 'read-only',
        scope: { kind: 'whitelist', selectors: ['#orders-table'] },
        commandCount: 14,
        lastAction: 'outline #orders-table',
        lastActionAt: Date.now() - 6_000,
      },
      expired: null,
      originRevoked: null,
      hostOffline: null,
    });
    expect(mounted.panel.querySelector('[data-ws="active-ro-view"]')).not.toBeNull();
    expect(mounted.panel.querySelector('[data-ws="last-action"]')?.textContent).toContain('outline #orders-table');
    expect(mounted.panel.querySelector('[data-ws="cmd-stats"]')?.textContent).toContain('14 cmds');

    // B3 Active Interactive
    sidebar.applySnapshot({
      session: {
        publicTabId: 'ext_1',
        browserTabId: 1,
        origin: 'https://portal.example.test',
        url: 'https://portal.example.test/orders',
        title: 'Orders',
        token: 'ws_9b1d11223344556677884e8a',
        state: 'active',
        claimExpiresAt: Date.now() + 162_000,
        mode: 'interactive',
        scope: { kind: 'blacklist', selectors: ['.secret'] },
        commandCount: 29,
        lastAction: 'click "Export CSV"',
        lastActionAt: Date.now() - 2_000,
      },
      expired: null,
      originRevoked: null,
      hostOffline: null,
    });
    expect(mounted.panel.querySelector('[data-ws="active-rw-view"]')).not.toBeNull();
    expect(mounted.panel.querySelector('[data-ws="last-action"]')?.textContent).toContain('click "Export CSV"');

    // B4 Expired unused preserving rules
    sidebar.applySnapshot({
      session: null,
      expired: {
        token: 'ws_7f3a11223344556677889c2e',
        mode: 'read-only',
        scope: { kind: 'whitelist', selectors: ['#orders-table', '.invoice-row'] },
      },
      originRevoked: null,
      hostOffline: null,
    });
    expect(mounted.panel.querySelector('[data-ws="expired-view"]')).not.toBeNull();
    expect(mounted.panel.querySelector('[data-ws="copy-new-token-btn"]')?.textContent).toContain('Copy new token');
    expect(mounted.panel.textContent).toContain('Rules intact');

    // B5a Origin changed
    sidebar.applySnapshot({
      session: null,
      expired: null,
      originRevoked: {
        previousOrigin: 'https://portal.example.test',
        currentOrigin: 'https://checkout.stripe.example',
        token: 'ws_7f3a11223344556677889c2e',
      },
      hostOffline: null,
    });
    expect(mounted.panel.querySelector('[data-ws="origin-revoked-view"]')?.textContent).toContain('checkout.stripe.example');

    // B5b Host offline
    sidebar.applySnapshot({
      session: null,
      expired: null,
      originRevoked: null,
      hostOffline: {
        message: 'Specified native messaging host not found',
        browser: 'firefox',
      },
    });
    expect(mounted.panel.querySelector('[data-ws="host-offline-view"]')?.textContent).toContain('dev.wochap.webscoop');
    expect(mounted.panel.querySelector('[data-ws="host-offline-view"]')?.textContent).toContain(
      'webscoop native-host --print-manifest firefox',
    );

    sidebar.dispose();
    overlay.dispose();
    mounted.unmount();
  });
});
