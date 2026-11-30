import { computeAccessibleName, getRole } from 'dom-accessibility-api';
import {
  classifyFillElement,
  classifyToken,
  currentFillValue,
  type FillPreview,
  collapseWhitespace,
  similarity,
  SIMILARITY_THRESHOLD,
  selectionOf,
  type AnnotatedNode,
  type Path,
  type ProtocolCandidate,
  type Selection,
  type SerializedElement,
  type SerializedNode,
} from '@webscoop/core/page';

/** Host elements the recorder adds to the page. They never appear in snapshots or paths. */
export const OWN_TAGS = new Set(['webscoop-root', 'webscoop-overlay', 'webscoop-drawer']);

export function isOwn(node: Node | null): boolean {
  for (let cur: Node | null = node; cur; cur = cur.parentNode ?? (cur as ShadowRoot).host ?? null) {
    if (cur.nodeType === 1 && OWN_TAGS.has((cur as Element).tagName.toLowerCase())) return true;
  }
  return false;
}

export function childElements(el: Element): Element[] {
  return Array.from(el.children).filter((c) => !OWN_TAGS.has(c.tagName.toLowerCase()));
}

/** Element-child indices from `<html>` to the element, skipping recorder hosts. */
export function pathOfElement(el: Element): Path {
  const path: number[] = [];
  const root = el.ownerDocument.documentElement;
  for (let cur: Element = el; cur !== root; ) {
    const parent = cur.parentElement;
    if (!parent) break;
    path.unshift(childElements(parent).indexOf(cur));
    cur = parent;
  }
  return path;
}

export function elementAt(path: readonly number[], doc: Document = document): Element | null {
  let cur: Element | undefined = doc.documentElement;
  for (const index of path) {
    cur = childElements(cur).at(index);
    if (!cur || index < 0) return null;
  }
  return cur ?? null;
}

const OPAQUE = new Set(['script', 'style', 'noscript', 'template', 'svg', 'iframe', 'object', 'canvas', 'video', 'audio']);
const NO_ROLE = new Set(['generic', 'none', 'presentation']);
/** Longest text node kept in a snapshot sent to the host. */
const MAX_TEXT = 300;

/** Picking an element inside an SVG or similar picks the outer element. */
export function pickable(el: Element): Element {
  let out = el;
  for (let cur: Element | null = el; cur; cur = cur.parentElement) {
    if (OPAQUE.has(cur.tagName.toLowerCase())) out = cur;
  }
  return out;
}

export function roleOf(el: Element): string | undefined {
  try {
    const role = getRole(el);
    return role && !NO_ROLE.has(role) ? role : undefined;
  } catch {
    return undefined;
  }
}

/** Accessible names compared without whitespace, like the host's role matching. */
export function sameName(a: string | undefined, b: string): boolean {
  return a !== undefined && a.replace(/\s+/g, '') === b.replace(/\s+/g, '');
}

export function nameOf(el: Element): string | undefined {
  try {
    const name = collapseWhitespace(computeAccessibleName(el));
    return name || undefined;
  } catch {
    return undefined;
  }
}

export function bboxOf(el: Element) {
  const r = el.getBoundingClientRect();
  return { x: Math.round(r.x + scrollX), y: Math.round(r.y + scrollY), w: Math.round(r.width), h: Math.round(r.height) };
}

export interface PageTree {
  root: AnnotatedNode;
  nodeOf: Map<Element, AnnotatedNode>;
}

/** Annotate one element with role, accessible name, and geometry. */
export function annotateElement(node: AnnotatedNode, el: Element): void {
  const role = roleOf(el);
  if (role) node.role = role;
  const name = role ? nameOf(el) : undefined;
  if (name) node.name = name;
  node.bbox = bboxOf(el);
}

/**
 * Serialize the live document into annotated nodes. The picked element and
 * its ancestors get role, name, and bbox from the real DOM.
 */
export function readDocument(target: Element | null, doc: Document = document): PageTree {
  const nodeOf = new Map<Element, AnnotatedNode>();
  const visit = (el: Element, parent: AnnotatedNode | null): AnnotatedNode => {
    const attrs: Record<string, string> = {};
    for (const attr of Array.from(el.attributes)) attrs[attr.name] = attr.value;
    const node: AnnotatedNode = { type: 'element', tag: el.tagName.toLowerCase(), attrs, children: [], parent };
    nodeOf.set(el, node);
    if (OPAQUE.has(node.tag)) {
      // Keep the element children so paths stay aligned, but not their content.
      for (const child of Array.from(el.children)) {
        node.children.push({ type: 'element', tag: child.tagName.toLowerCase(), attrs: {}, children: [], parent: node });
      }
      return node;
    }
    for (const child of Array.from(el.childNodes)) {
      if (child.nodeType === 3) node.children.push({ type: 'text', text: child.textContent ?? '' });
      else if (child.nodeType === 1 && !OWN_TAGS.has((child as Element).tagName.toLowerCase())) {
        node.children.push(visit(child as Element, node));
      }
    }
    return node;
  };
  const root = visit(doc.documentElement, null);
  for (let cur: Element | null = target; cur; cur = cur.parentElement) {
    const node = nodeOf.get(cur);
    if (node) annotateElement(node, cur);
  }
  return { root, nodeOf };
}

/**
 * The element as an annotated node for fingerprint scoring, without reading
 * the whole document: its own subtree (for text) and its ancestor chain, each
 * with role, name, and geometry.
 */
export function nodeForScore(el: Element): AnnotatedNode {
  const subtree = (e: Element, parent: AnnotatedNode | null): AnnotatedNode => {
    const attrs: Record<string, string> = {};
    for (const attr of Array.from(e.attributes)) attrs[attr.name] = attr.value;
    const node: AnnotatedNode = { type: 'element', tag: e.tagName.toLowerCase(), attrs, children: [], parent };
    if (OPAQUE.has(node.tag)) return node;
    for (const child of Array.from(e.childNodes)) {
      if (child.nodeType === 3) node.children.push({ type: 'text', text: child.textContent ?? '' });
      else if (child.nodeType === 1 && !OWN_TAGS.has((child as Element).tagName.toLowerCase())) node.children.push(subtree(child as Element, node));
    }
    return node;
  };
  let parent: AnnotatedNode | null = null;
  const chain: Element[] = [];
  for (let cur = el.parentElement; cur; cur = cur.parentElement) chain.unshift(cur);
  for (const ancestor of chain) {
    const attrs: Record<string, string> = {};
    for (const attr of Array.from(ancestor.attributes)) attrs[attr.name] = attr.value;
    const node: AnnotatedNode = { type: 'element', tag: ancestor.tagName.toLowerCase(), attrs, children: [], parent };
    annotateElement(node, ancestor);
    parent?.children.push(node);
    parent = node;
  }
  const node = subtree(el, parent);
  annotateElement(node, el);
  parent?.children.push(node);
  return node;
}

/** The element's own tag and its child and grandchild tags: all the sibling similarity reads. */
export function shapeOf(el: Element, depth = 2, parent: AnnotatedNode | null = null): AnnotatedNode {
  const node: AnnotatedNode = { type: 'element', tag: el.tagName.toLowerCase(), attrs: {}, children: [], parent };
  if (depth > 0) for (const child of childElements(el)) node.children.push(shapeOf(child, depth - 1, node));
  return node;
}

/** Elements at the element's level that repeat it (the element included), reading at most `max` siblings. */
export function similarSiblings(el: Element, max = 200): number {
  const parent = el.parentElement;
  if (!parent) return 1;
  const own = shapeOf(el);
  let count = 0;
  for (const sibling of childElements(parent).slice(0, max)) {
    if (sibling === el || similarity(own, shapeOf(sibling)) >= SIMILARITY_THRESHOLD) count++;
  }
  return Math.max(count, 1);
}

/** A compact label: `tag#id`, else `tag.class` with the first stable class, else the first class, else the tag. */
export function compactLabel(el: Element): string {
  const tag = el.tagName.toLowerCase();
  if (el.id) return `${tag}#${el.id}`;
  const classes = (el.getAttribute('class') ?? '').split(/\s+/).filter(Boolean);
  const cls = classes.find((c) => classifyToken(c) === 'stable') ?? classes[0];
  return cls ? `${tag}.${cls}` : tag;
}

/** JSON snapshot for the host: no parent links, long text nodes shortened. */
export function snapshotOf(node: AnnotatedNode): SerializedElement {
  const { parent: _parent, children, ...rest } = node;
  return {
    ...rest,
    children: children.map((c): SerializedNode =>
      c.type === 'text' ? { type: 'text', text: c.text.length > MAX_TEXT ? c.text.slice(0, MAX_TEXT) : c.text } : snapshotOf(c),
    ),
  } as SerializedElement;
}

function queryAll(selector: string, within: ParentNode): Element[] {
  try {
    return Array.from(within.querySelectorAll(selector)).filter((el) => !isOwn(el));
  } catch {
    return [];
  }
}

/** Split a selector list at its top-level commas, outside brackets, parentheses, and quotes. */
function splitList(selector: string): string[] {
  const parts: string[] = [];
  let current = '';
  let depth = 0;
  let quote = '';
  for (const ch of selector) {
    if (quote) {
      if (ch === quote) quote = '';
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '[' || ch === '(') depth++;
    else if (ch === ']' || ch === ')') depth--;
    else if (ch === ',' && depth === 0) {
      parts.push(current);
      current = '';
      continue;
    }
    current += ch;
  }
  parts.push(current);
  return parts.map((p) => p.trim()).filter(Boolean);
}

/**
 * CSS inside an element the way Playwright resolves it: every compound of
 * the selector matches strictly inside the element, so a combinator never
 * reaches the element itself or its ancestors.
 */
function queryScoped(selector: string, within: Element): Element[] {
  // A part that already starts with `:scope` is anchored at the element, as Playwright reads it.
  const parts = splitList(selector).map((part) => (/^:scope(?![\w-])/.test(part) ? part : `:scope ${part}`));
  return queryAll(parts.join(', '), within);
}

function cssString(value: string): string {
  return JSON.stringify(value);
}

/**
 * Resolve a candidate in the page, for highlighting only. The host's counts
 * are authoritative; this mirrors them closely enough to draw boxes.
 */
export function resolveLocal(candidate: ProtocolCandidate, within?: Element, doc: Document = document): Element[] {
  const scope: ParentNode = within ?? doc;
  const { value } = candidate;
  switch (candidate.strategy) {
    case 'testid':
      return queryAll(`[data-testid=${cssString(value)}]`, scope);
    case 'id':
      return queryAll(`[id=${cssString(value)}]`, scope);
    case 'css':
    case 'class':
      return within ? queryScoped(value, within) : queryAll(value, scope);
    case 'xpath': {
      const out: Element[] = [];
      try {
        // Like Playwright: inside an element, `/a` and `//a` search below it, never from the document root.
        const expr = within && value.startsWith('/') ? `.${value}` : value;
        const result = doc.evaluate(expr, within ?? doc, null, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE, null);
        for (let i = 0; i < result.snapshotLength; i++) {
          const node = result.snapshotItem(i);
          if (node && node.nodeType === 1 && !isOwn(node)) out.push(node as Element);
        }
      } catch {
        // Invalid expression: nothing to highlight.
      }
      return out;
    }
    case 'role': {
      const bar = value.indexOf('|');
      const role = bar === -1 ? value : value.slice(0, bar);
      const name = bar === -1 ? undefined : value.slice(bar + 1);
      return queryAll('*', scope).filter((el) => roleOf(el) === role && (name === undefined || sameName(nameOf(el), name)));
    }
    case 'text': {
      const wanted = collapseWhitespace(value);
      const hit = (el: Element) => collapseWhitespace(el.textContent ?? '') === wanted;
      return queryAll('*', scope).filter((el) => hit(el) && !Array.from(el.children).some(hit));
    }
  }
}

/** Count how many elements in `els` are descendants of another element in `els`. */
export function countNestedElements(els: readonly Element[]): number {
  if (els.length < 2) return 0;
  const set = new Set(els);
  let nested = 0;
  for (const el of els) {
    for (let p = el.parentElement; p; p = p.parentElement) {
      if (set.has(p)) {
        nested++;
        break;
      }
    }
  }
  return nested;
}

/** First candidate that resolves anything, like the runner's fallback order. */
export function resolveFirstLocal(candidates: readonly ProtocolCandidate[], doc: Document = document, within?: Element): Element[] {
  for (const c of candidates) {
    const found = resolveLocal(c, within, doc);
    if (found.length > 0) return found;
  }
  return [];
}

export interface LocalItem {
  selectors: readonly ProtocolCandidate[];
  within?: readonly ProtocolCandidate[] | undefined;
  exclude: readonly ProtocolCandidate[];
}

/** Elements the exclusion selectors match anywhere on the page. */
export function excludedLocal(exclude: readonly ProtocolCandidate[], doc: Document = document): Set<Element> {
  return new Set(exclude.flatMap((c) => resolveLocal(c, undefined, doc)));
}

/**
 * The item containers the way the runner finds them: the first match of the
 * list parent, then the item selectors inside it, minus the exclusions
 * unless `keepExcluded`. Empty when the list parent matches nothing.
 */
export function containersLocal(item: LocalItem, doc: Document = document, opts: { keepExcluded?: boolean } = {}): Element[] {
  let parent: Element | undefined;
  if (item.within && item.within.length > 0) {
    parent = resolveFirstLocal(item.within, doc)[0];
    if (!parent) return [];
  }
  const all = resolveFirstLocal(item.selectors, doc, parent);
  if (opts.keepExcluded || item.exclude.length === 0) return all;
  const hits = excludedLocal(item.exclude, doc);
  return all.filter((el) => !hits.has(el));
}

/** Build the `picker.select` payload for an element. */
export function describeSelection(
  el: Element,
  containers: readonly Element[],
  doc: Document = document,
): { selection: Selection; snapshot: SerializedElement } {
  const tree = readDocument(el, doc);
  const node = tree.nodeOf.get(el);
  if (!node) throw new Error('the element is not part of the document');
  const container = containers.find((c) => c === el || c.contains(el)) ?? null;
  const selection = selectionOf(node, { containerPath: container ? pathOfElement(container) : null });
  const fill = fillPreview(el);
  return { selection: fill ? { ...selection, fill } : selection, snapshot: snapshotOf(tree.root) };
}

/** The label, `name`, `id`, or accessible label of a form element, for naming its variable. */
export function inputHint(el: Element): string {
  const labels = (el as HTMLInputElement).labels;
  const label = labels && labels.length > 0 ? collapseWhitespace(labels[0]!.textContent ?? '') : '';
  return label || el.getAttribute('name') || el.id || el.getAttribute('aria-label') || '';
}

/** What a fill of the element would set now; null for an element a fill cannot set. */
export function fillPreview(el: Element): FillPreview | null {
  const kind = classifyFillElement(el);
  if (kind === 'none') return null;
  const password = el.tagName.toLowerCase() === 'input' && (el as HTMLInputElement).type === 'password';
  return { kind, value: currentFillValue(el, kind), hint: inputHint(el), password };
}

/** Short text for the hover tag and inspector. */
export function excerpt(el: Element, max = 40): string {
  const text = collapseWhitespace(el.textContent ?? '');
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}
