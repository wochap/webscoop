import type { ElementRef } from '../ports';
import type { SelectorCandidate } from '../recipe/schema';

/** Runtime execution scope threaded through the unified step tree. */
export interface ExecScope {
  /** Active loop element bindings: loop var name without `$` (e.g. `"company"`) -> ElementRef. */
  readonly elements: ReadonlyMap<string, ElementRef>;
  /** Active loop 0-based index bindings: index name (e.g. `"ci"`) -> stringified integer (`"0"`). */
  readonly indices: ReadonlyMap<string, string>;
  /** When inside a growing `paginate` (`scroll`/`more`), the `driving` list name and starting index for this page. */
  readonly drivingCursor?: { readonly list: string; readonly fromIndex: number };
  /** Active `call` stack of flow names for runtime cycle/depth protection. */
  readonly flowStack: readonly string[];
  /** Re-resolve active loop element bindings after a mutating action re-renders the DOM. */
  readonly refresh?: () => Promise<ExecScope>;
}

export const EMPTY_EXEC_SCOPE: ExecScope = {
  elements: new Map(),
  indices: new Map(),
  flowStack: [],
};

/** Settled selectors for a top-level named `list`, shared across `each`, `if`, and `tables` in a run. */
export interface ResolvedList {
  selectors: SelectorCandidate[];
  within?: SelectorCandidate[] | null;
  frame?: SelectorCandidate[];
}

/** Look up a `$var` reference (with or without leading `$`) in `scope.elements`. */
export function lookupLoopElement(scope: ExecScope | undefined, ref: string | undefined): ElementRef | undefined {
  if (!scope || !ref) return undefined;
  const name = ref.startsWith('$') ? ref.slice(1) : ref;
  return scope.elements.get(name);
}

/** Merge recipe vars and active loop indices for template interpolation. */
export function mergedVars(
  vars: Readonly<Record<string, string>> | undefined,
  scope: ExecScope | undefined,
): Record<string, string> {
  if (!scope || scope.indices.size === 0) return vars ? { ...vars } : {};
  const out: Record<string, string> = vars ? { ...vars } : {};
  for (const [k, v] of scope.indices) out[k] = v;
  return out;
}

/** Return a child scope with an additional loop element and optional index binding. */
export function withLoopBinding(
  scope: ExecScope,
  as: string,
  ref: ElementRef,
  indexName?: string,
  indexValue?: number,
): ExecScope {
  const elements = new Map(scope.elements);
  elements.set(as, ref);
  const indices = new Map(scope.indices);
  if (indexName !== undefined && indexValue !== undefined) {
    indices.set(indexName, String(indexValue));
  }
  return {
    ...scope,
    elements,
    indices,
  };
}
