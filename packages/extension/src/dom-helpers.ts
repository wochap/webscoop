import {
  generate,
  rank,
  type AnnotatedNode,
  type ProtocolCandidate,
} from '@webscoop/core/page';

export type Strategy = ProtocolCandidate['strategy'];
export type Stability = ProtocolCandidate['stability'];

/** Custom element tags owned by the extension UI; excluded from DOM snapshots and picking. */
export const EXT_OWN_TAGS = new Set([
  'webscoop-ext-panel',
  'webscoop-ext-overlay',
  'webscoop-ext-toast',
  'webscoop-visuals',
]);

/**
 * User input events stopped at each extension shadow root in the bubble phase
 * so host-page bubble listeners (shortcuts, click trackers, focus stealers)
 * never see sidebar input.
 */
export const ISOLATED_EVENTS = [
  'keydown',
  'keyup',
  'keypress',
  'beforeinput',
  'input',
  'change',
  'compositionstart',
  'compositionupdate',
  'compositionend',
  'copy',
  'cut',
  'paste',
  'pointerdown',
  'pointerup',
  'pointermove',
  'pointerover',
  'pointerout',
  'pointercancel',
  'mousedown',
  'mouseup',
  'mousemove',
  'mouseover',
  'mouseout',
  'click',
  'dblclick',
  'auxclick',
  'contextmenu',
  'wheel',
  'focusin',
  'focusout',
] as const;

const OPAQUE_TAGS = new Set([
  'script',
  'style',
  'noscript',
  'template',
  'svg',
  'iframe',
  'object',
  'canvas',
  'video',
  'audio',
]);

/** Returns true when `node` is or sits inside an extension host element. */
export function isExtOwn(node: Node | null): boolean {
  for (let cur: Node | null = node; cur; cur = cur.parentNode ?? (cur as ShadowRoot).host ?? null) {
    if (cur.nodeType === 1 && EXT_OWN_TAGS.has((cur as Element).tagName.toLowerCase())) {
      return true;
    }
  }
  return false;
}

/** Picking an element inside an SVG or similar picks the outer opaque element. */
export function pickable(el: Element): Element {
  let out = el;
  for (let cur: Element | null = el; cur; cur = cur.parentElement) {
    if (OPAQUE_TAGS.has(cur.tagName.toLowerCase())) out = cur;
  }
  return out;
}

/** The start element and its ancestors below `body`, skipping extension hosts. */
export function walkChain(start: Element): Element[] {
  const chain: Element[] = [start];
  for (let cur = start.parentElement; cur; cur = cur.parentElement) {
    const tag = cur.tagName.toLowerCase();
    if (tag === 'body' || tag === 'html') break;
    if (EXT_OWN_TAGS.has(tag)) continue;
    chain.push(cur);
  }
  return chain;
}

/** Whether an element belongs to a fixed or sticky layer covering more than half the viewport. */
export function inLargeFixedLayer(el: Element): boolean {
  const win = el.ownerDocument.defaultView;
  if (!win) return false;
  const viewport = win.innerWidth * win.innerHeight;
  if (viewport <= 0) return false;
  for (let cur: Element | null = el; cur; cur = cur.parentElement) {
    const position = win.getComputedStyle(cur).position;
    if (position !== 'fixed' && position !== 'sticky') continue;
    const r = cur.getBoundingClientRect();
    const visible =
      Math.max(0, Math.min(r.right, win.innerWidth) - Math.max(r.left, 0)) *
      Math.max(0, Math.min(r.bottom, win.innerHeight) - Math.max(r.top, 0));
    if (visible > viewport * 0.5) return true;
  }
  return false;
}

/** The element under `(x, y)`, piercing extension hosts and large fixed overlays. */
export function elementThrough(doc: Document, x: number, y: number): Element | null {
  if (typeof doc.elementsFromPoint !== 'function') return null;
  for (const el of doc.elementsFromPoint(x, y)) {
    if (isExtOwn(el)) continue;
    if (el === doc.documentElement || el === doc.body) return el;
    if (inLargeFixedLayer(el)) continue;
    return el;
  }
  return null;
}

/** Validate a CSS selector against `doc`; returns an error message or null when valid. */
export function validateCssSelector(doc: Document, selector: string): string | null {
  const trimmed = selector.trim();
  if (!trimmed) return 'Selector cannot be empty';
  try {
    doc.querySelectorAll(trimmed);
    return null;
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    // Clean up browser prefix like "Failed to execute 'querySelectorAll' on 'Document': "
    return msg.replace(/^Failed to execute 'querySelectorAll' on 'Document':\s*/i, '');
  }
}

/** Query non-extension elements matching a CSS selector; returns empty array if invalid. */
export function queryPageElements(doc: Document, selector: string): Element[] {
  const trimmed = selector.trim();
  if (!trimmed) return [];
  try {
    return Array.from(doc.querySelectorAll(trimmed)).filter((el) => !isExtOwn(el));
  } catch {
    return [];
  }
}

/** Count non-extension elements matching a CSS selector; returns -1 if invalid CSS. */
export function countSelectorMatches(doc: Document, selector: string): number {
  const trimmed = selector.trim();
  if (!trimmed) return 0;
  try {
    let count = 0;
    for (const el of doc.querySelectorAll(trimmed)) {
      if (!isExtOwn(el)) count++;
    }
    return count;
  } catch {
    return -1;
  }
}

/** Count total non-extension elements in `doc`. */
export function countDocumentNodes(doc: Document): number {
  const root = doc.body ?? doc.documentElement;
  if (!root) return 0;
  let count = 0;
  const walker = doc.createTreeWalker(root, 1 /* SHOW_ELEMENT */);
  let cur = walker.nextNode();
  while (cur) {
    if (!isExtOwn(cur)) count++;
    cur = walker.nextNode();
  }
  return count;
}

/** Build a lightweight AnnotatedNode ancestor chain for `@webscoop/core` selector generation. */
function buildAnnotatedChain(target: Element): AnnotatedNode {
  const ancestors: Element[] = [];
  for (let cur: Element | null = target; cur; cur = cur.parentElement) {
    ancestors.unshift(cur);
  }
  let parent: AnnotatedNode | null = null;
  let targetNode!: AnnotatedNode;
  for (let i = 0; i < ancestors.length; i++) {
    const el = ancestors[i]!;
    const attrs: Record<string, string> = {};
    for (const attr of Array.from(el.attributes)) {
      attrs[attr.name] = attr.value;
    }
    const node: AnnotatedNode = {
      type: 'element',
      tag: el.tagName.toLowerCase(),
      attrs,
      children: [],
      parent,
    };
    if (parent) {
      // Populate sibling element stubs so `:nth-child` / `:nth-of-type` disambiguation works.
      const prevEl = ancestors[i - 1]!;
      for (const child of Array.from(prevEl.children)) {
        if (EXT_OWN_TAGS.has(child.tagName.toLowerCase())) continue;
        if (child === el) {
          parent.children.push(node);
        } else {
          const siblingAttrs: Record<string, string> = {};
          for (const attr of Array.from(child.attributes)) {
            siblingAttrs[attr.name] = attr.value;
          }
          parent.children.push({
            type: 'element',
            tag: child.tagName.toLowerCase(),
            attrs: siblingAttrs,
            children: [],
            parent,
          });
        }
      }
    }
    parent = node;
    if (el === target) targetNode = node;
  }
  return targetNode;
}

export interface GeneratedRuleSelector {
  selector: string;
  strategy: Strategy;
  stability: Stability;
  matchCount: number;
}

/** Generate a clean CSS selector for a picked element using `@webscoop/core`. */
export function generateCssSelectorForElement(doc: Document, el: Element): GeneratedRuleSelector {
  const annotated = buildAnnotatedChain(el);
  const rawCandidates = generate(annotated, { strict: true });
  const ranked = rank(rawCandidates);

  // Convert ranked candidates into valid CSS selectors (Whitelist/Blacklist use CSS selectors).
  const cssChoices: Array<{ selector: string; strategy: Strategy; stability: Stability }> = [];
  for (const cand of ranked) {
    if (cand.strategy === 'id') {
      const escaped = typeof CSS !== 'undefined' && typeof CSS.escape === 'function' ? CSS.escape(cand.value) : cand.value;
      const val = cand.value.startsWith('#') ? cand.value : `#${escaped}`;
      cssChoices.push({ selector: val, strategy: 'id', stability: cand.stability });
    } else if (cand.strategy === 'testid') {
      const val = `[data-testid="${cand.value.replace(/"/g, '\\"')}"]`;
      cssChoices.push({ selector: val, strategy: 'testid', stability: cand.stability });
    } else if (cand.strategy === 'class') {
      const val = cand.value.startsWith('.') ? cand.value : `.${cand.value}`;
      cssChoices.push({ selector: val, strategy: 'class', stability: cand.stability });
    } else if (cand.strategy === 'css') {
      cssChoices.push({ selector: cand.value, strategy: 'css', stability: cand.stability });
    }
  }

  // Prefer the highest-ranked CSS selector that matches `el` uniquely (or matches `el` at all).
  let fallback: GeneratedRuleSelector | null = null;
  for (const choice of cssChoices) {
    const matches = queryPageElements(doc, choice.selector);
    if (matches.includes(el)) {
      if (matches.length === 1) {
        return { ...choice, matchCount: 1 };
      }
      if (!fallback) {
        fallback = { ...choice, matchCount: matches.length };
      }
    }
  }
  if (fallback) return fallback;

  // Deterministic fallback path.
  const parts: string[] = [];
  for (let cur: Element | null = el; cur && cur.tagName.toLowerCase() !== 'body' && cur.tagName.toLowerCase() !== 'html'; cur = cur.parentElement) {
    const tag = cur.tagName.toLowerCase();
    if (cur.id) {
      parts.unshift(`#${cur.id}`);
      break;
    }
    const parentEl = cur.parentElement;
    if (parentEl) {
      const siblings = Array.from(parentEl.children).filter((c) => c.tagName === cur!.tagName);
      if (siblings.length > 1) {
        parts.unshift(`${tag}:nth-of-type(${siblings.indexOf(cur) + 1})`);
      } else {
        parts.unshift(tag);
      }
    } else {
      parts.unshift(tag);
    }
  }
  const selector = parts.join(' > ') || el.tagName.toLowerCase();
  return {
    selector,
    strategy: selector.startsWith('#') ? 'id' : 'css',
    stability: selector.includes(':nth-of-type') ? 'fragile' : 'medium',
    matchCount: Math.max(1, countSelectorMatches(doc, selector)),
  };
}

/** Infer display strategy and stability for a user-typed CSS selector chip. */
export function classifyCssSelector(selector: string): Pick<ProtocolCandidate, 'strategy' | 'value' | 'stability'> {
  const s = selector.trim();
  if (/^#[\w-]+$/.test(s)) {
    return { strategy: 'id', value: s.slice(1), stability: 'stable' };
  }
  if (/^\[data-testid=/.test(s)) {
    return { strategy: 'testid', value: s, stability: 'stable' };
  }
  if (/^\.[\w-]+$/.test(s)) {
    return { strategy: 'class', value: s, stability: 'medium' };
  }
  const fragile = /:nth-(child|of-type)\(/.test(s);
  return { strategy: 'css', value: s, stability: fragile ? 'fragile' : 'stable' };
}

/** Short label for an element in picker hover tags & breadcrumbs (e.g. `table#orders-table`). */
export function shortElementLabel(el: Element): string {
  const tag = el.tagName.toLowerCase();
  if (el.id) return `${tag}#${el.id}`;
  const cls = Array.from(el.classList).find((c) => c.length > 0 && c.length < 32);
  if (cls) return `${tag}.${cls}`;
  const role = el.getAttribute('role');
  if (role) return `${tag}[role="${role}"]`;
  return tag;
}

/** Mask a capability token for display (`ws_7f3a…9c2e`). */
export function maskToken(token: string): string {
  if (!token) return '';
  if (token.length <= 12) return token;
  return `${token.slice(0, 7)}…${token.slice(-4)}`;
}

/** Format remaining milliseconds as `M:SS` (clamped to `0:00`). */
export function formatCountdown(remainingMs: number): string {
  const totalSec = Math.max(0, Math.ceil(remainingMs / 1000));
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return `${min}:${sec.toString().padStart(2, '0')}`;
}

/** Format relative age (`6s ago`, `2m ago`). */
export function formatAge(ts: number, now = Date.now()): string {
  const sec = Math.max(0, Math.floor((now - ts) / 1000));
  if (sec < 60) return `${sec}s ago`;
  const min = Math.floor(sec / 60);
  return `${min}m ago`;
}
