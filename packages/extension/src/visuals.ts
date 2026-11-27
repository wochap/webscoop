import type { Geometry } from '@webscoop/core/page';

const STYLE_TEXT = `
:host {
  all: initial;
}
.ws-visuals-container {
  position: fixed;
  inset: 0;
  pointer-events: none;
  z-index: 2147483647;
  contain: strict;
  overflow: hidden;
}
.ws-visuals-flash {
  position: absolute;
  border: 2px solid #9184d9;
  background: rgba(145, 132, 217, 0.16);
  border-radius: 4px;
  pointer-events: none;
  box-sizing: border-box;
  animation: ws-fade-out 0.25s forwards;
}
.ws-visuals-label {
  position: absolute;
  top: -20px;
  left: 0;
  background: #9184d9;
  color: #ffffff;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, monospace;
  font-size: 11px;
  font-weight: 600;
  padding: 1px 4px;
  border-radius: 2px;
  white-space: nowrap;
}
.ws-visuals-ripple {
  position: absolute;
  width: 32px;
  height: 32px;
  border: 2px solid #9184d9;
  border-radius: 50%;
  pointer-events: none;
  transform: translate(-50%, -50%) scale(0.2);
  animation: ws-ripple-anim 0.4s ease-out forwards;
}
@keyframes ws-ripple-anim {
  0% { transform: translate(-50%, -50%) scale(0.2); opacity: 0.9; }
  100% { transform: translate(-50%, -50%) scale(2.2); opacity: 0; }
}
@keyframes ws-fade-out {
  0% { opacity: 1; }
  80% { opacity: 1; }
  100% { opacity: 0; }
}
`;

export interface VisualOverlay {
  flashRect(rect: Geometry, label?: string): void;
  ripple(x: number, y: number): void;
}

/** Closed-shadow-root `<webscoop-visuals>` overlay for extension interactive actions. */
export function createVisualOverlay(doc: Document): VisualOverlay {
  let host: HTMLElement | null = null;
  let container: HTMLDivElement | null = null;

  const ensureMounted = (): HTMLDivElement | null => {
    if (!doc.documentElement) return null;
    if (!host || !container) {
      host = doc.createElement('webscoop-visuals');
      const shadow = host.attachShadow({ mode: 'closed' });
      const style = doc.createElement('style');
      style.textContent = STYLE_TEXT;
      shadow.appendChild(style);
      container = doc.createElement('div');
      container.className = 'ws-visuals-container';
      shadow.appendChild(container);
    }
    if (!doc.documentElement.contains(host)) {
      doc.documentElement.appendChild(host);
    }
    return container;
  };

  return {
    flashRect(rect: Geometry, label?: string): void {
      const root = ensureMounted();
      if (!root) return;
      const el = doc.createElement('div');
      el.className = 'ws-visuals-flash';
      el.style.left = `${rect.x}px`;
      el.style.top = `${rect.y}px`;
      el.style.width = `${rect.w}px`;
      el.style.height = `${rect.h}px`;
      if (label) {
        const tag = doc.createElement('span');
        tag.className = 'ws-visuals-label';
        tag.textContent = label;
        el.appendChild(tag);
      }
      root.appendChild(el);
      setTimeout(() => el.remove(), 250);
    },
    ripple(x: number, y: number): void {
      const root = ensureMounted();
      if (!root) return;
      const el = doc.createElement('div');
      el.className = 'ws-visuals-ripple';
      el.style.left = `${x}px`;
      el.style.top = `${y}px`;
      root.appendChild(el);
      setTimeout(() => el.remove(), 400);
    },
  };
}
