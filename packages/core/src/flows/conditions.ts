import { resolveFirst, resolveListElements } from '../extract';
import type { ElementRef, Session } from '../ports';
import type { AttrConditionOp, Condition, CountConditionOp, Recipe, StringConditionOp, Target } from '../recipe/schema';
import { listByName } from '../recipe/tables';
import { interpolateSelectors } from '../template';
import { lookupLoopElement, mergedVars, type ExecScope, type ResolvedList } from './scope';

export interface EvaluateConditionOptions {
  scope?: ExecScope;
  vars?: Readonly<Record<string, string>>;
  listCache?: Map<string, ResolvedList>;
  frameTimeoutMs?: number;
}

function matchStringOp(actual: string, op: StringConditionOp, expected: string): boolean {
  switch (op) {
    case 'equals':
      return actual === expected;
    case 'not-equals':
      return actual !== expected;
    case 'contains':
      return actual.includes(expected);
    case 'not-contains':
      return !actual.includes(expected);
    case 'matches':
      try {
        return new RegExp(expected).test(actual);
      } catch {
        return false;
      }
  }
}

function matchCountOp(actual: number, op: CountConditionOp, expected: number): boolean {
  switch (op) {
    case 'eq':
      return actual === expected;
    case 'ne':
      return actual !== expected;
    case 'gt':
      return actual > expected;
    case 'gte':
      return actual >= expected;
    case 'lt':
      return actual < expected;
    case 'lte':
      return actual <= expected;
  }
}

async function resolveTargetRefs(
  session: Session,
  recipe: Recipe,
  target: Target,
  withinVar: string | undefined,
  opts: EvaluateConditionOptions,
): Promise<ElementRef[]> {
  const effectiveWithin = withinVar ?? target.within;
  let base: ElementRef | undefined;
  if (effectiveWithin !== undefined) {
    const loopRef = lookupLoopElement(opts.scope, effectiveWithin);
    if (!loopRef) return [];
    base = loopRef;
  } else if (target.frame) {
    const frameFound = await resolveFirst(session, target.frame.selectors);
    const root = frameFound
      ? await session.frameRoot(
          frameFound.refs[0]!,
          opts.frameTimeoutMs !== undefined ? { timeoutMs: opts.frameTimeoutMs } : undefined,
        )
      : null;
    if (!root) return [];
    base = root;
  }
  const selectors = interpolateSelectors(target.selectors, recipe.vars, mergedVars(opts.vars, opts.scope));
  const found = await resolveFirst(session, selectors, base);
  return found?.refs ?? [];
}

async function resolveSubjectElement(
  session: Session,
  recipe: Recipe,
  subject: { target?: Target; ref?: string; within?: string },
  opts: EvaluateConditionOptions,
): Promise<ElementRef | null> {
  if (subject.ref !== undefined) {
    return lookupLoopElement(opts.scope, subject.ref) ?? null;
  }
  if (subject.target !== undefined) {
    const refs = await resolveTargetRefs(session, recipe, subject.target, subject.within, opts);
    return refs[0] ?? null;
  }
  return null;
}

async function resolveListOrTargetRefs(
  session: Session,
  recipe: Recipe,
  subject: { list?: string; target?: Target; within?: string },
  opts: EvaluateConditionOptions,
): Promise<ElementRef[]> {
  if (subject.list !== undefined) {
    const listDef = listByName(recipe, subject.list);
    if (!listDef) return [];
    let withinRef: ElementRef | undefined;
    if (subject.within !== undefined) {
      withinRef = lookupLoopElement(opts.scope, subject.within);
      if (!withinRef) return [];
    }
    return resolveListElements(session, recipe, listDef, {
      ...(withinRef ? { within: withinRef } : {}),
      ...(opts.listCache ? { listCache: opts.listCache } : {}),
      ...(opts.frameTimeoutMs !== undefined ? { frameTimeoutMs: opts.frameTimeoutMs } : {}),
    });
  }
  if (subject.target !== undefined) {
    return resolveTargetRefs(session, recipe, subject.target, subject.within, opts);
  }
  return [];
}

/**
 * Evaluate a `Condition` tree against the live `Session` and active `ExecScope`.
 * Unresolved targets in atomic predicates evaluate to `false` without throwing.
 */
export async function evaluateCondition(
  session: Session,
  recipe: Recipe,
  condition: Condition,
  opts: EvaluateConditionOptions = {},
): Promise<boolean> {
  switch (condition.kind) {
    case 'and': {
      for (const sub of condition.conditions) {
        if (!(await evaluateCondition(session, recipe, sub, opts))) return false;
      }
      return true;
    }
    case 'or': {
      for (const sub of condition.conditions) {
        if (await evaluateCondition(session, recipe, sub, opts)) return true;
      }
      return false;
    }
    case 'not':
      return !(await evaluateCondition(session, recipe, condition.condition, opts));

    case 'exists': {
      if (condition.list !== undefined) {
        const refs = await resolveListOrTargetRefs(session, recipe, condition, opts);
        return refs.length > 0;
      }
      const ref = await resolveSubjectElement(session, recipe, condition, opts);
      return ref !== null;
    }

    case 'visible': {
      const ref = await resolveSubjectElement(session, recipe, condition, opts);
      if (!ref) return false;
      return session.isVisible ? await session.isVisible(ref) : true;
    }

    case 'enabled': {
      const ref = await resolveSubjectElement(session, recipe, condition, opts);
      if (!ref) return false;
      return await session.isEnabled(ref);
    }

    case 'disabled': {
      const ref = await resolveSubjectElement(session, recipe, condition, opts);
      if (!ref) return false;
      return !(await session.isEnabled(ref));
    }

    case 'matches': {
      const ref = await resolveSubjectElement(session, recipe, condition, opts);
      if (!ref) return false;
      return await session.matches(ref, condition.selector);
    }

    case 'text': {
      const ref = await resolveSubjectElement(session, recipe, condition, opts);
      if (!ref) return false;
      const actual = (await session.read(ref, { mode: 'text' })).replace(/\s+/g, ' ').trim();
      return matchStringOp(actual, condition.op, condition.value);
    }

    case 'attr': {
      const ref = await resolveSubjectElement(session, recipe, condition, opts);
      if (!ref) return false;
      const op: AttrConditionOp = condition.op;
      if (op === 'exists') {
        return await session.matches(ref, `[${condition.name}]`);
      }
      const actual = await session.read(ref, { attr: condition.name, mode: 'text' });
      return matchStringOp(actual, op, condition.value ?? '');
    }

    case 'count': {
      const refs = await resolveListOrTargetRefs(session, recipe, condition, opts);
      return matchCountOp(refs.length, condition.op, condition.value);
    }
  }
}
