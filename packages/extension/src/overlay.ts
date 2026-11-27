import { queryPageElements, shortElementLabel } from './dom-helpers';

const MAX_OVERLAY_BOXES = 100;
const SVG_NS = 'http://www.w3.org/2000/svg';

export interface OverlayRuleItem {
  id: string;
  selector: string;
  valid: boolean;
}

export interface OverlayState {
  visible: boolean;
  scopeKind: 'all' | 'whitelist' | 'blacklist';
  rules: readonly OverlayRuleItem[];
  hoveredRuleId: string | null;
  picking: boolean;
  pickHover: {
    el: Element;
    selector: string;
    matchCount: number;
  } | null;
}

interface BoxEntry {
  rect: DOMRect;
  kind: 'whitelist' | 'whitelist-hover' | 'blacklist' | 'blacklist-hover';
  label: string;
  ruleIndex: number;
  hovered: boolean;
}

/**
 * Renders on-page scope previews (`C1` picking hover + HUD, `C2` Whitelist SVG even-odd
 * outside dimming + mint/blurple cutouts, `C3` Blacklist dashed coral + diagonal hatch)
 * inside `<webscoop-ext-overlay>` without ever mutating host DOM styles.
 */
export class ExtensionOverlay {
  private state: OverlayState = {
    visible: false,
    scopeKind: 'all',
    rules: [],
    hoveredRuleId: null,
    picking: false,
    pickHover: null,
  };
  private rafId: number | null = null;
  private disposed = false;

  constructor(
    private readonly doc: Document,
    private readonly root: HTMLElement,
  ) {
    const win = doc.defaultView;
    if (win) {
      win.addEventListener('scroll', this.scheduleRender, { capture: true, passive: true });
      win.addEventListener('resize', this.scheduleRender, { passive: true });
    }
  }

  update(next: OverlayState): void {
    this.state = next;
    this.render();
  }

  clear(): void {
    this.state = {
      visible: false,
      scopeKind: 'all',
      rules: [],
      hoveredRuleId: null,
      picking: false,
      pickHover: null,
    };
    this.root.replaceChildren();
  }

  dispose(): void {
    this.disposed = true;
    const win = this.doc.defaultView;
    if (win) {
      win.removeEventListener('scroll', this.scheduleRender, { capture: true });
      win.removeEventListener('resize', this.scheduleRender);
      if (this.rafId !== null) win.cancelAnimationFrame(this.rafId);
    }
    this.rafId = null;
    this.root.replaceChildren();
  }

  private readonly scheduleRender = (): void => {
    if (this.disposed || !this.state.visible) return;
    const win = this.doc.defaultView;
    if (!win || typeof win.requestAnimationFrame !== 'function') {
      this.render();
      return;
    }
    if (this.rafId !== null) return;
    this.rafId = win.requestAnimationFrame(() => {
      this.rafId = null;
      this.render();
    });
  };

  render(): void {
    if (this.disposed) return;
    const s = this.state;
    this.root.replaceChildren();
    if (!s.visible) return;

    const win = this.doc.defaultView;
    const vw = win?.innerWidth ?? 1280;
    const vh = win?.innerHeight ?? 800;

    const boxes: BoxEntry[] = [];
    if (s.scopeKind === 'whitelist' || s.scopeKind === 'blacklist') {
      const seen = new Set<Element>();
      for (let i = 0; i < s.rules.length; i++) {
        const rule = s.rules[i]!;
        if (!rule.valid || !rule.selector.trim()) continue;
        const hovered = s.hoveredRuleId === rule.id;
        const matched = queryPageElements(this.doc, rule.selector);
        for (const el of matched) {
          if (boxes.length >= MAX_OVERLAY_BOXES) break;
          if (seen.has(el) && !hovered) continue;
          seen.add(el);
          const rect = el.getBoundingClientRect();
          if (rect.width <= 0 || rect.height <= 0) continue;
          if (rect.bottom < 0 || rect.top > vh || rect.right < 0 || rect.left > vw) continue;
          boxes.push({
            rect,
            kind:
              s.scopeKind === 'whitelist'
                ? hovered
                  ? 'whitelist-hover'
                  : 'whitelist'
                : hovered
                  ? 'blacklist-hover'
                  : 'blacklist',
            label:
              s.scopeKind === 'whitelist'
                ? `${s.picking ? '✓' : 'allow'} #${i + 1} · ${rule.selector}`
                : `redacted · ${rule.selector}`,
            ruleIndex: i,
            hovered,
          });
        }
      }
    }

    // C2: Whitelist outside dimming using an SVG <mask> with even-odd cutouts (zero host DOM mutation!).
    if (s.scopeKind === 'whitelist' && !s.picking && boxes.length > 0) {
      const svg = this.doc.createElementNS(SVG_NS, 'svg');
      svg.setAttribute('class', 'ws-ov-svg');
      svg.setAttribute('viewBox', `0 0 ${vw} ${vh}`);
      svg.setAttribute('data-ws', 'whitelist-veil');

      const defs = this.doc.createElementNS(SVG_NS, 'defs');
      const mask = this.doc.createElementNS(SVG_NS, 'mask');
      mask.setAttribute('id', 'ws-whitelist-cutout-mask');

      const whiteBg = this.doc.createElementNS(SVG_NS, 'rect');
      whiteBg.setAttribute('x', '0');
      whiteBg.setAttribute('y', '0');
      whiteBg.setAttribute('width', String(vw));
      whiteBg.setAttribute('height', String(vh));
      whiteBg.setAttribute('fill', 'white');
      mask.appendChild(whiteBg);

      for (const b of boxes) {
        const hole = this.doc.createElementNS(SVG_NS, 'rect');
        hole.setAttribute('x', String(Math.round(b.rect.left)));
        hole.setAttribute('y', String(Math.round(b.rect.top)));
        hole.setAttribute('width', String(Math.round(b.rect.width)));
        hole.setAttribute('height', String(Math.round(b.rect.height)));
        hole.setAttribute('rx', '4');
        hole.setAttribute('fill', 'black');
        mask.appendChild(hole);
      }

      defs.appendChild(mask);
      svg.appendChild(defs);

      const veil = this.doc.createElementNS(SVG_NS, 'rect');
      veil.setAttribute('x', '0');
      veil.setAttribute('y', '0');
      veil.setAttribute('width', String(vw));
      veil.setAttribute('height', String(vh));
      veil.setAttribute('fill', 'rgba(22, 24, 38, 0.48)');
      veil.setAttribute('mask', 'url(#ws-whitelist-cutout-mask)');
      svg.appendChild(veil);

      this.root.appendChild(svg);
    }

    // Draw rule boxes (Whitelist mint/blurple or Blacklist dashed coral + hatch).
    const taggedRuleIndices = new Set<number>();
    for (const b of boxes) {
      const box = this.doc.createElement('div');
      box.className = 'ws-ov-box';
      box.dataset.kind = b.kind;
      box.dataset.ws = s.scopeKind === 'whitelist' ? 'whitelist-box' : 'blacklist-box';
      box.style.left = `${Math.round(b.rect.left)}px`;
      box.style.top = `${Math.round(b.rect.top)}px`;
      box.style.width = `${Math.round(b.rect.width)}px`;
      box.style.height = `${Math.round(b.rect.height)}px`;

      if (!taggedRuleIndices.has(b.ruleIndex)) {
        taggedRuleIndices.add(b.ruleIndex);
        const tag = this.doc.createElement('span');
        tag.className = 'ws-ov-tag';
        tag.dataset.tone =
          s.scopeKind === 'whitelist'
            ? b.hovered
              ? 'whitelist-hover'
              : 'whitelist'
            : 'blacklist';
        tag.textContent = b.label;
        box.appendChild(tag);
      }
      this.root.appendChild(box);
    }

    if (s.scopeKind === 'whitelist' && !s.picking && boxes.length > 0) {
      const caption = this.doc.createElement('div');
      caption.className = 'ws-ov-caption';
      caption.textContent = 'Dimmed regions are invisible to the agent';
      this.root.appendChild(caption);
    }

    // C1: Picker hover box + floating tag + bottom ancestor-walk HUD.
    if (s.picking) {
      if (s.pickHover) {
        const rect = s.pickHover.el.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0) {
          const box = this.doc.createElement('div');
          box.className = 'ws-ov-box';
          box.dataset.kind = 'pick-hover';
          box.dataset.ws = 'pick-hover-box';
          box.style.left = `${Math.round(rect.left)}px`;
          box.style.top = `${Math.round(rect.top)}px`;
          box.style.width = `${Math.round(rect.width)}px`;
          box.style.height = `${Math.round(rect.height)}px`;

          const tag = this.doc.createElement('div');
          tag.className = 'ws-ov-pick-tag';
          tag.dataset.ws = 'pick-hover-tag';

          const labelSpan = this.doc.createElement('span');
          labelSpan.style.color = '#d2cefd';
          labelSpan.textContent = shortElementLabel(s.pickHover.el);

          const matchSpan = this.doc.createElement('span');
          matchSpan.style.color = '#9fdcbc';
          matchSpan.textContent = `${s.pickHover.matchCount} ${s.pickHover.matchCount === 1 ? 'match' : 'matches'}`;

          const dimSpan = this.doc.createElement('span');
          dimSpan.style.color = '#9397ab';
          dimSpan.textContent = `${Math.round(rect.width)}×${Math.round(rect.height)}`;

          tag.append(labelSpan, matchSpan, dimSpan);
          box.appendChild(tag);
          this.root.appendChild(box);
        }
      }

      const hud = this.doc.createElement('div');
      hud.className = 'ws-ov-hud';
      hud.dataset.ws = 'pick-hud';

      const status = this.doc.createElement('span');
      status.style.display = 'inline-flex';
      status.style.alignItems = 'center';
      status.style.gap = '5px';
      status.style.color = '#e7e5fe';
      const dot = this.doc.createElement('span');
      dot.style.width = '6px';
      dot.style.height = '6px';
      dot.style.borderRadius = '50%';
      dot.style.background = '#9184d9';
      const scopeLabel = s.scopeKind === 'blacklist' ? 'Blacklist' : 'Whitelist';
      status.append(dot, this.doc.createTextNode(`Picking ${scopeLabel} (${s.rules.length})`));

      const hint1 = this.doc.createElement('span');
      hint1.style.color = '#9397ab';
      hint1.textContent = '↑ ↓ / [ ] walk';

      const hint2 = this.doc.createElement('span');
      hint2.style.color = '#9397ab';
      hint2.textContent = 'Alt+click pierce';

      const hint3 = this.doc.createElement('span');
      hint3.style.color = '#9397ab';
      hint3.textContent = 'Esc done';

      hud.append(status, hint1, hint2, hint3);
      this.root.appendChild(hud);
    }
  }
}
