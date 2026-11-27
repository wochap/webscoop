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
  box-shadow: 0 0 0 6px rgba(145, 132, 217, 0.26);
  background: rgba(145, 132, 217, 0.14);
  border-radius: 4px;
  pointer-events: none;
  box-sizing: border-box;
  animation: ws-fade-out 0.65s forwards;
}
.ws-visuals-label {
  position: absolute;
  right: 0;
  top: calc(100% + 8px);
  display: inline-flex;
  align-items: center;
  gap: 5px;
  background: #161826;
  color: #e9e9ed;
  font-family: "JetBrains Mono", ui-monospace, monospace;
  font-size: 10.5px;
  font-weight: 500;
  line-height: 14px;
  padding: 3px 8px;
  border-radius: 5px;
  box-shadow: 0 0 0 1px #9fdcbc, 0 6px 16px rgba(0, 0, 0, 0.35);
  white-space: nowrap;
}
.ws-visuals-label-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #9fdcbc;
  flex: none;
}
.ws-visuals-ripple {
  position: absolute;
  width: 28px;
  height: 28px;
  border: 2px solid #9fdcbc;
  background: rgba(159, 220, 188, 0.25);
  border-radius: 50%;
  pointer-events: none;
  transform: translate(-50%, -50%) scale(0.35);
  animation: ws-ripple-anim 0.5s ease-out forwards;
}
.ws-visuals-dot {
  position: absolute;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: #9fdcbc;
  box-shadow: 0 0 8px #9fdcbc;
  pointer-events: none;
  transform: translate(-50%, -50%);
  animation: ws-fade-out 0.5s forwards;
}
@keyframes ws-ripple-anim {
  0% { transform: translate(-50%, -50%) scale(0.35); opacity: 0.95; }
  100% { transform: translate(-50%, -50%) scale(2.1); opacity: 0; }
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

/** Closed-shadow-root `<webscoop-visuals>` overlay for extension interactive actions (`C4b`). */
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
      el.dataset.ws = 'agent-action-flash';
      el.style.left = `${rect.x}px`;
      el.style.top = `${rect.y}px`;
      el.style.width = `${rect.w}px`;
      el.style.height = `${rect.h}px`;
      if (label) {
        const tag = doc.createElement('span');
        tag.className = 'ws-visuals-label';
        tag.dataset.ws = 'agent-action-tag';
        const dot = doc.createElement('span');
        dot.className = 'ws-visuals-label-dot';
        tag.append(dot, doc.createTextNode(label));
        el.appendChild(tag);
      }
      root.appendChild(el);
      setTimeout(() => el.remove(), 650);
    },
    ripple(x: number, y: number): void {
      const root = ensureMounted();
      if (!root) return;
      const ring = doc.createElement('div');
      ring.className = 'ws-visuals-ripple';
      ring.dataset.ws = 'agent-action-ripple';
      ring.style.left = `${x}px`;
      ring.style.top = `${y}px`;
      const dot = doc.createElement('div');
      dot.className = 'ws-visuals-dot';
      dot.style.left = `${x}px`;
      dot.style.top = `${y}px`;
      root.append(ring, dot);
      setTimeout(() => {
        ring.remove();
        dot.remove();
      }, 500);
    },
  };
}
