import type { Flow, ListDef, PaginateStep, Pagination, Recipe, RecipeTable, Step } from './schema';
import { DEFAULT_MAX_RETRIES } from './constants';
import { isListBacked } from './tables';

/** Every step in a step tree in depth-first pre-order (parent before children). */
export function walkSteps(steps: readonly Step[]): Step[] {
  const out: Step[] = [];
  const visit = (list: readonly Step[]) => {
    for (const step of list) {
      out.push(step);
      if (step.kind === 'each' || step.kind === 'paginate') {
        visit(step.do);
      } else if (step.kind === 'if') {
        visit(step.then);
        if (step.else) visit(step.else);
      }
    }
  };
  visit(steps);
  return out;
}

/** Recursively transform every step in a step tree. */
export function mapSteps(steps: readonly Step[], fn: (step: Step) => Step): Step[] {
  return steps.map((step) => {
    let next: Step = step;
    if (step.kind === 'each') {
      next = { ...step, do: mapSteps(step.do, fn) };
    } else if (step.kind === 'paginate') {
      next = { ...step, do: mapSteps(step.do, fn) };
    } else if (step.kind === 'if') {
      next = {
        ...step,
        then: mapSteps(step.then, fn),
        ...(step.else ? { else: mapSteps(step.else, fn) } : {}),
      };
    }
    return fn(next);
  });
}

/** The first paginate step in the recipe's step tree, or null when the recipe extracts one page. */
export function paginateOf(recipe: Pick<Recipe, 'steps'>): PaginateStep | null {
  for (const step of walkSteps(recipe.steps)) {
    if (step.kind === 'paginate') return step;
  }
  return null;
}

/** Convert a `PaginateStep` into the `Pagination` settings shape used by pagination strategies. */
export function paginationFromStep(step: PaginateStep): Pagination {
  return {
    kind: step.mode,
    ...(step.target !== undefined ? { target: step.target } : {}),
    ...(step.param !== undefined ? { param: step.param } : {}),
    limit: step.limit,
    stopRules: step.stopRules,
    delayMs: step.delayMs,
    ...(step.timeoutMs !== undefined ? { timeoutMs: step.timeoutMs } : {}),
  };
}

/** The pagination settings the strategies and stop rules use; kind `none` without a paginate step. */
export function paginationOf(recipe: Pick<Recipe, 'steps'>): Pagination {
  const step = paginateOf(recipe);
  if (!step) return { kind: 'none', limit: 1, stopRules: [], delayMs: 0 };
  return paginationFromStep(step);
}

/** The recipe with its first paginate step replaced; a recipe without one is returned as is. */
export function withPaginate(recipe: Recipe, update: (step: PaginateStep) => PaginateStep): Recipe {
  if (!paginateOf(recipe)) return recipe;
  let updated = false;
  return {
    ...recipe,
    steps: mapSteps(recipe.steps, (step) => {
      if (!updated && step.kind === 'paginate') {
        updated = true;
        return update(step);
      }
      return step;
    }),
  };
}

export interface DrivingTarget {
  kind: 'list' | 'table';
  name: string;
}

/**
 * Resolve the driving list or table of a `paginate` step:
 * explicit `driving` (matching a declared `list` or `table`), else the first list-backed
 * `extract` table or named-list `each` step found in `do`.
 */
export function drivingTarget(
  step: Pick<PaginateStep, 'driving' | 'do'>,
  lists: readonly Pick<ListDef, 'name'>[],
  tables: readonly Pick<RecipeTable, 'name' | 'item' | 'list'>[],
): DrivingTarget | null {
  if (step.driving !== undefined) {
    if (lists.some((l) => l.name === step.driving)) return { kind: 'list', name: step.driving };
    if (tables.some((t) => t.name === step.driving)) return { kind: 'table', name: step.driving };
    return null;
  }
  for (const inner of walkSteps(step.do)) {
    if (inner.disabled) continue;
    if (inner.kind === 'extract') {
      const table = tables.find((t) => t.name === inner.table);
      if (table && isListBacked(table)) return { kind: 'table', name: inner.table };
    } else if (inner.kind === 'each' && inner.list !== undefined) {
      if (lists.some((l) => l.name === inner.list)) return { kind: 'list', name: inner.list };
    }
  }
  return null;
}

/** Backwards-friendly helper returning the driving table name when driven by a table, else null. */
export function drivingTable(
  step: Pick<PaginateStep, 'driving' | 'do'>,
  tables: readonly Pick<RecipeTable, 'name' | 'item' | 'list'>[],
): string | null {
  const target = drivingTarget(step, [], tables);
  return target?.kind === 'table' ? target.name : null;
}

export const isReactive = (flow: Pick<Flow, 'trigger'>): boolean => flow.trigger !== undefined;

/** Times a reactive flow may fire between two successful extractions. */
export const maxRetriesOf = (flow: Pick<Flow, 'maxRetries'>): number => flow.maxRetries ?? DEFAULT_MAX_RETRIES;

/**
 * Default top-level steps for a recorder draft: calls to reusable flows in list order,
 * then each table once; a paginate step wraps the driving table's extract and every table after it.
 */
export function defaultSteps(
  flows: readonly Pick<Flow, 'name' | 'trigger'>[],
  tables: readonly string[],
  paginate: Omit<PaginateStep, 'kind' | 'do'> | null,
): Step[] {
  const calls: Step[] = flows.filter((f) => !isReactive(f)).map((f) => ({ kind: 'call', flow: f.name }));
  if (!paginate) return [...calls, ...tables.map((t): Step => ({ kind: 'extract', table: t }))];
  const start = paginate.driving !== undefined && tables.includes(paginate.driving) ? tables.indexOf(paginate.driving) : 0;
  const before: Step[] = tables.slice(0, start).map((t) => ({ kind: 'extract', table: t }));
  const inner: Step[] = tables.slice(start).map((t) => ({ kind: 'extract', table: t }));
  if (inner.length === 0) return [...calls, ...before];
  return [...calls, ...before, { kind: 'paginate', ...paginate, do: inner }];
}
