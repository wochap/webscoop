import { elementThrough, isExtOwn, pickable, walkChain } from './dom-helpers';

export interface ExtPickerHover {
  target: Element;
  start: Element;
  depth: number;
  chain: Element[];
}

export interface ExtPickerHooks {
  isActive(): boolean;
  onHover(hover: ExtPickerHover | null): void;
  onPick(el: Element): void;
  onExit(): void;
}

const WALK_UP = new Set(['ArrowUp', '[']);
const WALK_DOWN = new Set(['ArrowDown', ']']);

const BLOCKED_EVENTS = [
  'pointerdown',
  'pointerup',
  'mousedown',
  'mouseup',
  'click',
  'dblclick',
  'auxclick',
  'contextmenu',
  'touchstart',
  'touchend',
  'submit',
] as const;

/**
 * Multi-element visual DOM picker for Whitelist / Blacklist rules.
 * Runs capture-phase listeners on `window` so host click/submit handlers are
 * suppressed while picking. Clicking appends a rule and stays in pick mode;
 * `ArrowUp`/`[` and `ArrowDown`/`]` walk ancestors; `Alt` pierces overlays;
 * `Esc` exits picking mode.
 */
export class ExtensionPicker {
  private start: Element | null = null;
  private depth = 0;

  constructor(
    private readonly win: Window,
    private readonly hooks: ExtPickerHooks,
  ) {
    const opts = { capture: true, passive: false } as const;
    win.addEventListener('mousemove', this.onMove, opts);
    for (const type of BLOCKED_EVENTS) {
      win.addEventListener(type, this.onBlocked, opts);
    }
    win.addEventListener('keydown', this.onKey, opts);
    win.addEventListener('keyup', this.onKeyAside, opts);
    win.addEventListener('keypress', this.onKeyAside, opts);
  }

  dispose(): void {
    const opts = { capture: true } as const;
    this.win.removeEventListener('mousemove', this.onMove, opts);
    for (const type of BLOCKED_EVENTS) {
      this.win.removeEventListener(type, this.onBlocked, opts);
    }
    this.win.removeEventListener('keydown', this.onKey, opts);
    this.win.removeEventListener('keyup', this.onKeyAside, opts);
    this.win.removeEventListener('keypress', this.onKeyAside, opts);
    this.reset();
  }

  reset(): void {
    this.start = null;
    this.depth = 0;
  }

  private walked(): { target: Element; chain: Element[] } | null {
    if (!this.start) return null;
    const chain = walkChain(this.start);
    const target = chain[Math.min(this.depth, chain.length - 1)]!;
    return { target, chain };
  }

  private emitHover(): void {
    const w = this.walked();
    if (!w || !this.start) {
      this.hooks.onHover(null);
      return;
    }
    this.hooks.onHover({
      target: w.target,
      start: this.start,
      depth: this.depth,
      chain: w.chain,
    });
  }

  private walk(delta: 1 | -1): void {
    if (!this.start) return;
    const max = walkChain(this.start).length - 1;
    const next = Math.max(0, Math.min(max, this.depth + delta));
    if (next === this.depth) return;
    this.depth = next;
    this.emitHover();
  }

  private targetFromMouse(e: MouseEvent): Element | null {
    const doc = this.win.document;
    const raw = e.altKey ? elementThrough(doc, e.clientX, e.clientY) : (e.target as Element | null);
    if (!raw || raw.nodeType !== 1 || isExtOwn(raw)) return null;
    if (raw === doc.documentElement || raw === doc.body) return null;
    return pickable(raw);
  }

  private readonly onMove = (e: MouseEvent): void => {
    if (!this.hooks.isActive()) return;
    if (isExtOwn(e.target as Node)) {
      if (this.start) {
        this.reset();
        this.hooks.onHover(null);
      }
      return;
    }
    const el = this.targetFromMouse(e);
    if (el === this.start) return;
    this.start = el;
    this.depth = 0;
    this.emitHover();
  };

  private readonly onBlocked = (e: Event): void => {
    if (!this.hooks.isActive() || isExtOwn(e.target as Node)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (e.type !== 'click') return;
    const raw = this.targetFromMouse(e as MouseEvent);
    if (!raw) return;
    const w = this.depth > 0 ? this.walked() : null;
    const picked = w && w.target.contains(raw) ? w.target : raw;
    this.hooks.onPick(picked);
  };

  private readonly onKey = (e: KeyboardEvent): void => {
    if (!this.hooks.isActive()) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopImmediatePropagation();
      this.reset();
      this.hooks.onHover(null);
      this.hooks.onExit();
      return;
    }
    const up = WALK_UP.has(e.key);
    if ((up || WALK_DOWN.has(e.key)) && !e.ctrlKey && !e.metaKey) {
      e.preventDefault();
      e.stopImmediatePropagation();
      this.walk(up ? 1 : -1);
      return;
    }
    if (isExtOwn(e.target as Node)) return;
    e.stopImmediatePropagation();
  };

  private readonly onKeyAside = (e: KeyboardEvent): void => {
    if (!this.hooks.isActive() || isExtOwn(e.target as Node)) return;
    e.stopImmediatePropagation();
  };
}
