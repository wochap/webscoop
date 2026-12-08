import { classifyFillElement, currentFillValue } from '@webscoop/core/page';
import { inputHint, isOwn, OWN_TAGS, pickable } from './dom';
import { isMenuTarget, isTypingTarget } from './keyboard';

/** The hover walk: the element under the pointer and how many steps the target is raised above it. */
export interface HoverWalk {
  start: Element;
  depth: number;
}

export interface PickerHooks {
  isActive(): boolean;
  /** The hover target changed: the walked target, with the walk it came from; null clears it. */
  onHover(el: Element | null, walk?: HoverWalk): void;
  onPick(el: Element): void;
  onCancel(): void;
  /** A key aimed at the page while picking, held back from the page; the runtime may run a shortcut (Ctrl+S). */
  onKey?(e: KeyboardEvent): void;
  /** Focus is in a text input inside the panel, which a closed shadow root hides from the event path. */
  isPanelTyping?(): boolean;
  /** The cross-origin iframe covered at a viewport point, when the recorder's own cover took the event. */
  shieldAt?(x: number, y: number): Element | null;
}

const WALK_UP = new Set(['ArrowUp', '[']);
const WALK_DOWN = new Set(['ArrowDown', ']']);

/** The start element and its ancestors below `body`, skipping recorder hosts: the chain the walk moves along. */
export function walkChain(start: Element): Element[] {
  const chain = [start];
  for (let cur = start.parentElement; cur; cur = cur.parentElement) {
    const tag = cur.tagName.toLowerCase();
    if (tag === 'body' || tag === 'html') break;
    if (OWN_TAGS.has(tag)) continue;
    chain.push(cur);
  }
  return chain;
}

/** Events swallowed while picking so host handlers never see them. */
const BLOCKED = [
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

/** Whether an element belongs to a fixed or sticky layer covering more than half the viewport. */
export function inLargeFixedLayer(el: Element): boolean {
  const win = el.ownerDocument.defaultView!;
  const viewport = win.innerWidth * win.innerHeight;
  for (let cur: Element | null = el; cur; cur = cur.parentElement) {
    const position = win.getComputedStyle(cur).position;
    if (position !== 'fixed' && position !== 'sticky') continue;
    const r = cur.getBoundingClientRect();
    const visible = Math.max(0, Math.min(r.right, win.innerWidth) - Math.max(r.left, 0)) * Math.max(0, Math.min(r.bottom, win.innerHeight) - Math.max(r.top, 0));
    if (visible > viewport * 0.5) return true;
  }
  return false;
}

/** The element under the point, looking through recorder hosts and large fixed overlays such as modal backdrops. */
export function elementThrough(doc: Document, x: number, y: number): Element | null {
  for (const el of doc.elementsFromPoint(x, y)) {
    if (isOwn(el)) continue;
    if (el === doc.documentElement || el === doc.body) return el;
    if (inLargeFixedLayer(el)) continue;
    return el;
  }
  return null;
}

/**
 * Capture-phase listeners on `window`, registered once at injection time so
 * they run before any host handler. While picking, pointer events on the
 * page are stopped; the click selects. Alt picks through overlays. Up and
 * Down (or `[` and `]`) walk the hover target to the parent of the element
 * under the pointer and back; key presses aimed at the page are held back.
 */
export class Picker {
  /** The element under the pointer; the walk starts here. */
  private start: Element | null = null;
  private depth = 0;

  constructor(
    private readonly win: Window,
    private readonly hooks: PickerHooks,
  ) {
    const opts = { capture: true, passive: false } as const;
    win.addEventListener('mousemove', this.onMove, opts);
    for (const type of BLOCKED) win.addEventListener(type, this.onBlocked, opts);
    win.addEventListener('keydown', this.onKey, opts);
    win.addEventListener('keyup', this.onKeyAside, opts);
    win.addEventListener('keypress', this.onKeyAside, opts);
  }

  /** Remove every listener, so the page gets its events back. */
  dispose(): void {
    const opts = { capture: true } as const;
    this.win.removeEventListener('mousemove', this.onMove, opts);
    for (const type of BLOCKED) this.win.removeEventListener(type, this.onBlocked, opts);
    this.win.removeEventListener('keydown', this.onKey, opts);
    this.win.removeEventListener('keyup', this.onKeyAside, opts);
    this.win.removeEventListener('keypress', this.onKeyAside, opts);
    this.reset();
  }

  private reset(): void {
    this.start = null;
    this.depth = 0;
  }

  /** The hover target: the start element raised `depth` steps. */
  private walked(): Element | null {
    if (!this.start) return null;
    const chain = walkChain(this.start);
    return chain[Math.min(this.depth, chain.length - 1)]!;
  }

  private emit(): void {
    const target = this.walked();
    this.hooks.onHover(target, target ? { start: this.start!, depth: this.depth } : undefined);
  }

  private walk(delta: 1 | -1): void {
    if (!this.start) return;
    const max = walkChain(this.start).length - 1;
    const next = Math.max(0, Math.min(max, this.depth + delta));
    if (next === this.depth) return;
    this.depth = next;
    this.emit();
  }

  /** A cross-origin iframe whose cover the pointer is on: picking it picks the `<iframe>` element. */
  private shielded(e: Event): Element | null {
    if (!isOwn(e.target as Node) || !('clientX' in e)) return null;
    return this.hooks.shieldAt?.((e as MouseEvent).clientX, (e as MouseEvent).clientY) ?? null;
  }

  private target(e: MouseEvent): Element | null {
    const shield = this.shielded(e);
    if (shield) return shield;
    const doc = this.win.document;
    const raw = e.altKey ? elementThrough(doc, e.clientX, e.clientY) : (e.target as Element | null);
    if (!raw || raw.nodeType !== 1 || isOwn(raw)) return null;
    return pickable(raw);
  }

  private readonly onMove = (e: MouseEvent) => {
    if (!this.hooks.isActive()) return;
    if (isOwn(e.target as Node) && !this.shielded(e)) {
      if (this.start) {
        this.reset();
        this.hooks.onHover(null);
      }
      return;
    }
    // Moving within the same element keeps the walk; another element starts over.
    const el = this.target(e);
    if (el === this.start) return;
    this.start = el;
    this.depth = 0;
    this.emit();
  };

  private readonly onBlocked = (e: Event) => {
    if (!this.hooks.isActive() || (isOwn(e.target as Node) && !this.shielded(e))) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (e.type !== 'click') return;
    const raw = this.target(e as MouseEvent);
    if (!raw) return;
    const walked = this.depth > 0 ? this.walked() : null;
    this.reset();
    this.hooks.onPick(walked && walked.contains(raw) ? walked : raw);
  };

  private readonly onKey = (e: KeyboardEvent) => {
    if (!this.hooks.isActive()) return;
    const origin = e.composedPath?.()[0] ?? e.target;
    if (((isTypingTarget(origin) || isMenuTarget(origin)) && isOwn(origin as Node)) || (isOwn(e.target as Node) && this.hooks.isPanelTyping?.())) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopImmediatePropagation();
      this.reset();
      this.hooks.onCancel();
      return;
    }
    const up = WALK_UP.has(e.key);
    if ((up || WALK_DOWN.has(e.key)) && !e.ctrlKey && !e.metaKey) {
      e.preventDefault();
      e.stopImmediatePropagation();
      this.walk(up ? 1 : -1);
      return;
    }
    if (isOwn(e.target as Node)) return;
    // Other keys aimed at the page: panel shortcuts may run, the page's handlers never see them.
    this.hooks.onKey?.(e);
    e.stopImmediatePropagation();
  };

  /** The other half of a key press aimed at the page stays out of the page too. */
  private readonly onKeyAside = (e: KeyboardEvent) => {
    if (!this.hooks.isActive() || isOwn(e.target as Node)) return;
    e.stopImmediatePropagation();
  };
}

/** An action the user performed on the page while browsing. */
export type ObservedAction =
  | { kind: 'click'; el: Element }
  | { kind: 'type'; el: Element; value: string }
  | { kind: 'select'; el: Element; value: string }
  | { kind: 'press'; el: Element; value: string }
  /**
   * A checkbox, switch, or radio set to `true` or `false`; a combobox option
   * chosen; OTP boxes typed; or files chosen (with a path variable, and
   * `replacesClick` when a click on `el` opened the chooser).
   */
  | { kind: 'fill'; el: Element; value: string; variable?: { name: string; type: 'path' }; replacesClick?: boolean; pickOption?: boolean };

/** How long after a click a file chooser's choice still counts as opened by that click. */
const CHOOSER_WINDOW_MS = 120_000;

export interface ObserverHooks {
  isActive(): boolean;
  /** Called synchronously, before the page's own handlers and default action, so a navigation cannot lose it. */
  onAction(action: ObservedAction): void;
}

/** Elements a recorded click lands on: the click is attributed to the nearest one around the target. */
const ACTIONABLE =
  'button, a, input, select, textarea, label, summary, [role="button"], [role="tab"], [role="link"], [role="menuitem"], [role="checkbox"], [role="radio"], [role="switch"], [role="option"]';

/** Input types that take typed text. */
const TEXT_INPUTS = new Set(['', 'text', 'search', 'email', 'url', 'tel', 'password', 'number']);

/** Whether the element is a place the user types text into. */
export function isTextEntry(el: Element): boolean {
  const tag = el.tagName.toLowerCase();
  if (tag === 'textarea') return true;
  if (tag === 'input') return TEXT_INPUTS.has(((el as HTMLInputElement).getAttribute('type') ?? '').toLowerCase());
  return (el as HTMLElement).isContentEditable === true;
}

/** The nearest actionable element at or above the target, or null when the click landed on nothing a user acts on. */
export function actionableAncestor(target: Element): Element | null {
  return target.closest(ACTIONABLE);
}

const collapse = (text: string) => text.replace(/\s+/g, ' ').trim();

/** The first of the one-character boxes `box` belongs to: in the nearest ancestor holding several. */
function otpFirst(box: Element): Element {
  for (let scope = box.parentElement, depth = 0; scope && depth < 4; scope = scope.parentElement, depth++) {
    const boxes = scope.querySelectorAll('input[maxlength="1"]');
    if (boxes.length > 1) return boxes[0]!;
  }
  return box;
}

function valueOf(el: Element): string {
  return 'value' in el && typeof (el as HTMLInputElement).value === 'string' ? (el as HTMLInputElement).value : (el.textContent ?? '');
}

/**
 * Browse mode's passive listeners: capture-phase, never preventing anything,
 * so the page behaves as without the recorder. Clicks on actionable elements,
 * the final text typed into an input (flushed on blur, Enter, a click
 * elsewhere, or leaving the page), select changes, and Enter presses become
 * actions. Recorder-owned nodes are ignored.
 */
export class BrowseObserver {
  /**
   * Typing not yet reported: the input and its latest value. A combobox waits
   * for its option, OTP boxes for the last box, so neither reports on blur.
   */
  private pending: { el: Element; value: string; wait?: 'combobox' | 'otp' } | null = null;
  /** The last click reported, for a file chooser it opened. */
  private lastClick: { el: Element; at: number } | null = null;
  /** Form an Enter press is submitting in this task; its synthetic click on the submit button is not a step. */
  private submitting: HTMLFormElement | null = null;

  constructor(
    private readonly win: Window,
    private readonly hooks: ObserverHooks,
  ) {
    const opts = { capture: true } as const;
    win.addEventListener('click', this.onClick, opts);
    win.addEventListener('input', this.onInput, opts);
    win.addEventListener('change', this.onChange, opts);
    win.addEventListener('keydown', this.onKey, opts);
    win.addEventListener('focusout', this.onBlur, opts);
    win.addEventListener('pagehide', this.flush, opts);
  }

  dispose(): void {
    const opts = { capture: true } as const;
    this.win.removeEventListener('click', this.onClick, opts);
    this.win.removeEventListener('input', this.onInput, opts);
    this.win.removeEventListener('change', this.onChange, opts);
    this.win.removeEventListener('keydown', this.onKey, opts);
    this.win.removeEventListener('focusout', this.onBlur, opts);
    this.win.removeEventListener('pagehide', this.flush, opts);
    this.pending = null;
    this.lastClick = null;
  }

  /** Report pending typing now, for example when browse mode ends. */
  readonly flush = (): void => {
    const pending = this.pending;
    this.pending = null;
    if (pending && this.hooks.isActive()) this.hooks.onAction({ kind: 'type', el: pending.el, value: pending.value });
  };

  private target(e: Event): Element | null {
    const raw = e.target as Element | null;
    if (!this.hooks.isActive() || !raw || raw.nodeType !== 1 || isOwn(raw)) return null;
    return raw;
  }

  private readonly onClick = (e: MouseEvent) => {
    const raw = this.target(e);
    if (!raw) return;
    const el = actionableAncestor(raw);
    if (!el) return;
    // Choosing a combobox option is one fill of the combobox with the option's label.
    if (el.getAttribute('role') === 'option' && this.pending?.wait === 'combobox') {
      const combobox = this.pending.el;
      this.pending = null;
      this.hooks.onAction({ kind: 'fill', el: combobox, value: collapse(el.textContent ?? ''), pickOption: true });
      return;
    }
    // A label's click reaches its control as a click of its own.
    const control = el.tagName.toLowerCase() === 'label' ? (el as HTMLLabelElement).control : null;
    if (control && ['toggle', 'radio', 'file'].includes(classifyFillElement(control))) return;
    const kind = classifyFillElement(el);
    if (kind === 'toggle' || kind === 'radio') {
      this.flush();
      // A native box is already toggled while its click is dispatched; an ARIA one toggles in the page's handler after this one.
      const checked = el.tagName.toLowerCase() === 'input' ? (el as HTMLInputElement).checked : el.getAttribute('aria-checked') !== 'true';
      this.hooks.onAction({ kind: 'fill', el, value: kind === 'radio' ? 'true' : String(checked) });
      return;
    }
    // Opening a file input is not a step; choosing files is.
    if (kind === 'file') return;
    // Focusing a text box or opening a select is not a step; typing and choosing are.
    if (isTextEntry(el) || el.tagName.toLowerCase() === 'select') return;
    if (e.detail === 0 && this.submitting && (el as HTMLButtonElement).form === this.submitting) return;
    if (this.pending && this.pending.el !== el) this.flush();
    this.lastClick = { el, at: Date.now() };
    this.hooks.onAction({ kind: 'click', el });
  };

  private readonly onInput = (e: Event) => {
    const el = this.target(e);
    if (!el || !isTextEntry(el)) return;
    const kind = classifyFillElement(el);
    if (kind === 'otp') {
      // One fill on the first box with the joined characters.
      const first = otpFirst(el);
      if (this.pending && this.pending.el !== first) this.flush();
      this.pending = { el: first, value: currentFillValue(first, 'otp'), wait: 'otp' };
      return;
    }
    if (this.pending && this.pending.el !== el) this.flush();
    this.pending = { el, value: valueOf(el), ...(kind === 'combobox' ? { wait: 'combobox' as const } : {}) };
  };

  private readonly onChange = (e: Event) => {
    const el = this.target(e);
    if (!el) return;
    if (classifyFillElement(el) === 'file') return this.filesChosen(el as HTMLInputElement);
    if (el.tagName.toLowerCase() !== 'select') return;
    this.flush();
    this.hooks.onAction({ kind: 'select', el, value: (el as HTMLSelectElement).value });
  };

  /**
   * Files chosen: one fill with a path variable named from the input. A hidden
   * input was opened by the click before it, which the fill targets and
   * replaces, since replaying that click would open a dialog nobody answers.
   */
  private filesChosen(input: HTMLInputElement): void {
    this.flush();
    const variable = { name: inputHint(input) || 'file', type: 'path' as const };
    const click = this.lastClick;
    const hidden = input.hidden || input.getClientRects().length === 0;
    if (hidden && click && click.el !== input && Date.now() - click.at < CHOOSER_WINDOW_MS) {
      this.lastClick = null;
      this.hooks.onAction({ kind: 'fill', el: click.el, value: '', variable, replacesClick: true });
      return;
    }
    this.hooks.onAction({ kind: 'fill', el: input, value: '', variable });
  }

  private readonly onKey = (e: KeyboardEvent) => {
    const el = this.target(e);
    if (!el || e.key !== 'Enter' || !isTextEntry(el) || el.tagName.toLowerCase() === 'textarea') return;
    if (this.pending?.el === el) this.flush();
    this.hooks.onAction({ kind: 'press', el, value: 'Enter' });
    const form = (el as HTMLInputElement).form ?? null;
    if (form) {
      this.submitting = form;
      this.win.setTimeout(() => (this.submitting = null), 0);
    }
  };

  private readonly onBlur = (e: FocusEvent) => {
    const el = this.target(e);
    if (el && this.pending?.el === el && !this.pending.wait) this.flush();
  };
}
