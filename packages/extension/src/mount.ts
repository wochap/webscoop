import { ISOLATED_EVENTS } from './dom-helpers';
import { OVERLAY_CSS, PANEL_CSS, TOAST_CSS } from './styles';

export const PANEL_WIDTH = 400;

export interface MountedExtensionUi {
  panelHost: HTMLElement;
  overlayHost: HTMLElement;
  toastHost: HTMLElement;
  panel: HTMLElement;
  overlay: HTMLElement;
  toast: HTMLElement;
  shadows: readonly [ShadowRoot, ShadowRoot, ShadowRoot];
  setSidebarOpen(open: boolean): void;
  isSidebarOpen(): boolean;
  unmount(): void;
}

const stop = (e: Event) => e.stopPropagation();

function isolateShadow(shadow: ShadowRoot): void {
  for (const type of ISOLATED_EVENTS) {
    shadow.addEventListener(type, stop, type === 'wheel' ? { passive: true } : undefined);
  }
}

function applyShadowStyles(shadow: ShadowRoot, cssText: string): void {
  const doc = shadow.ownerDocument;
  const View = doc.defaultView as (Window & typeof globalThis) | null;
  if (View && 'adoptedStyleSheets' in shadow && typeof View.CSSStyleSheet?.prototype.replaceSync === 'function') {
    try {
      const sheet = new View.CSSStyleSheet();
      sheet.replaceSync(cssText);
      shadow.adoptedStyleSheets = [sheet];
      return;
    } catch {
      // Fall back to <style> element when constructed stylesheets are unsupported (e.g. JSDOM).
    }
  }
  const style = doc.createElement('style');
  style.textContent = cssText;
  shadow.appendChild(style);
}

/** Inline declarations host stylesheets cannot override on extension custom-element hosts. */
function pinHost(host: HTMLElement): void {
  const props: ReadonlyArray<readonly [string, string]> = [
    ['display', 'block'],
    ['position', 'static'],
    ['visibility', 'visible'],
    ['opacity', '1'],
    ['transform', 'none'],
    ['filter', 'none'],
    ['clip-path', 'none'],
    ['contain', 'none'],
  ];
  for (const [prop, value] of props) {
    host.style.setProperty(prop, value, 'important');
  }
}

function createHost(
  doc: Document,
  tag: string,
  cssText: string,
  innerId: string,
): { host: HTMLElement; shadow: ShadowRoot; el: HTMLElement } {
  const host = doc.createElement(tag);
  pinHost(host);
  const shadow = host.attachShadow({ mode: 'closed' });
  applyShadowStyles(shadow, cssText);
  const el = doc.createElement('div');
  el.id = innerId;
  shadow.appendChild(el);
  isolateShadow(shadow);
  return { host, shadow, el };
}

/**
 * Mount the three isolated closed-Shadow-DOM extension roots on `document.documentElement`:
 * `<webscoop-ext-overlay>`, `<webscoop-ext-panel>`, and `<webscoop-ext-toast>`.
 */
export function mountExtensionUi(doc: Document = document): MountedExtensionUi {
  const root = doc.documentElement;
  const overlay = createHost(doc, 'webscoop-ext-overlay', OVERLAY_CSS, 'ws-ext-overlay');
  const panel = createHost(doc, 'webscoop-ext-panel', PANEL_CSS, 'ws-ext-panel');
  const toast = createHost(doc, 'webscoop-ext-toast', TOAST_CSS, 'ws-ext-toast');

  panel.el.hidden = true;

  const hosts = [overlay.host, panel.host, toast.host] as const;
  root.append(...hosts);

  let sidebarOpen = false;
  let savedMarginRight: { value: string; priority: string } | null = null;
  let unmounted = false;

  const applyMargin = () => {
    if (unmounted) return;
    if (sidebarOpen) {
      if (savedMarginRight === null) {
        savedMarginRight = {
          value: root.style.getPropertyValue('margin-right'),
          priority: root.style.getPropertyPriority('margin-right'),
        };
      }
      if (root.style.getPropertyValue('margin-right') !== `${PANEL_WIDTH}px`) {
        root.style.setProperty('margin-right', `${PANEL_WIDTH}px`, 'important');
      }
    } else if (savedMarginRight !== null) {
      const prev = savedMarginRight;
      savedMarginRight = null;
      if (prev.value) {
        root.style.setProperty('margin-right', prev.value, prev.priority);
      } else {
        root.style.removeProperty('margin-right');
        if (root.getAttribute('style') === '') root.removeAttribute('style');
      }
    }
  };

  const View = doc.defaultView;
  const observer =
    View && typeof View.MutationObserver === 'function'
      ? new View.MutationObserver(() => {
          if (unmounted) return;
          for (const h of hosts) {
            if (h.parentNode !== root) root.appendChild(h);
          }
          if (sidebarOpen) applyMargin();
        })
      : null;

  observer?.observe(root, { childList: true, attributes: true, attributeFilter: ['style'] });

  return {
    panelHost: panel.host,
    overlayHost: overlay.host,
    toastHost: toast.host,
    panel: panel.el,
    overlay: overlay.el,
    toast: toast.el,
    shadows: [panel.shadow, overlay.shadow, toast.shadow],
    setSidebarOpen(open: boolean) {
      sidebarOpen = open;
      panel.el.hidden = !open;
      applyMargin();
    },
    isSidebarOpen() {
      return sidebarOpen;
    },
    unmount() {
      if (unmounted) return;
      unmounted = true;
      observer?.disconnect();
      sidebarOpen = false;
      if (savedMarginRight !== null) {
        const prev = savedMarginRight;
        savedMarginRight = null;
        if (prev.value) {
          root.style.setProperty('margin-right', prev.value, prev.priority);
        } else {
          root.style.removeProperty('margin-right');
          if (root.getAttribute('style') === '') root.removeAttribute('style');
        }
      }
      for (const h of hosts) h.remove();
    },
  };
}
