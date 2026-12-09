import type { Condition, ListDef, SelectorCandidate, Step, StepKind } from '../recipe/schema';
import type {
  Draft,
  DraftCondition,
  DraftItem,
  DraftList,
  DraftSelectorTarget,
  DraftStep,
  DraftStepTarget,
  FrameTarget,
  ProtocolCandidate,
  StepBranch,
  StepPath,
  StepPathSegment,
} from './protocol';

function bare(candidate: ProtocolCandidate): SelectorCandidate {
  return { strategy: candidate.strategy, value: candidate.value, stability: candidate.stability };
}

function recipeFrame(frame: FrameTarget) {
  return { selectors: frame.selectors.map(bare), ...(frame.fingerprint ? { fingerprint: frame.fingerprint } : {}) };
}

function draftFrame(frame: { selectors: SelectorCandidate[]; fingerprint?: DraftItem['fingerprint'] }): FrameTarget {
  return { selectors: frame.selectors.map(bare), ...(frame.fingerprint ? { fingerprint: frame.fingerprint } : {}) };
}

export function recipeSelectorTarget(target: DraftSelectorTarget) {
  return {
    selectors: target.selectors.map(bare),
    ...(target.fingerprint ? { fingerprint: target.fingerprint } : {}),
    ...(target.frame ? { frame: recipeFrame(target.frame) } : {}),
    ...(target.within ? { within: target.within } : {}),
  };
}

export function draftSelectorTarget(target: {
  selectors: SelectorCandidate[];
  fingerprint?: DraftItem['fingerprint'];
  frame?: { selectors: SelectorCandidate[]; fingerprint?: DraftItem['fingerprint'] };
  within?: string;
}): DraftSelectorTarget {
  return {
    selectors: target.selectors.map(bare),
    ...(target.fingerprint ? { fingerprint: target.fingerprint } : {}),
    ...(target.frame ? { frame: draftFrame(target.frame) } : {}),
    ...(target.within ? { within: target.within } : {}),
  };
}

export function isDraftRefTarget(target: DraftStepTarget | undefined): target is { ref: string } {
  return Boolean(target && 'ref' in target);
}

export function isDraftSelectorTarget(target: DraftStepTarget | undefined): target is DraftSelectorTarget {
  return Boolean(target && 'selectors' in target);
}

export function recipeCondition(c: DraftCondition): Condition {
  switch (c.kind) {
    case 'and':
      return { kind: 'and', conditions: c.conditions.map(recipeCondition) };
    case 'or':
      return { kind: 'or', conditions: c.conditions.map(recipeCondition) };
    case 'not':
      return { kind: 'not', condition: recipeCondition(c.condition) };
    case 'exists':
      return {
        kind: 'exists',
        ...(c.target ? { target: recipeSelectorTarget(c.target) } : {}),
        ...(c.list ? { list: c.list } : {}),
        ...(c.ref ? { ref: c.ref } : {}),
        ...(c.within ? { within: c.within } : {}),
      };
    case 'visible':
    case 'enabled':
    case 'disabled':
      return {
        kind: c.kind,
        ...(c.target ? { target: recipeSelectorTarget(c.target) } : {}),
        ...(c.ref ? { ref: c.ref } : {}),
        ...(c.within ? { within: c.within } : {}),
      };
    case 'matches':
      return {
        kind: 'matches',
        ...(c.target ? { target: recipeSelectorTarget(c.target) } : {}),
        ...(c.ref ? { ref: c.ref } : {}),
        ...(c.within ? { within: c.within } : {}),
        selector: c.selector,
      };
    case 'text':
      return {
        kind: 'text',
        ...(c.target ? { target: recipeSelectorTarget(c.target) } : {}),
        ...(c.ref ? { ref: c.ref } : {}),
        ...(c.within ? { within: c.within } : {}),
        op: c.op,
        value: c.value,
      };
    case 'attr':
      return {
        kind: 'attr',
        ...(c.target ? { target: recipeSelectorTarget(c.target) } : {}),
        ...(c.ref ? { ref: c.ref } : {}),
        ...(c.within ? { within: c.within } : {}),
        name: c.name,
        op: c.op,
        ...(c.value !== undefined ? { value: c.value } : {}),
      };
    case 'count':
      return {
        kind: 'count',
        ...(c.list ? { list: c.list } : {}),
        ...(c.target ? { target: recipeSelectorTarget(c.target) } : {}),
        ...(c.within ? { within: c.within } : {}),
        op: c.op,
        value: c.value,
      };
  }
}

export function draftCondition(c: Condition): DraftCondition {
  switch (c.kind) {
    case 'and':
      return { kind: 'and', conditions: c.conditions.map(draftCondition) };
    case 'or':
      return { kind: 'or', conditions: c.conditions.map(draftCondition) };
    case 'not':
      return { kind: 'not', condition: draftCondition(c.condition) };
    case 'exists':
      return {
        kind: 'exists',
        ...(c.target ? { target: draftSelectorTarget(c.target) } : {}),
        ...(c.list ? { list: c.list } : {}),
        ...(c.ref ? { ref: c.ref } : {}),
        ...(c.within ? { within: c.within } : {}),
      };
    case 'visible':
    case 'enabled':
    case 'disabled':
      return {
        kind: c.kind,
        ...(c.target ? { target: draftSelectorTarget(c.target) } : {}),
        ...(c.ref ? { ref: c.ref } : {}),
        ...(c.within ? { within: c.within } : {}),
      };
    case 'matches':
      return {
        kind: 'matches',
        ...(c.target ? { target: draftSelectorTarget(c.target) } : {}),
        ...(c.ref ? { ref: c.ref } : {}),
        ...(c.within ? { within: c.within } : {}),
        selector: c.selector,
      };
    case 'text':
      return {
        kind: 'text',
        ...(c.target ? { target: draftSelectorTarget(c.target) } : {}),
        ...(c.ref ? { ref: c.ref } : {}),
        ...(c.within ? { within: c.within } : {}),
        op: c.op,
        value: c.value,
      };
    case 'attr':
      return {
        kind: 'attr',
        ...(c.target ? { target: draftSelectorTarget(c.target) } : {}),
        ...(c.ref ? { ref: c.ref } : {}),
        ...(c.within ? { within: c.within } : {}),
        name: c.name,
        op: c.op,
        ...(c.value !== undefined ? { value: c.value } : {}),
      };
    case 'count':
      return {
        kind: 'count',
        ...(c.list ? { list: c.list } : {}),
        ...(c.target ? { target: draftSelectorTarget(c.target) } : {}),
        ...(c.within ? { within: c.within } : {}),
        op: c.op,
        value: c.value,
      };
  }
}

export function draftListToRecipeList(list: DraftList): ListDef {
  return {
    name: list.name,
    selectors: list.selectors.map(bare),
    ...(list.within && list.within.length > 0 ? { within: list.within.map(bare) } : {}),
    ...(list.within && list.withinFingerprint ? { withinFingerprint: list.withinFingerprint } : {}),
    ...(list.exclude.length > 0 ? { exclude: list.exclude.map(bare) } : {}),
    ...(list.frame ? { frame: recipeFrame(list.frame) } : {}),
    ...(list.fingerprint ? { fingerprint: list.fingerprint } : {}),
  };
}

export function recipeListToDraftList(list: ListDef): DraftList {
  return {
    name: list.name,
    selectors: list.selectors.map(bare),
    ...(list.within ? { within: list.within.map(bare), withinCount: null } : {}),
    ...(list.withinFingerprint ? { withinFingerprint: list.withinFingerprint } : {}),
    exclude: (list.exclude ?? []).map(bare),
    ...(list.frame ? { frame: draftFrame(list.frame) } : {}),
    ...(list.fingerprint ? { fingerprint: list.fingerprint } : {}),
    count: null,
    total: null,
  };
}

export function draftStepToRecipeStep(s: DraftStep): Step {
  const meta = {
    ...(s.id ? { id: s.id } : {}),
    ...(s.disabled ? { disabled: true } : {}),
    ...(s.generatedBy ? { generatedBy: s.generatedBy } : {}),
    ...(s.label ? { label: s.label } : {}),
  };
  if (s.kind === 'extract') {
    return { kind: 'extract', table: s.table ?? '', ...meta };
  }
  if (s.kind === 'call') {
    return { kind: 'call', flow: s.flow ?? '', ...meta };
  }
  if (s.kind === 'each') {
    return {
      kind: 'each',
      ...(s.list ? { list: s.list } : {}),
      ...(s.item
        ? {
            item: {
              selectors: s.item.selectors.map(bare),
              ...(s.item.within && s.item.within.length > 0 ? { within: s.item.within.map(bare) } : {}),
              ...(s.item.within && s.item.withinFingerprint ? { withinFingerprint: s.item.withinFingerprint } : {}),
              exclude: s.item.exclude.map(bare),
              ...(s.item.fingerprint ? { fingerprint: s.item.fingerprint } : {}),
            },
          }
        : {}),
      ...(s.within ? { within: s.within } : {}),
      as: s.as ?? 'item_el',
      ...(s.index ? { index: s.index } : {}),
      optional: s.optional ?? false,
      do: (s.do ?? []).map(draftStepToRecipeStep),
      ...meta,
    };
  }
  if (s.kind === 'if') {
    return {
      kind: 'if',
      condition: s.condition ? recipeCondition(s.condition) : { kind: 'exists', target: { selectors: [{ strategy: 'css', value: 'body', stability: 'fragile' }] } },
      then: (s.then ?? []).map(draftStepToRecipeStep),
      ...(s.else !== undefined ? { else: s.else.map(draftStepToRecipeStep) } : {}),
      ...meta,
    };
  }
  if (s.kind === 'paginate') {
    return {
      kind: 'paginate',
      mode: s.mode ?? 'next',
      ...(isDraftSelectorTarget(s.target) ? { target: recipeSelectorTarget(s.target) } : {}),
      ...(s.param ? { param: s.param } : {}),
      limit: s.limit ?? 1,
      stopRules: s.stopRules ?? [],
      delayMs: s.delayMs ?? 0,
      ...(s.timeoutMs !== undefined ? { timeoutMs: s.timeoutMs } : {}),
      ...(s.driving ? { driving: s.driving } : {}),
      do: (s.do ?? []).map(draftStepToRecipeStep),
      ...meta,
    };
  }
  return {
    kind: s.kind,
    ...(s.target ? { target: isDraftRefTarget(s.target) ? { ref: s.target.ref } : recipeSelectorTarget(s.target) } : {}),
    ...(s.value !== undefined ? { value: s.value } : {}),
    ...(s.until ? { until: s.until } : {}),
    ...(s.timeoutMs !== undefined ? { timeoutMs: s.timeoutMs } : {}),
    ...(s.goal !== undefined ? { goal: s.goal } : {}),
    ...(s.llm ? { llm: s.llm } : {}),
    ...(s.maxTurns !== undefined ? { maxTurns: s.maxTurns } : {}),
    ...(s.kind === 'agent' && s.scope === 'site' ? { scope: s.scope } : {}),
    ...(s.kind === 'agent' && s.submit && s.submit !== 'ask' ? { submit: s.submit } : {}),
    ...(s.window === 'popup' ? { window: s.window } : {}),
    ...(s.optional ? { optional: true } : {}),
    ...(s.kind === 'fill' && s.pickOption ? { pickOption: true } : {}),
    ...meta,
  } as Step;
}

export function recipeStepToDraftStep(s: Step): DraftStep {
  const meta = {
    ...(s.id ? { id: s.id } : {}),
    ...(s.disabled ? { disabled: true } : {}),
    ...(s.generatedBy ? { generatedBy: s.generatedBy } : {}),
    ...(s.label ? { label: s.label } : {}),
  };
  if (s.kind === 'extract') {
    return { kind: 'extract', table: s.table, window: 'same', optional: false, count: null, ...meta };
  }
  if (s.kind === 'call') {
    return { kind: 'call', flow: s.flow, window: 'same', optional: false, count: null, ...meta };
  }
  if (s.kind === 'each') {
    return {
      kind: 'each',
      ...(s.list ? { list: s.list } : {}),
      ...(s.item
        ? {
            item: {
              selectors: s.item.selectors.map(bare),
              ...(s.item.within ? { within: s.item.within.map(bare), withinCount: null } : {}),
              ...(s.item.withinFingerprint ? { withinFingerprint: s.item.withinFingerprint } : {}),
              exclude: (s.item.exclude ?? []).map(bare),
              ...(s.item.fingerprint ? { fingerprint: s.item.fingerprint } : {}),
              count: null,
              total: null,
            },
          }
        : {}),
      ...(s.within ? { within: s.within } : {}),
      as: s.as,
      ...(s.index ? { index: s.index } : {}),
      optional: s.optional ?? false,
      do: s.do.map(recipeStepToDraftStep),
      window: 'same',
      count: null,
      ...meta,
    };
  }
  if (s.kind === 'if') {
    return {
      kind: 'if',
      condition: draftCondition(s.condition),
      then: s.then.map(recipeStepToDraftStep),
      ...(s.else !== undefined ? { else: s.else.map(recipeStepToDraftStep) } : {}),
      window: 'same',
      optional: false,
      count: null,
      ...meta,
    };
  }
  if (s.kind === 'paginate') {
    return {
      kind: 'paginate',
      mode: s.mode,
      ...(s.target ? { target: draftSelectorTarget(s.target) } : {}),
      ...(s.param ? { param: s.param } : {}),
      limit: s.limit,
      stopRules: [...s.stopRules],
      delayMs: s.delayMs,
      ...(s.timeoutMs !== undefined ? { timeoutMs: s.timeoutMs } : {}),
      ...(s.driving ? { driving: s.driving } : {}),
      do: s.do.map(recipeStepToDraftStep),
      window: 'same',
      optional: false,
      count: null,
      ...meta,
    };
  }
  return {
    kind: s.kind,
    ...(s.target ? { target: 'ref' in s.target ? { ref: s.target.ref } : draftSelectorTarget(s.target) } : {}),
    ...(s.value !== undefined ? { value: s.value } : {}),
    ...(s.until ? { until: s.until } : {}),
    ...(s.timeoutMs !== undefined ? { timeoutMs: s.timeoutMs } : {}),
    ...(s.goal !== undefined ? { goal: s.goal } : {}),
    ...(s.llm ? { llm: s.llm } : {}),
    ...(s.maxTurns !== undefined ? { maxTurns: s.maxTurns } : {}),
    ...(s.scope === 'site' ? { scope: s.scope } : {}),
    ...(s.submit && s.submit !== 'ask' ? { submit: s.submit } : {}),
    window: s.window,
    optional: s.optional,
    ...(s.pickOption ? { pickOption: true } : {}),
    count: null,
    ...meta,
  };
}

/** Look up a step by `StepPath` (e.g. `[0, 'do', 2, 'then', 0]`). */
export function stepAtPath(steps: readonly DraftStep[], path: readonly StepPathSegment[]): DraftStep | undefined {
  if (path.length === 0 || typeof path[0] !== 'number') return undefined;
  let current: DraftStep | undefined = steps[path[0]];
  for (let i = 1; i < path.length; i += 2) {
    if (!current) return undefined;
    const branch = path[i];
    const idx = path[i + 1];
    if (typeof branch !== 'string' || typeof idx !== 'number') return undefined;
    const list = branch === 'do' ? current.do : branch === 'then' ? current.then : current.else;
    current = list?.[idx];
  }
  return current;
}

/** Update the step at `path` immutably. */
export function updateStepAt(steps: readonly DraftStep[], path: readonly StepPathSegment[], updater: (step: DraftStep) => DraftStep): DraftStep[] {
  if (path.length === 0 || typeof path[0] !== 'number') return [...steps];
  const idx = path[0];
  if (idx < 0 || idx >= steps.length) return [...steps];
  if (path.length === 1) {
    return steps.map((s, i) => (i === idx ? updater(s) : s));
  }
  const branch = path[1] as StepBranch;
  const rest = path.slice(2);
  return steps.map((s, i) => {
    if (i !== idx) return s;
    const children = (branch === 'do' ? s.do : branch === 'then' ? s.then : s.else) ?? [];
    return { ...s, [branch]: updateStepAt(children, rest, updater) };
  });
}

/** Insert a step at `at` (defaults to end) inside `parentPath` + `branch` (or top-level when `parentPath` is empty). */
export function insertStepAt(
  steps: readonly DraftStep[],
  parentPath: readonly StepPathSegment[],
  branch: StepBranch | undefined,
  at: number | undefined,
  step: DraftStep,
): DraftStep[] {
  if (parentPath.length === 0) {
    const out = [...steps];
    const pos = at === undefined ? out.length : Math.max(0, Math.min(at, out.length));
    out.splice(pos, 0, step);
    return out;
  }
  const targetBranch: StepBranch = branch ?? 'do';
  return updateStepAt(steps, parentPath, (parent) => {
    const children = [...((targetBranch === 'do' ? parent.do : targetBranch === 'then' ? parent.then : parent.else) ?? [])];
    const pos = at === undefined ? children.length : Math.max(0, Math.min(at, children.length));
    children.splice(pos, 0, step);
    return { ...parent, [targetBranch]: children };
  });
}

/** Remove the step at `path` immutably. */
export function removeStepAt(steps: readonly DraftStep[], path: readonly StepPathSegment[]): DraftStep[] {
  if (path.length === 0 || typeof path[0] !== 'number') return [...steps];
  const idx = path[0];
  if (idx < 0 || idx >= steps.length) return [...steps];
  if (path.length === 1) {
    return steps.filter((_, i) => i !== idx);
  }
  const branch = path[1] as StepBranch;
  const rest = path.slice(2);
  return steps.map((s, i) => {
    if (i !== idx) return s;
    const children = (branch === 'do' ? s.do : branch === 'then' ? s.then : s.else) ?? [];
    return { ...s, [branch]: removeStepAt(children, rest) };
  });
}

function isPrefixPath(prefix: readonly StepPathSegment[], target: readonly StepPathSegment[]): boolean {
  if (prefix.length > target.length) return false;
  return prefix.every((seg, i) => target[i] === seg);
}

/**
 * Move a step from `from` to `(toParentPath, toBranch, toIndex)`.
 * Refuses moving a step into itself or one of its own descendants.
 */
export function moveStepAt(
  steps: readonly DraftStep[],
  from: readonly StepPathSegment[],
  toParentPath: readonly StepPathSegment[],
  toBranch: StepBranch | undefined,
  toIndex: number,
): DraftStep[] {
  const step = stepAtPath(steps, from);
  if (!step) return [...steps];
  if (isPrefixPath(from, toParentPath)) return [...steps];

  // Adjust target path/index if removing `from` shifts a sibling index along `toParentPath` or at the destination.
  const fromParent = from.length > 1 ? from.slice(0, -2) : [];
  const fromBranch = from.length > 1 ? (from[from.length - 2] as StepBranch) : undefined;
  const fromIdx = from[from.length - 1] as number;

  const adjustedParent = [...toParentPath];
  if (fromParent.length < adjustedParent.length && isPrefixPath(fromParent, adjustedParent)) {
    const branchPos = fromParent.length;
    if (fromBranch === undefined || adjustedParent[branchPos] === fromBranch) {
      const idxPos = fromBranch === undefined ? branchPos : branchPos + 1;
      const seg = adjustedParent[idxPos];
      if (typeof seg === 'number' && seg > fromIdx) {
        adjustedParent[idxPos] = seg - 1;
      }
    }
  }

  let adjustedIndex = toIndex;
  const sameContainer =
    fromParent.length === toParentPath.length &&
    fromParent.every((seg, i) => toParentPath[i] === seg) &&
    fromBranch === (toParentPath.length > 0 ? (toBranch ?? 'do') : undefined);
  if (sameContainer && fromIdx < adjustedIndex) {
    adjustedIndex = Math.max(0, adjustedIndex - 1);
  }

  const without = removeStepAt(steps, from);
  return insertStepAt(without, adjustedParent, toBranch, adjustedIndex, step);
}

export interface EnclosingScope {
  /** Bare loop element variable names (e.g. `['company', 'job']`). */
  elements: string[];
  /** Loop index variable names (e.g. `['ci', 'ji']`). */
  indices: string[];
  /** Enclosing `each` steps in outer-to-inner order. */
  loops: DraftStep[];
}

/** Derive the enclosing `each` loop scope for a step at `path` (or inside a container at `path`). */
export function enclosingScopeAt(steps: readonly DraftStep[], path: readonly StepPathSegment[], includeSelf = false): EnclosingScope {
  const elements: string[] = [];
  const indices: string[] = [];
  const loops: DraftStep[] = [];
  let list: readonly DraftStep[] | undefined = steps;
  for (let i = 0; i < path.length; i += 2) {
    const idx = path[i];
    if (typeof idx !== 'number' || !list) break;
    const step: DraftStep | undefined = list[idx];
    if (!step) break;
    const isLast = i + 1 >= path.length;
    if (step.kind === 'each' && (!isLast || includeSelf)) {
      if (step.as && !elements.includes(step.as)) elements.push(step.as);
      if (step.index && !indices.includes(step.index)) indices.push(step.index);
      loops.push(step);
    }
    if (isLast) break;
    const branch = path[i + 1];
    list = branch === 'do' ? step.do : branch === 'then' ? step.then : step.else;
  }
  return { elements, indices, loops };
}

function collectConditionRefs(c: DraftCondition | undefined, out: Set<string>): void {
  if (!c) return;
  if (c.kind === 'and' || c.kind === 'or') {
    for (const sub of c.conditions) collectConditionRefs(sub, out);
    return;
  }
  if (c.kind === 'not') {
    collectConditionRefs(c.condition, out);
    return;
  }
  if ('ref' in c && c.ref) out.add(c.ref);
  if ('within' in c && c.within) out.add(c.within);
  if ('target' in c && c.target?.within) out.add(c.target.within);
}

/** Return a map of `path.join('.')` -> inline scope error message for any out-of-scope `$var` references. */
export function stepScopeErrors(steps: readonly DraftStep[]): Map<string, string> {
  const errors = new Map<string, string>();
  const walk = (list: readonly DraftStep[], prefix: StepPathSegment[], elements: readonly string[]) => {
    list.forEach((step, idx) => {
      const path = [...prefix, idx];
      const refs = new Set<string>();
      if (isDraftRefTarget(step.target)) refs.add(step.target.ref);
      if (isDraftSelectorTarget(step.target) && step.target.within) refs.add(step.target.within);
      if (step.kind === 'each' && step.within) refs.add(step.within);
      if (step.kind === 'if') collectConditionRefs(step.condition, refs);
      for (const ref of refs) {
        const bareName = ref.startsWith('$') ? ref.slice(1) : ref;
        if (!elements.includes(bareName)) {
          errors.set(path.join('.'), `Out of scope: ${ref} requires an enclosing "each ${ref}" loop`);
          break;
        }
      }
      if (step.kind === 'each') {
        const nextElements = step.as ? [...elements, step.as] : elements;
        if (step.do) walk(step.do, [...path, 'do'], nextElements);
      } else if (step.kind === 'if') {
        if (step.then) walk(step.then, [...path, 'then'], elements);
        if (step.else) walk(step.else, [...path, 'else'], elements);
      } else if (step.kind === 'paginate') {
        if (step.do) walk(step.do, [...path, 'do'], elements);
      }
    });
  };
  walk(steps, [], []);
  return errors;
}

/** Compute the available loop variables and indices for a table by inspecting all `extract` call sites. */
export function tableEnclosingScope(
  draft: Pick<Draft, 'steps' | 'flows'>,
  tableName: string,
): { elements: string[]; indices: string[]; inconsistent: boolean } {
  const sites: { elements: string[]; indices: string[] }[] = [];
  const walk = (list: readonly DraftStep[], elements: string[], indices: string[]) => {
    for (const step of list) {
      if (step.kind === 'extract' && step.table === tableName) {
        sites.push({ elements: [...elements], indices: [...indices] });
      } else if (step.kind === 'each') {
        const nextEl = step.as ? [...elements, step.as] : elements;
        const nextIdx = step.index ? [...indices, step.index] : indices;
        if (step.do) walk(step.do, nextEl, nextIdx);
      } else if (step.kind === 'if') {
        if (step.then) walk(step.then, elements, indices);
        if (step.else) walk(step.else, elements, indices);
      } else if (step.kind === 'paginate') {
        if (step.do) walk(step.do, elements, indices);
      }
    }
  };
  walk(draft.steps ?? [], [], []);
  for (const flow of draft.flows) walk(flow.steps, [], []);
  if (sites.length === 0) return { elements: [], indices: [], inconsistent: false };
  const first = sites[0]!;
  const elements = first.elements.filter((el) => sites.every((s) => s.elements.includes(el)));
  const indices = first.indices.filter((idx) => sites.every((s) => s.indices.includes(idx)));
  const unionElements = new Set(sites.flatMap((s) => s.elements));
  const unionIndices = new Set(sites.flatMap((s) => s.indices));
  const inconsistent = unionElements.size !== elements.length || unionIndices.size !== indices.length;
  return { elements, indices, inconsistent };
}

function countConditionListRefs(c: DraftCondition | undefined, listName: string): number {
  if (!c) return 0;
  if (c.kind === 'and' || c.kind === 'or') return c.conditions.reduce((n, sub) => n + countConditionListRefs(sub, listName), 0);
  if (c.kind === 'not') return countConditionListRefs(c.condition, listName);
  return 'list' in c && c.list === listName ? 1 : 0;
}

/** Count how many steps and tables reference a named list. */
export function listUsageCount(draft: Pick<Draft, 'steps' | 'flows' | 'tables'>, listName: string): number {
  let count = 0;
  const walk = (list: readonly DraftStep[]) => {
    for (const step of list) {
      if (step.kind === 'each') {
        if (step.list === listName) count++;
        if (step.do) walk(step.do);
      } else if (step.kind === 'if') {
        count += countConditionListRefs(step.condition, listName);
        if (step.then) walk(step.then);
        if (step.else) walk(step.else);
      } else if (step.kind === 'paginate') {
        if (step.driving === listName) count++;
        if (step.do) walk(step.do);
      }
    }
  };
  walk(draft.steps ?? []);
  for (const flow of draft.flows) walk(flow.steps);
  for (const table of draft.tables) {
    if (table.list === listName) count++;
  }
  return count;
}

/** Map over every step in a tree immutably (depth-first). */
export function mapSteps(steps: readonly DraftStep[], fn: (step: DraftStep, path: StepPath) => DraftStep, prefix: StepPathSegment[] = []): DraftStep[] {
  return steps.map((step, idx) => {
    const path: StepPath = [...prefix, idx];
    let mapped = fn(step, path);
    if (mapped.kind === 'each' && mapped.do) {
      mapped = { ...mapped, do: mapSteps(mapped.do, fn, [...path, 'do']) };
    } else if (mapped.kind === 'if') {
      mapped = {
        ...mapped,
        ...(mapped.then ? { then: mapSteps(mapped.then, fn, [...path, 'then']) } : {}),
        ...(mapped.else ? { else: mapSteps(mapped.else, fn, [...path, 'else']) } : {}),
      };
    } else if (mapped.kind === 'paginate' && mapped.do) {
      mapped = { ...mapped, do: mapSteps(mapped.do, fn, [...path, 'do']) };
    }
    return mapped;
  });
}

/** Create a sensible default `DraftStep` for the `Add step` menu (`V2`). */
export function defaultStepForKind(kind: StepKind, draft: Pick<Draft, 'tables' | 'flows' | 'lists'>): DraftStep {
  const base = { window: 'same' as const, optional: false, disabled: false, count: null };
  switch (kind) {
    case 'extract':
      return { ...base, kind: 'extract', table: draft.tables[0]?.name ?? 'items' };
    case 'call': {
      const reusable = draft.flows.find((f) => !f.trigger);
      return { ...base, kind: 'call', flow: reusable?.name ?? draft.flows[0]?.name ?? '' };
    }
    case 'each':
      return {
        ...base,
        kind: 'each',
        ...(draft.lists?.[0] ? { list: draft.lists[0].name } : { item: { selectors: [{ strategy: 'css', value: '.item', stability: 'fragile' }], exclude: [], count: null, total: null } }),
        as: 'opt',
        do: [],
      };
    case 'if':
      return {
        ...base,
        kind: 'if',
        condition: draft.lists?.[0]
          ? { kind: 'exists', list: draft.lists[0].name }
          : { kind: 'exists', target: { selectors: [{ strategy: 'css', value: '.target', stability: 'fragile' }] } },
        then: [],
      };
    case 'paginate':
      return {
        ...base,
        kind: 'paginate',
        mode: 'next',
        limit: 5,
        stopRules: [],
        delayMs: 0,
        ...(draft.lists?.[0] ? { driving: draft.lists[0].name } : {}),
        do: [],
      };
    case 'fill':
      return { ...base, kind: 'fill', value: '' };
    case 'press':
      return { ...base, kind: 'press', value: 'Enter' };
    case 'wait':
      return { ...base, kind: 'wait', until: 'appears' };
    case 'await-user':
      return { ...base, kind: 'await-user', until: 'disappears' };
    case 'agent':
      return { ...base, kind: 'agent', goal: '' };
    case 'download':
      return { ...base, kind: 'download' };
    case 'click':
    default:
      return { ...base, kind: 'click' };
  }
}

/** Rename or remove references to a named list across a step tree. */
export function rewriteListRefsInSteps(steps: readonly DraftStep[], oldName: string, newName: string | null): DraftStep[] {
  const rewriteCond = (c: DraftCondition): DraftCondition => {
    if (c.kind === 'and' || c.kind === 'or') return { ...c, conditions: c.conditions.map(rewriteCond) };
    if (c.kind === 'not') return { ...c, condition: rewriteCond(c.condition) };
    if ('list' in c && c.list === oldName) {
      if (newName) return { ...c, list: newName };
      const { list: _, ...rest } = c;
      return rest as DraftCondition;
    }
    return c;
  };
  return mapSteps(steps, (step) => {
    if (step.kind === 'each' && step.list === oldName) {
      if (newName) return { ...step, list: newName };
      const { list: _, ...rest } = step;
      return rest;
    }
    if (step.kind === 'if' && step.condition) {
      return { ...step, condition: rewriteCond(step.condition) };
    }
    if (step.kind === 'paginate' && step.driving === oldName) {
      if (newName) return { ...step, driving: newName };
      const { driving: _, ...rest } = step;
      return rest;
    }
    return step;
  });
}

/** Parse a `$.steps[0].do[1].then[0]` or `$.flows[0].steps[1].do[0]` recipe error path into `{ owner, path }`. */
export function parseStepErrorPath(errorPath: string): { owner: 'main' | number; path: StepPath } | null {
  let owner: 'main' | number;
  let rest: string;
  const mainMatch = /^\$\.steps\[(\d+)\](.*)$/.exec(errorPath);
  const flowMatch = /^\$\.flows\[(\d+)\]\.steps\[(\d+)\](.*)$/.exec(errorPath);
  if (mainMatch) {
    owner = 'main';
    rest = `[${mainMatch[1]}]${mainMatch[2] ?? ''}`;
  } else if (flowMatch) {
    owner = Number(flowMatch[1]);
    rest = `[${flowMatch[2]}]${flowMatch[3] ?? ''}`;
  } else {
    return null;
  }
  const path: StepPath = [];
  const firstIdx = /^\[(\d+)\]/.exec(rest);
  if (!firstIdx) return null;
  path.push(Number(firstIdx[1]));
  let cursor = rest.slice(firstIdx[0].length);
  while (cursor.length > 0) {
    const branchMatch = /^\.(do|then|else)\[(\d+)\]/.exec(cursor);
    if (!branchMatch) break;
    path.push(branchMatch[1] as StepBranch, Number(branchMatch[2]));
    cursor = cursor.slice(branchMatch[0].length);
  }
  return { owner, path };
}
