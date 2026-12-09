import {
  classifyFillElement,
  type ExtensionResolvedRef,
  type ExtensionRpcOp,
  type ExtensionScope,
  type SerializedElement,
  type SerializedNode,
} from '@webscoop/core/page';
import { createVisualOverlay, type VisualOverlay } from './visuals';

const SKIP_TAGS = new Set([
  'script',
  'style',
  'noscript',
  'template',
  'webscoop-visuals',
  'webscoop-ext-panel',
  'webscoop-ext-overlay',
  'webscoop-ext-toast',
]);
const PAGE_TEXT_LIMIT = 4000;

export class ScopeError extends Error {
  readonly code = 'OUT_OF_SCOPE';
  constructor(message: string) {
    super(message);
    this.name = 'ScopeError';
  }
}

export class OriginError extends Error {
  readonly code = 'ORIGIN_CHANGED';
  constructor(message: string) {
    super(message);
    this.name = 'OriginError';
  }
}

function joinSelectors(selectors: readonly string[]): string {
  return selectors
    .map((s) => s.trim())
    .filter(Boolean)
    .join(', ');
}

function describeElement(el: Element): string {
  const tag = el.tagName.toLowerCase();
  if (el.id) return `${tag}#${el.id}`;
  const testId = el.getAttribute('data-testid');
  if (testId) return `${tag}[data-testid="${testId}"]`;
  return tag;
}

function normalizeText(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function implicitRoleForElement(el: Element): string | null {
  const explicit = el.getAttribute('role')?.split(/\s+/)[0];
  if (explicit) return explicit;
  const tag = el.tagName.toLowerCase();
  if (tag === 'button' || tag === 'summary') return 'button';
  if (tag === 'a' && el.hasAttribute('href')) return 'link';
  if (tag === 'textarea') return 'textbox';
  if (tag === 'select') return 'combobox';
  if (tag === 'input') {
    const type = (el.getAttribute('type') ?? 'text').toLowerCase();
    if (type === 'checkbox') return 'checkbox';
    if (type === 'radio') return 'radio';
    if (type === 'submit' || type === 'button' || type === 'reset') return 'button';
    if (type === 'search') return 'searchbox';
    return 'textbox';
  }
  if (/^h[1-6]$/.test(tag)) return 'heading';
  return null;
}

function setNativeInputValue(el: Element, value: string): void {
  const win = el.ownerDocument.defaultView;
  if (win && el instanceof win.HTMLInputElement) {
    const setter = Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, 'value')?.set;
    if (setter) setter.call(el, value);
    else el.value = value;
    return;
  }
  if (win && el instanceof win.HTMLTextAreaElement) {
    const setter = Object.getOwnPropertyDescriptor(win.HTMLTextAreaElement.prototype, 'value')?.set;
    if (setter) setter.call(el, value);
    else el.value = value;
    return;
  }
  if ('value' in el) {
    (el as HTMLInputElement).value = value;
  }
}

/**
 * Per-document content-script DOM walker and action executor.
 * Enforces origin-lock and `all` / `whitelist` / `blacklist` scope pruning on
 * every read, snapshot, resolve, and action.
 */
export class ContentDomSession {
  private readonly refToElement = new Map<string, WeakRef<Element>>();
  private readonly elementToRef = new WeakMap<Element, string>();
  private readonly visuals: VisualOverlay;
  private nextRefId = 0;

  constructor(
    private readonly doc: Document,
    private readonly getOrigin: () => string = () => doc.defaultView?.location.origin ?? '',
    private readonly getHref: () => string = () => doc.defaultView?.location.href ?? '',
  ) {
    this.visuals = createVisualOverlay(doc);
  }

  private assertOrigin(boundOrigin: string): void {
    const current = this.getOrigin();
    if (!current || current === 'null' || current !== boundOrigin) {
      throw new OriginError(`tab left its bound origin (${boundOrigin}; current: ${current || 'unknown'})`);
    }
  }

  private validateScopeSelectors(scope: ExtensionScope): string {
    if (scope.kind === 'all') return '';
    const joined = joinSelectors(scope.selectors);
    if (scope.kind === 'whitelist' && !joined) {
      throw new ScopeError('whitelist scope requires at least one CSS selector');
    }
    if (joined) {
      try {
        this.doc.querySelector(joined);
      } catch (err: unknown) {
        throw new ScopeError(`invalid ${scope.kind} CSS selector "${joined}": ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    return joined;
  }

  private isInScope(el: Element, scope: ExtensionScope, joined: string): boolean {
    if (scope.kind === 'all') return true;
    if (scope.kind === 'blacklist') {
      return !joined || el.closest(joined) === null;
    }
    // whitelist
    return Boolean(joined) && el.closest(joined) !== null;
  }

  private registerElement(el: Element): string {
    const existing = this.elementToRef.get(el);
    if (existing) return existing;
    const id = `r${++this.nextRefId}`;
    this.elementToRef.set(el, id);
    this.refToElement.set(id, new WeakRef(el));
    return id;
  }

  private lookupElement(domRefId: string): Element {
    const ref = this.refToElement.get(domRefId);
    const el = ref?.deref();
    if (!el || !el.isConnected) {
      this.refToElement.delete(domRefId);
      throw new Error(`stale element reference: ${domRefId}`);
    }
    return el;
  }

  private requireInScopeElement(domRefId: string, scope: ExtensionScope): { el: Element; joined: string } {
    const joined = this.validateScopeSelectors(scope);
    const el = this.lookupElement(domRefId);
    if (!this.isInScope(el, scope, joined)) {
      throw new ScopeError(`element ${describeElement(el)} is outside the allowed ${scope.kind} DOM scope`);
    }
    return { el, joined };
  }

  private serializeElement(el: Element, scope: ExtensionScope, joined: string, fullyIncluded: boolean): SerializedElement | null {
    const tag = el.tagName.toLowerCase();
    if (SKIP_TAGS.has(tag)) return null;

    if (scope.kind === 'blacklist' && joined && el.matches(joined)) {
      return null;
    }

    let inWhitelist = fullyIncluded;
    let isAncestorShell = false;
    if (scope.kind === 'whitelist') {
      if (!inWhitelist) {
        if (el.matches(joined) || el.closest(joined) !== null) {
          inWhitelist = true;
        } else if (el.querySelector(joined) !== null) {
          isAncestorShell = true;
        } else {
          return null;
        }
      }
    }

    const attrs: Record<string, string> = {};
    if (!isAncestorShell) {
      for (const attr of Array.from(el.attributes)) {
        attrs[attr.name] = attr.value;
      }
      if (tag === 'input' || tag === 'textarea' || tag === 'select') {
        const inputEl = el as HTMLInputElement;
        if (typeof inputEl.value === 'string' && inputEl.type !== 'password') {
          attrs.value = inputEl.value;
        }
        if ((inputEl.type === 'checkbox' || inputEl.type === 'radio') && inputEl.checked) {
          attrs.checked = '';
        }
      }
    }

    const children: SerializedNode[] = [];
    for (const child of Array.from(el.childNodes)) {
      if (child.nodeType === 3) {
        // TEXT_NODE: omit direct text on ancestor shells so outside text never leaks!
        if (!isAncestorShell) {
          const text = child.nodeValue ?? '';
          if (text.trim().length > 0) {
            children.push({ type: 'text', text });
          }
        }
      } else if (child.nodeType === 1) {
        const serializedChild = this.serializeElement(child as Element, scope, joined, inWhitelist);
        if (serializedChild) children.push(serializedChild);
      }
    }

    const node: SerializedElement = {
      type: 'element',
      tag,
      attrs,
      children,
    };

    if (!isAncestorShell) {
      node.domRefId = this.registerElement(el);
      const rect = el.getBoundingClientRect?.();
      if (rect && (rect.width > 0 || rect.height > 0)) {
        node.bbox = {
          x: Math.round(rect.left),
          y: Math.round(rect.top),
          w: Math.round(rect.width),
          h: Math.round(rect.height),
        };
      }
    }

    return node;
  }

  private collectRawMatches(
    candidate: { strategy: string; value: string },
    root: Document | Element,
  ): Element[] {
    switch (candidate.strategy) {
      case 'css':
        return Array.from(root.querySelectorAll(candidate.value));
      case 'id': {
        const byId = this.doc.getElementById(candidate.value);
        if (!byId) return [];
        if (root !== this.doc && !root.contains(byId)) return [];
        return [byId];
      }
      case 'testid': {
        const escaped = candidate.value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
        return Array.from(root.querySelectorAll(`[data-testid="${escaped}"]`));
      }
      case 'xpath': {
        const ctxNode = root === this.doc ? this.doc : root;
        const result = this.doc.evaluate(candidate.value, ctxNode, null, 7 /* ORDERED_NODE_SNAPSHOT_TYPE */, null);
        const out: Element[] = [];
        for (let i = 0; i < result.snapshotLength; i++) {
          const item = result.snapshotItem(i);
          if (item && item.nodeType === 1) out.push(item as Element);
        }
        return out;
      }
      case 'text': {
        const needle = candidate.value.trim().toLowerCase();
        if (!needle) return [];
        const all = Array.from(root.querySelectorAll('*'));
        const matches = all.filter((el) => {
          if (SKIP_TAGS.has(el.tagName.toLowerCase())) return false;
          const t = normalizeText(el.textContent ?? '').toLowerCase();
          return t.includes(needle);
        });
        // Prefer deepest matching elements (leaf-most).
        return matches.filter((el) => !matches.some((other) => other !== el && el.contains(other)));
      }
      case 'role': {
        const [roleName, ...rest] = candidate.value.split(':');
        const targetRole = (roleName ?? '').trim().toLowerCase();
        const targetName = rest.join(':').trim().toLowerCase();
        return Array.from(root.querySelectorAll('*')).filter((el) => {
          if (implicitRoleForElement(el) !== targetRole) return false;
          if (!targetName) return true;
          const label = normalizeText(
            el.getAttribute('aria-label') ?? el.getAttribute('title') ?? el.textContent ?? '',
          ).toLowerCase();
          return label.includes(targetName);
        });
      }
      default:
        return Array.from(root.querySelectorAll(candidate.value));
    }
  }

  private fullPrunedPageText(scope: ExtensionScope, joined: string): string {
    const root = this.doc.body ?? this.doc.documentElement;
    if (!root) return '';
    const tree = this.serializeElement(root, scope, joined, scope.kind !== 'whitelist');
    if (!tree) return '';
    const parts: string[] = [];
    const walk = (n: SerializedNode) => {
      if (n.type === 'text') parts.push(n.text);
      else n.children.forEach(walk);
    };
    walk(tree);
    return normalizeText(parts.join(' '));
  }

  private prunedPageText(scope: ExtensionScope, joined: string): string {
    return this.fullPrunedPageText(scope, joined).slice(0, PAGE_TEXT_LIMIT);
  }

  async execute(op: ExtensionRpcOp): Promise<unknown> {
    this.assertOrigin(op.boundOrigin);

    switch (op.method) {
      case 'snapshot': {
        const joined = this.validateScopeSelectors(op.scope);
        const root = op.withinDomRefId ? this.requireInScopeElement(op.withinDomRefId, op.scope).el : this.doc.documentElement;
        if (!root) throw new Error('document has no root element');
        const serialized = this.serializeElement(root, op.scope, joined, op.scope.kind !== 'whitelist');
        if (!serialized) {
          return { type: 'element', tag: root.tagName.toLowerCase(), attrs: {}, children: [] } satisfies SerializedElement;
        }
        return serialized;
      }

      case 'resolveDomRef': {
        const { el } = this.requireInScopeElement(op.domRefId, op.scope);
        return { domRefId: op.domRefId, description: describeElement(el) } satisfies ExtensionResolvedRef;
      }

      case 'resolve': {
        const joined = this.validateScopeSelectors(op.scope);
        const root: Document | Element = op.withinDomRefId
          ? this.requireInScopeElement(op.withinDomRefId, op.scope).el
          : this.doc;
        const raw = this.collectRawMatches(op.candidate, root);
        const allowed = raw.filter((el) => !SKIP_TAGS.has(el.tagName.toLowerCase()) && this.isInScope(el, op.scope, joined));
        if (raw.length > 0 && allowed.length === 0) {
          throw new ScopeError(`target "${op.candidate.value}" is outside the allowed ${op.scope.kind} DOM scope`);
        }
        return allowed.map((el) => ({
          domRefId: this.registerElement(el),
          description: describeElement(el),
        })) satisfies ExtensionResolvedRef[];
      }

      case 'read': {
        const { el, joined } = this.requireInScopeElement(op.domRefId, op.scope);
        if (op.attr !== undefined) {
          return el.getAttribute(op.attr) ?? '';
        }
        if (op.mode === 'value') {
          const anyEl = el as HTMLInputElement;
          return anyEl.value !== undefined ? String(anyEl.value) : (el.getAttribute('value') ?? '');
        }
        const clone = el.cloneNode(true) as Element;
        clone
          .querySelectorAll('webscoop-visuals, webscoop-ext-panel, webscoop-ext-overlay, webscoop-ext-toast')
          .forEach((n) => n.remove());
        if (op.scope.kind === 'blacklist' && joined) {
          clone.querySelectorAll(joined).forEach((n) => n.remove());
        }
        if (op.mode === 'outer') {
          return clone.outerHTML;
        }
        if (op.mode === 'html') {
          return clone.innerHTML;
        }
        return normalizeText(clone.textContent ?? '');
      }

      case 'same': {
        const elA = this.lookupElement(op.a);
        const elB = this.lookupElement(op.b);
        return elA === elB;
      }

      case 'isEnabled': {
        const { el } = this.requireInScopeElement(op.domRefId, op.scope);
        let cur: Element | null = el;
        while (cur) {
          if (cur.hasAttribute('disabled')) {
            if (cur === el) return false;
            if (cur.tagName.toLowerCase() === 'fieldset') {
              const firstLegend = cur.querySelector(':scope > legend');
              if (!firstLegend || !firstLegend.contains(el)) return false;
            }
          }
          if ((cur.getAttribute('aria-disabled') ?? '').toLowerCase() === 'true') return false;
          cur = cur.parentElement;
        }
        return true;
      }

      case 'matches': {
        const { el } = this.requireInScopeElement(op.domRefId, op.scope);
        try {
          return el.matches(op.selector);
        } catch {
          return false;
        }
      }

      case 'geometry': {
        const { el } = this.requireInScopeElement(op.domRefId, op.scope);
        const rect = el.getBoundingClientRect();
        return {
          x: Math.round(rect.left),
          y: Math.round(rect.top),
          w: Math.round(rect.width),
          h: Math.round(rect.height),
        };
      }

      case 'click': {
        const { el } = this.requireInScopeElement(op.domRefId, op.scope);
        (el as HTMLElement).scrollIntoView?.({ block: 'center', inline: 'center' });
        if (op.visual !== false) {
          const rect = el.getBoundingClientRect();
          if (rect.width > 0 && rect.height > 0) {
            const labelText = op.label ?? normalizeText(el.textContent ?? '').slice(0, 32);
            this.visuals.flashRect(
              {
                x: Math.round(rect.left),
                y: Math.round(rect.top),
                w: Math.round(rect.width),
                h: Math.round(rect.height),
              },
              labelText ? `agent · click "${labelText}"` : 'agent · click',
            );
            this.visuals.ripple(Math.round(rect.left + rect.width / 2), Math.round(rect.top + rect.height / 2));
          }
        }
        const win = this.doc.defaultView;
        if (win) {
          for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup'] as const) {
            el.dispatchEvent(new win.MouseEvent(type, { bubbles: true, cancelable: true }));
          }
        }
        (el as HTMLElement).click();
        return undefined;
      }

      case 'fill': {
        const { el } = this.requireInScopeElement(op.domRefId, op.scope);
        const win = this.doc.defaultView;
        const kind = classifyFillElement(el);

        (el as HTMLElement).scrollIntoView?.({ block: 'center', inline: 'center' });
        if (op.visual !== false) {
          const rect = el.getBoundingClientRect();
          if (rect.width > 0 && rect.height > 0) {
            const labelText = op.label ?? describeElement(el);
            this.visuals.flashRect(
              {
                x: Math.round(rect.left),
                y: Math.round(rect.top),
                w: Math.round(rect.width),
                h: Math.round(rect.height),
              },
              `agent · fill ${labelText}`,
            );
          }
        }
        (el as HTMLElement).focus?.();

        if (kind === 'toggle' || kind === 'radio') {
          const input = el as HTMLInputElement;
          const desired = op.value === 'true' || op.value === '1' || op.value === 'on' || op.value === 'yes';
          input.checked = kind === 'radio' ? true : desired;
        } else if (kind === 'select') {
          const select = el as HTMLSelectElement;
          const targetOpt = Array.from(select.options).find(
            (opt) => opt.value === op.value || normalizeText(opt.textContent ?? '') === op.value,
          );
          if (targetOpt) {
            select.value = targetOpt.value;
          } else {
            select.value = op.value;
          }
        } else if (
          el.getAttribute('contenteditable') === '' ||
          el.getAttribute('contenteditable') === 'true'
        ) {
          el.textContent = op.value;
        } else {
          setNativeInputValue(el, op.value);
        }

        if (win) {
          el.dispatchEvent(new win.Event('input', { bubbles: true, cancelable: true }));
          el.dispatchEvent(new win.Event('change', { bubbles: true, cancelable: true }));
        }
        return undefined;
      }

      case 'press': {
        const joined = this.validateScopeSelectors(op.scope);
        let target: Element | null;
        if (op.domRefId) {
          const resolved = this.requireInScopeElement(op.domRefId, op.scope);
          target = resolved.el;
          if (op.visual !== false) {
            const rect = target.getBoundingClientRect();
            if (rect.width > 0 && rect.height > 0) {
              const labelText = op.label ?? describeElement(target);
              this.visuals.flashRect(
                {
                  x: Math.round(rect.left),
                  y: Math.round(rect.top),
                  w: Math.round(rect.width),
                  h: Math.round(rect.height),
                },
                `agent · press ${op.key} ${labelText}`,
              );
            }
          }
          (target as HTMLElement).focus?.();
        } else if (op.scope.kind === 'whitelist') {
          const active = this.doc.activeElement;
          if (!active || !this.isInScope(active, op.scope, joined)) {
            throw new ScopeError('active element is outside the allowed whitelist DOM scope');
          }
          target = active;
        } else {
          target = this.doc.activeElement ?? this.doc.body ?? this.doc.documentElement;
          if (target && !this.isInScope(target, op.scope, joined)) {
            throw new ScopeError(`element ${describeElement(target)} is outside the allowed ${op.scope.kind} DOM scope`);
          }
        }
        if (!target) return undefined;
        const win = this.doc.defaultView;
        if (win) {
          const down = new win.KeyboardEvent('keydown', { key: op.key, bubbles: true, cancelable: true });
          const notCancelled = target.dispatchEvent(down);
          target.dispatchEvent(new win.KeyboardEvent('keypress', { key: op.key, bubbles: true, cancelable: true }));
          target.dispatchEvent(new win.KeyboardEvent('keyup', { key: op.key, bubbles: true, cancelable: true }));
          if (notCancelled && op.key === 'Enter' && 'form' in target) {
            const form = (target as HTMLInputElement).form;
            form?.requestSubmit?.();
          }
        }
        return undefined;
      }

      case 'scroll': {
        if (op.domRefId) {
          const el = this.lookupElement(op.domRefId);
          if (op.direction === 'bottom') {
            el.scrollTop = el.scrollHeight;
          } else if (op.direction === 'down') {
            el.scrollTop += Math.max(el.clientHeight || 600, 300);
          } else {
            el.scrollTop -= Math.max(el.clientHeight || 600, 300);
          }
          return undefined;
        }
        const win = this.doc.defaultView;
        if (win) {
          if (op.direction === 'bottom') {
            win.scrollTo(0, this.doc.documentElement?.scrollHeight ?? 0);
          } else if (op.direction === 'down') {
            win.scrollBy(0, Math.max(win.innerHeight || 600, 300));
          } else {
            win.scrollBy(0, -Math.max(win.innerHeight || 600, 300));
          }
        }
        return undefined;
      }

      case 'pageInfo':
        return {
          url: this.getHref(),
          title: this.doc.title ?? '',
          status: 200,
        };

      case 'pageText': {
        const joined = this.validateScopeSelectors(op.scope);
        return this.prunedPageText(op.scope, joined);
      }

      case 'wait': {
        const timeoutMs = op.timeoutMs ?? 30_000;
        if (op.ms !== undefined) {
          await new Promise((r) => setTimeout(r, op.ms));
          this.assertOrigin(op.boundOrigin);
        } else if (op.url !== undefined) {
          const deadline = Date.now() + timeoutMs;
          let matched = false;
          while (true) {
            this.assertOrigin(op.boundOrigin);
            if (this.getHref().includes(op.url)) {
              matched = true;
              break;
            }
            const remaining = deadline - Date.now();
            if (remaining <= 0) break;
            await new Promise((r) => setTimeout(r, Math.min(100, remaining)));
          }
          if (!matched) {
            throw new Error(`timed out after ${timeoutMs} ms waiting for URL "${op.url}"`);
          }
        } else if (op.text !== undefined) {
          const joined = this.validateScopeSelectors(op.scope);
          const deadline = Date.now() + timeoutMs;
          let matched = false;
          while (true) {
            this.assertOrigin(op.boundOrigin);
            if (this.fullPrunedPageText(op.scope, joined).includes(op.text)) {
              matched = true;
              break;
            }
            const remaining = deadline - Date.now();
            if (remaining <= 0) break;
            await new Promise((r) => setTimeout(r, Math.min(100, remaining)));
          }
          if (!matched) {
            throw new Error(`timed out after ${timeoutMs} ms waiting for text "${op.text}"`);
          }
        }
        return {
          url: this.getHref(),
          title: this.doc.title ?? '',
          status: 200,
        };
      }

      default:
        throw new Error(`unsupported content-script RPC method: ${(op as { method: string }).method}`);
    }
  }
}
