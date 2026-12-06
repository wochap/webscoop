import type { LoadingSuggestion, ProtocolCandidate } from '@webscoop/core/page';
import { describeSelection, isOwn } from './dom';

type ProtocolFingerprint = LoadingSuggestion['fingerprint'];

const LOADING_TOKEN = /(^|[^a-z0-9])(spinner|loading|loader|skeleton|shimmer|busy|progress|throbber)([^a-z0-9]|$)/i;
const OBSERVED_ATTRS = ['class', 'style', 'hidden', 'aria-busy', 'aria-hidden', 'data-loading', 'data-state'];
const MAX_TRACKED = 5;

export interface LoadingDetection {
  selectors: ProtocolCandidate[];
  fingerprint: ProtocolFingerprint;
  durationMs: number;
}

export interface LoadingDetectorOptions {
  doc?: Document;
  win?: Window;
  minDurationMs?: number;
  maxDurationMs?: number;
  now?: () => number;
  onDetected: (detection: LoadingDetection) => void;
}

interface TrackedLoading {
  key: string;
  elements: Set<Element>;
  selectors: ProtocolCandidate[];
  fingerprint: ProtocolFingerprint;
  appearedAt: number;
}

/** Whether an element carries ARIA or token signals of a loading indicator. */
export function isLoadingElement(el: Element): boolean {
  if (isOwn(el)) return false;
  const role = el.getAttribute('role')?.toLowerCase();
  if (role === 'progressbar' || role === 'status') return true;
  if (el.getAttribute('aria-busy') === 'true') return true;
  if (el.getAttribute('data-loading') === 'true') return true;
  if (el.getAttribute('data-state')?.toLowerCase() === 'loading') return true;
  const cls = typeof el.className === 'string' ? el.className : (el.getAttribute('class') ?? '');
  if (cls && LOADING_TOKEN.test(cls)) return true;
  const id = el.id;
  if (id && LOADING_TOKEN.test(id)) return true;
  const testid = el.getAttribute('data-testid');
  if (testid && LOADING_TOKEN.test(testid)) return true;
  return false;
}

/** Whether an element is connected and not hidden by `hidden`, `aria-hidden`, or CSS. */
function isVisible(el: Element, win: Window): boolean {
  if (!el.isConnected) return false;
  let cur: Element | null = el;
  while (cur) {
    if (cur.hasAttribute('hidden')) return false;
    if (cur.getAttribute('aria-hidden') === 'true') return false;
    const style = win.getComputedStyle(cur);
    if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return false;
    cur = cur.parentElement;
  }
  return true;
}

/** Deduplication key: prefer a shared class/non-positional CSS selector so simultaneous skeletons group together. */
function groupKeyFor(selectors: readonly ProtocolCandidate[]): { key: string; sharedIndex: number } {
  const sharedIndex = selectors.findIndex((c) => c.strategy === 'class' || (c.strategy === 'css' && !/:nth-/.test(c.value)));
  const pick = selectors[sharedIndex >= 0 ? sharedIndex : 0]!;
  return { key: `${pick.strategy}=${pick.value}`, sharedIndex };
}

/**
 * Watches the host page for transient loading indicators (spinners, skeletons,
 * overlays, `role="progressbar"`, `aria-busy="true"`), snapshots their
 * selectors immediately on appearance before they vanish, and reports them
 * once they disappear within `[minDurationMs, maxDurationMs]`.
 */
export class LoadingDetector {
  private readonly doc: Document;
  private readonly win: Window;
  private readonly minDurationMs: number;
  private readonly maxDurationMs: number;
  private readonly now: () => number;
  private readonly tracked = new Map<string, TrackedLoading>();
  private readonly elementToKey = new WeakMap<Element, string>();
  private observer: MutationObserver | null = null;

  constructor(private readonly opts: LoadingDetectorOptions) {
    this.doc = opts.doc ?? document;
    this.win = opts.win ?? window;
    this.minDurationMs = opts.minDurationMs ?? 50;
    this.maxDurationMs = opts.maxDurationMs ?? 30_000;
    this.now = opts.now ?? (() => Date.now());
  }

  start(): void {
    if (this.observer || !this.doc.documentElement) return;
    // Track any loading indicators already visible on initial attach.
    this.scanSubtree(this.doc.body ?? this.doc.documentElement);
    this.observer = new MutationObserver((records) => this.onMutations(records));
    this.observer.observe(this.doc.documentElement, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: OBSERVED_ATTRS,
    });
  }

  stop(): void {
    this.observer?.disconnect();
    this.observer = null;
    this.tracked.clear();
  }

  private onMutations(records: MutationRecord[]): void {
    for (const record of records) {
      if (record.type === 'childList') {
        for (const node of record.addedNodes) {
          if (node.nodeType === 1) this.scanSubtree(node as Element);
        }
      } else if (record.type === 'attributes' && record.target.nodeType === 1) {
        this.consider(record.target as Element);
      }
    }
    this.checkDisappeared();
  }

  private scanSubtree(root: Element): void {
    if (isOwn(root)) return;
    this.consider(root);
    const descendants = root.querySelectorAll('*');
    for (const el of descendants) {
      if (this.tracked.size >= MAX_TRACKED && !this.elementToKey.has(el)) break;
      this.consider(el);
    }
  }

  private consider(el: Element): void {
    if (this.elementToKey.has(el)) return;
    if (!isLoadingElement(el) || !isVisible(el, this.win)) return;
    let selectors: ProtocolCandidate[];
    let fingerprint: ProtocolFingerprint;
    try {
      const { selection } = describeSelection(el, [], this.doc);
      selectors = selection.candidates;
      fingerprint = selection.fingerprint;
    } catch {
      return;
    }
    if (selectors.length === 0) return;
    const { key, sharedIndex } = groupKeyFor(selectors);
    const existing = this.tracked.get(key);
    if (existing) {
      existing.elements.add(el);
      // Multiple simultaneous instances (e.g. skeleton rows): promote the shared non-positional selector first.
      if (sharedIndex > 0) {
        const shared = selectors[sharedIndex]!;
        if (`${existing.selectors[0]?.strategy}=${existing.selectors[0]?.value}` !== key) {
          existing.selectors = [shared, ...existing.selectors.filter((c) => `${c.strategy}=${c.value}` !== key)];
        }
      }
      this.elementToKey.set(el, key);
      return;
    }
    if (this.tracked.size >= MAX_TRACKED) return;
    this.tracked.set(key, {
      key,
      elements: new Set([el]),
      selectors,
      fingerprint,
      appearedAt: this.now(),
    });
    this.elementToKey.set(el, key);
  }

  private checkDisappeared(): void {
    const t = this.now();
    for (const [key, entry] of this.tracked) {
      for (const el of entry.elements) {
        if (!el.isConnected || !isLoadingElement(el) || !isVisible(el, this.win)) {
          entry.elements.delete(el);
        }
      }
      if (entry.elements.size === 0) {
        this.tracked.delete(key);
        const durationMs = t - entry.appearedAt;
        if (durationMs >= this.minDurationMs && durationMs <= this.maxDurationMs) {
          this.opts.onDetected({
            selectors: entry.selectors,
            fingerprint: entry.fingerprint,
            durationMs,
          });
        }
      }
    }
  }
}
