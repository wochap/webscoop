import type { ActionStep, Recipe, RecipeVar, SelectorCandidate, Step, Target } from '../recipe/schema';
import type { AnnotatedNode } from '../selectors/annotated';
import { fingerprint } from '../selectors/fingerprint';
import { generate } from '../selectors/generate';
import { rank } from '../selectors/rank';
import type { RecordedAgentAction } from './loop';

export class FreezeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FreezeError';
  }
}

/** Generate a flow-unique id for an `agent` step (`agent-1`, `agent-2`, ...). */
export function allocateStepId(steps: readonly Step[], prefix = 'agent'): string {
  const taken = new Set(steps.map((s) => s.id).filter((id): id is string => typeof id === 'string'));
  for (let i = 1; ; i++) {
    const candidate = `${prefix}-${i}`;
    if (!taken.has(candidate)) return candidate;
  }
}

function targetFromNode(node: AnnotatedNode): Target {
  const ranked = rank(generate(node));
  const selectors: SelectorCandidate[] = ranked.map((c) => ({
    strategy: c.strategy,
    value: c.value,
    stability: c.stability,
  }));
  return {
    selectors,
    fingerprint: fingerprint(node),
  };
}

/**
 * Restore a `{var}` placeholder when the agent filled a value that uniquely
 * matches a non-empty resolved non-secret recipe variable. Secret placeholders
 * are already preserved verbatim by `runAgent`.
 */
function restoreVariablePlaceholder(
  value: string,
  recipeVars: readonly RecipeVar[],
  resolvedVars?: Readonly<Record<string, string>>,
): string {
  if (!resolvedVars || value === '') return value;
  const matches: string[] = [];
  for (const v of recipeVars) {
    if (v.secret) continue;
    const resolved = resolvedVars[v.name] ?? v.default;
    if (resolved !== undefined && resolved !== '' && resolved === value) {
      matches.push(v.name);
    }
  }
  return matches.length === 1 ? `{${matches[0]!}}` : value;
}

export interface CompileOptions {
  /** Source `agent` step id to stamp onto `generatedBy`. */
  agentStepId: string;
  /** Source `agent` step (provides `window`, `until`, and download `value`). */
  agentStep: ActionStep;
  /** Recipe variable declarations (for restoring non-secret `{var}` placeholders). */
  recipeVars?: readonly RecipeVar[];
  /** Resolved run variable values (for restoring non-secret `{var}` placeholders). */
  resolvedVars?: Readonly<Record<string, string>>;
}

/**
 * Deterministically compile recorded mutating actions from an `agent` step into
 * regular flow steps with ranked selectors and healing fingerprints.
 * Throws `FreezeError` if the trace contains a `back` action or an action missing
 * its target node.
 */
export function compileAgentActions(trace: readonly RecordedAgentAction[], opts: CompileOptions): Step[] {
  const { agentStepId, agentStep, recipeVars = [], resolvedVars } = opts;
  const steps: Step[] = [];

  for (const entry of trace) {
    if (entry.action === 'scroll') continue;
    if (entry.action === 'back') {
      throw new FreezeError('cannot freeze agent step: the agent used a history "back" action, which has no deterministic flow step');
    }
    if (entry.action === 'wait') {
      steps.push({
        kind: 'wait',
        value: String(entry.ms ?? 0),
        window: agentStep.window,
        optional: false,
        disabled: false,
        generatedBy: agentStepId,
      });
      continue;
    }
    if (entry.action === 'click') {
      if (!entry.node) throw new FreezeError('cannot freeze agent step: recorded click action is missing its target DOM node');
      const isDownload = entry.triggeredDownload === true && agentStep.until === 'download';
      steps.push({
        kind: isDownload ? 'download' : 'click',
        target: targetFromNode(entry.node),
        ...(isDownload && agentStep.value !== undefined ? { value: agentStep.value } : {}),
        window: agentStep.window,
        optional: false,
        disabled: false,
        generatedBy: agentStepId,
      });
      continue;
    }
    if (entry.action === 'fill') {
      if (!entry.node) throw new FreezeError('cannot freeze agent step: recorded fill action is missing its target DOM node');
      const restored = restoreVariablePlaceholder(entry.value ?? '', recipeVars, resolvedVars);
      steps.push({
        kind: 'fill',
        target: targetFromNode(entry.node),
        value: restored,
        window: agentStep.window,
        optional: false,
        disabled: false,
        generatedBy: agentStepId,
      });
      continue;
    }
    if (entry.action === 'press') {
      steps.push({
        kind: 'press',
        ...(entry.node ? { target: targetFromNode(entry.node) } : {}),
        value: entry.value ?? 'Enter',
        window: agentStep.window,
        optional: false,
        disabled: false,
        generatedBy: agentStepId,
      });
    }
  }

  return steps;
}

export interface FreezeResult {
  recipe: Recipe;
  agentStepId: string;
  removedCount: number;
  insertedCount: number;
}

/**
 * Freeze (or re-freeze) an `agent` step in `recipe`:
 * - Ensures the `agent` step has a flow-unique `id` and sets `disabled: true`.
 * - Removes any existing steps in the same flow whose `generatedBy` equals that `id`.
 * - Inserts `compiledSteps` immediately after the `agent` step.
 */
export function freezeAgentStep(recipe: Recipe, flowName: string, stepIndex: number, compiledSteps: readonly Step[]): FreezeResult {
  const flowIdx = recipe.flows.findIndex((f) => f.name === flowName);
  if (flowIdx === -1) throw new FreezeError(`flow "${flowName}" not found`);
  const flow = recipe.flows[flowIdx]!;
  const source = flow.steps[stepIndex];
  if (!source || source.kind !== 'agent') throw new FreezeError(`step ${flowName}:${stepIndex} is not an agent step`);

  const agentStepId = source.id ?? allocateStepId(flow.steps);
  const disabledAgent: Step = { ...source, id: agentStepId, disabled: true };
  const stamped = compiledSteps.map((s) => ({ ...s, generatedBy: agentStepId }));

  const nextSteps: Step[] = [];
  let removedCount = 0;
  for (let i = 0; i < flow.steps.length; i++) {
    const s = flow.steps[i]!;
    if (i === stepIndex) {
      nextSteps.push(disabledAgent, ...stamped);
    } else if (s.generatedBy === agentStepId) {
      removedCount++;
    } else {
      nextSteps.push(s);
    }
  }

  const flows = recipe.flows.map((f, idx) => (idx === flowIdx ? { ...f, steps: nextSteps } : f));
  return { recipe: { ...recipe, flows }, agentStepId, removedCount, insertedCount: stamped.length };
}

export interface UnfreezeResult {
  recipe: Recipe;
  removedCount: number;
}

/**
 * Unfreeze a disabled `agent` step in `recipe`:
 * - Removes all steps in the same flow whose `generatedBy` equals the `agent` step's `id`.
 * - Clears `disabled` (`disabled: false`) on the `agent` step.
 */
export function unfreezeAgentStep(recipe: Recipe, flowName: string, stepIndex: number): UnfreezeResult {
  const flowIdx = recipe.flows.findIndex((f) => f.name === flowName);
  if (flowIdx === -1) throw new FreezeError(`flow "${flowName}" not found`);
  const flow = recipe.flows[flowIdx]!;
  const source = flow.steps[stepIndex];
  if (!source || source.kind !== 'agent') throw new FreezeError(`step ${flowName}:${stepIndex} is not an agent step`);

  const agentStepId = source.id;
  const { disabled: _disabled, ...restSource } = source;
  const enabledAgent: Step = restSource;

  const nextSteps: Step[] = [];
  let removedCount = 0;
  for (let i = 0; i < flow.steps.length; i++) {
    const s = flow.steps[i]!;
    if (i === stepIndex) {
      nextSteps.push(enabledAgent);
    } else if (agentStepId !== undefined && s.generatedBy === agentStepId) {
      removedCount++;
    } else {
      nextSteps.push(s);
    }
  }

  const flows = recipe.flows.map((f, idx) => (idx === flowIdx ? { ...f, steps: nextSteps } : f));
  return { recipe: { ...recipe, flows }, removedCount };
}
