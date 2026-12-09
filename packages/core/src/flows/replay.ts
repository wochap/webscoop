import { runAgent, type AgentReport, type AgentTurn, type RecordedAgentAction } from '../agent/loop';
import { resolveDocumentTarget, resolveFirst, resolveFrame, type TargetResult } from '../extract';
import type { FrameReport } from '../events';
import { RunFailure } from '../failure';
import { candidatesResolver } from '../healing/ladder';
import type { Promotion } from '../healing/promote';
import { isHealed, type HealOutcome, type HealTarget, type Resolver } from '../healing/types';
import { downloadNameProblem } from '../downloads';
import { FillUnresolvedError, type ElementRef, type FilePort, type FillOptions, type LlmPort, type PageInfo, type SavedDownload, type Session } from '../ports';
import { DEFAULT_MAX_TURNS, isRefTarget, isSelectorTarget, type ActionStep, type AgentSubmit, type Flow, type Recipe, type SelectorCandidate, type Step, type StepKind } from '../recipe/schema';
import { fillText, interpolateSelectors, isParameterizedTarget, templateVariables } from '../template';
import { lookupLoopElement, mergedVars, type ExecScope } from './scope';
import { targetPresent, type RunWindows } from './windows';

/** How long a `wait` step sleeps between looks for its target. */
export const WAIT_POLL_MS = 200;

export type StepOutcome = 'ok' | 'healed' | 'skipped' | 'failed';

/** One step as it ran on one page. */
export interface StepReport {
  /** Name of the flow the step belongs to. */
  flow: string;
  /** Index of the step within its flow. */
  index: number;
  kind: StepKind;
  label?: string;
  /** Page number the step ran on. */
  page: number;
  outcome: StepOutcome;
  /** Which rung resolved the target, or null for a step without one. */
  heal: HealOutcome | null;
  /** Selector the target resolved with, or null when none did or the step has no target. */
  candidate: SelectorCandidate | null;
  /** Why the step was skipped or failed, and why healing rungs declined it. */
  notes?: string[];
  /** How the target's frame resolved, for a target with `frame`. */
  frame?: FrameReport;
  /** The file a `download` step or an `agent` step with `until` `download` saved. */
  download?: { file: string; name: string; url: string; bytes: number };
  /** The turns, end reason, and actions of an `agent` step. */
  agent?: AgentReport;
}

/** Selectors steps settled on, for the target and its frame, keyed by `flow:index`, so later runs of a step skip the ladder. */
export type StepCache = Map<string, { selectors: SelectorCandidate[]; frame?: SelectorCandidate[] }>;

/** What an `await-user` step asks of the runner: hold the user's attention until the condition holds. */
export interface AwaitUserRequest {
  flow: string;
  index: number;
  step: ActionStep;
  /** The window the step acts in, where the banner shows. */
  window: Session;
  /** Shown in the banner, the notification, and the hooks. */
  label: string;
  /** Whether the user is still needed: the condition does not hold yet. */
  stillNeeded(): Promise<boolean>;
}

/** What an `agent` step asks of the runner before an action that would submit: hold the user's attention until they allow it. */
export interface ConfirmSubmitRequest {
  flow: string;
  index: number;
  /** The step's label, or `<flow>:<index>`. */
  label: string;
  /** The step's window, where the banner shows. */
  window: Session;
  /** The action's outline line without its ref, e.g. `button "Place order"`. */
  line: string;
  url: string;
}

export interface FlowContext {
  /** Page number the flow runs on. */
  page: number;
  /** The run's windows; the flow's `same` window is `origin`, its `popup` window the newest popup opened since it started. */
  windows: RunWindows;
  /** Run variable values for `{name}` in step values. */
  vars?: Readonly<Record<string, string>>;
  /** Host files for `path` variables. Default: paths used as given, unchecked. */
  files?: FilePort;
  /** Bound for settling after each action, for `wait` steps, and for a popup to open. */
  timeoutMs: number;
  /** Healing ladder. Default: the stored candidates only. */
  ladder?: readonly Resolver[];
  /** Generate fresh selectors for targets resolved by a later stored candidate too. */
  promote?: boolean;
  /** Called once per healed step target. */
  onHealed?: (promotion: Promotion) => void;
  /** Called once per step with its final report, before a required failure is thrown. */
  onEvent?: (report: StepReport) => void;
  /** Called right before a non-disabled step begins running. */
  onStepStart?: (step: { flow: string; index: number; kind: StepKind; label?: string; goal?: string; maxTurns?: number; summary: string }) => void;
  /** Abort signal to stop the flow cleanly before the next step or turn. */
  signal?: AbortSignal;
  /** Called after an action navigated the main window, with the settled page; returns the page to go on with (guards may move it). */
  onNavigated?: (info: PageInfo) => Promise<PageInfo>;
  /** Called before each step, where reactive flows may fire. */
  checkpoint?: () => Promise<void>;
  /** Holds the user's attention for an `await-user` step. Default: poll the condition until the timeout. */
  awaitUser?: (request: AwaitUserRequest) => Promise<void>;
  cache: StepCache;
  /** Waits for `wait` steps; injectable so an abort ends them. Default: a timer. */
  sleep?: (ms: number) => Promise<void>;
  /** Interval between looks for a `wait` step's target. Default `WAIT_POLL_MS`. */
  pollMs?: number;
  /** Called with each file a `download` step took, before the step's report. */
  onDownloadTaken?: (download: SavedDownload, step: { flow: string; index: number; label?: string }) => void;
  /** The model of an `agent` step, by the step's `llm` entry name. Default: none, so agent steps cannot run. */
  llmFor?: (name?: string) => LlmPort;
  /** The run's submit policy for every `agent` step, over the steps' own `submit`. */
  submitPolicy?: AgentSubmit;
  /** Holds the user's attention until they allow an `agent` step's submit; throws a `RunFailure` on abort or timeout. Default: none, so `ask` stops before the submit. */
  confirmSubmit?: (request: ConfirmSubmitRequest) => Promise<void>;
  /** Called with each turn an `agent` step takes, as it happens. */
  onAgentTurn?: (step: { flow: string; index: number; label?: string }, turn: AgentTurn) => void;
  /** Called once an `agent` step succeeds, with its recorded mutating actions for freezing. */
  onAgentRecorded?: (step: { flow: string; index: number; label?: string }, actions: RecordedAgentAction[]) => void;
  /** Active loop variable and index scope when executing inside `each` loops. */
  scope?: ExecScope;
  /** Optional dotted step path (e.g. `"1.1.2"`) for cache keys and diagnostics. */
  stepPath?: string;
}

export interface FlowResult {
  /** The settled main window page after the last step that acted there, or null when none did. */
  info: PageInfo | null;
  steps: StepReport[];
}

/** The heal target of a step, for the ladder and for promotions. */
export function stepTarget(flow: string, step: ActionStep, index: number): HealTarget | null {
  if (!step.target || !isSelectorTarget(step.target)) return null;
  return {
    kind: 'step',
    flow,
    index,
    step: step.kind,
    optional: step.optional,
    ...(step.label ? { label: step.label } : {}),
    selectors: step.target.selectors,
    ...(step.target.fingerprint ? { fingerprint: step.target.fingerprint } : {}),
  };
}

/** The heal target of a step target's frame, or null when the target is in the top document. */
export function stepFrameTarget(flow: string, step: ActionStep, index: number): (HealTarget & { kind: 'frame' }) | null {
  if (!step.target || !isSelectorTarget(step.target)) return null;
  const frame = step.target.frame;
  if (!frame) return null;
  return {
    kind: 'frame',
    of: 'step',
    flow,
    index,
    ...(step.label ? { label: step.label } : {}),
    selectors: frame.selectors,
    ...(frame.fingerprint ? { fingerprint: frame.fingerprint } : {}),
  };
}

/** Resolve a step's target through the healing ladder against the document or a frame/loop root. */
export async function resolveStepTarget(
  session: Session,
  recipe: Recipe,
  flow: string,
  step: ActionStep,
  index: number,
  opts: { ladder?: readonly Resolver[]; promote?: boolean; within?: ElementRef },
): Promise<TargetResult> {
  const target = stepTarget(flow, step, index);
  if (!target) return { ref: null, selectors: [], outcome: { kind: 'unresolved' }, promotion: null, notes: [] };
  return resolveDocumentTarget(session, recipe, target, opts);
}

const timer = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function abortAwareSleep(base: (ms: number) => Promise<void>, signal?: AbortSignal): (ms: number) => Promise<void> {
  if (!signal) return base;
  return (ms: number) => {
    if (signal.aborted) return Promise.reject(new RunFailure('aborted', 'run was interrupted'));
    return new Promise<void>((resolve, reject) => {
      const onAbort = () => {
        signal.removeEventListener('abort', onAbort);
        reject(new RunFailure('aborted', 'run was interrupted'));
      };
      signal.addEventListener('abort', onAbort, { once: true });
      base(ms).then(
        () => {
          signal.removeEventListener('abort', onAbort);
          resolve();
        },
        (err) => {
          signal.removeEventListener('abort', onAbort);
          reject(err);
        },
      );
    });
  };
}

function stepSummary(step: ActionStep): string {
  if (step.kind === 'agent') return step.goal ?? '';
  let target = '';
  if (step.target) {
    if (isRefTarget(step.target)) target = step.target.ref;
    else if (step.target.selectors[0]) target = `${step.target.selectors[0].strategy}=${step.target.selectors[0].value}`;
  }
  return [step.kind, target, step.value].filter(Boolean).join(' ');
}

/** Short name for logs and failures: the label, else `flow:N`. */
export const stepName = (flow: string, step: Step, index: number) => step.label ?? `${flow}:${index}`;

/** The label an `await-user` step shows the user. */
export const awaitUserLabel = (flow: string, step: Step, index: number) => step.label ?? `${flow} step ${index + 1}`;

/**
 * Whether an `await-user` condition holds: the target resolves (`appears`) or
 * resolves nowhere (`disappears`), looked for in every open window of the run,
 * so a login popup can wait for the button of the main window to go away.
 */
export async function awaitUserHolds(
  windows: RunWindows,
  step: ActionStep,
  recipe?: Recipe,
  vars?: Readonly<Record<string, string>>,
): Promise<boolean> {
  const target = step.target!;
  if (!isSelectorTarget(target)) return true;
  const resolvedTarget = recipe && isParameterizedTarget(target.selectors)
    ? { ...target, selectors: interpolateSelectors(target.selectors, recipe.vars, vars) }
    : target;
  let present = false;
  for (const window of windows.open()) {
    if (await targetPresent(window, resolvedTarget)) {
      present = true;
      break;
    }
  }
  return step.until === 'disappears' ? !present : present;
}

export interface ActionStepExecution {
  info: PageInfo | null;
  report: StepReport;
}

/**
 * Execute a single action step (`click`, `fill`, `press`, `wait`, `await-user`, `download`, `agent`),
 * resolving `$var` direct targets, `within: "$var"` scoped targets, and `{index}` variable interpolation.
 */
export async function executeActionStep(
  recipe: Recipe,
  flowName: string,
  step: ActionStep,
  index: number,
  origin: Session,
  ctx: FlowContext,
  mark: number,
): Promise<ActionStepExecution> {
  const sleep = abortAwareSleep(ctx.sleep ?? timer, ctx.signal);
  const checkAborted = () => {
    if (ctx.signal?.aborted) throw new RunFailure('aborted', 'run was interrupted');
  };
  const effectiveVars = mergedVars(ctx.vars, ctx.scope);
  const stepLabelId = ctx.stepPath ?? `${index}`;
  let info: PageInfo | null = null;
  let finalReport!: StepReport;

  checkAborted();
  const base = { flow: flowName, index, kind: step.kind, ...(step.label ? { label: step.label } : {}), page: ctx.page };
  const finish = (report: StepReport): StepReport => {
    finalReport = report;
    ctx.onEvent?.(report);
    return report;
  };
  if (step.disabled) {
    finish({ ...base, outcome: 'skipped', heal: null, candidate: null, notes: ['disabled'] });
    return { info, report: finalReport };
  }
  await ctx.checkpoint?.();
  checkAborted();
  ctx.onStepStart?.({
    flow: flowName,
    index,
    kind: step.kind,
    ...(step.label ? { label: step.label } : {}),
    ...(step.kind === 'agent' ? { goal: step.goal ?? '', maxTurns: step.maxTurns ?? DEFAULT_MAX_TURNS } : {}),
    summary: stepSummary(step),
  });
  const fail = (why: string, found: Pick<StepReport, 'heal' | 'candidate' | 'frame' | 'agent'> & { notes?: string[] }): never => {
    const notes = [...(found.notes ?? []), why];
    const frame = found.frame ? { frame: found.frame } : {};
    const agent = found.agent ? { agent: found.agent } : {};
    if (step.optional) {
      finish({ ...base, outcome: 'skipped', heal: found.heal, candidate: found.candidate, notes, ...frame, ...agent });
      throw SKIPPED;
    }
    finish({ ...base, outcome: 'failed', heal: found.heal, candidate: found.candidate, notes, ...frame, ...agent });
    // Names, never values: a fill's value may hold a secret.
    const uses = step.kind === 'fill' && step.value ? templateVariables(step.value) : [];
    const from = uses.length > 0 ? ` (value from variable${uses.length > 1 ? 's' : ''} ${uses.join(', ')})` : '';
    throw new RunFailure('missing-required', `required step ${stepLabelId} (${step.kind}) of flow "${flowName}" ${why}${from}`, [stepName(flowName, step, index)]);
  };

  const stepTimeout = step.timeoutMs ?? ctx.timeoutMs;

  try {
    let window = step.window === 'popup' ? await ctx.windows.waitForPopup(mark, stepTimeout) : origin;
    if (step.kind === 'await-user' && (!window || window.isClosed()) && ctx.windows.popupOpenedSince(mark)) window = origin;
    if (!window || window.isClosed()) {
      fail(step.window === 'popup' ? `found no popup within ${stepTimeout} ms` : 'found its window closed', { heal: step.target ? { kind: 'unresolved' } : null, candidate: null });
    }
    const session = window!;

    // A numeric wait needs no target.
    if (step.kind === 'wait' && !step.target && !step.until) {
      await sleep(Number(step.value ?? 0));
      finish({ ...base, outcome: 'ok', heal: null, candidate: null });
      return { info, report: finalReport };
    }

    if (step.kind === 'wait' && step.until === 'networkidle') {
      if (!session.waitForNetworkIdle) fail('cannot wait for networkidle on this session', { heal: null, candidate: null });
      try {
        await session.waitForNetworkIdle!(stepTimeout);
      } catch (error) {
        fail(error instanceof Error ? error.message : `did not reach networkidle within ${stepTimeout} ms`, { heal: null, candidate: null });
      }
      finish({ ...base, outcome: 'ok', heal: null, candidate: null });
      return { info, report: finalReport };
    }

    if (step.kind === 'wait' && step.until === 'response') {
      if (!session.waitForResponse) fail('cannot wait for response on this session', { heal: null, candidate: null });
      try {
        await session.waitForResponse!(step.value ?? '', stepTimeout);
      } catch (error) {
        fail(error instanceof Error ? error.message : `saw no response matching ${step.value} within ${stepTimeout} ms`, { heal: null, candidate: null });
      }
      finish({ ...base, outcome: 'ok', heal: null, candidate: null });
      return { info, report: finalReport };
    }

    if (step.kind === 'wait' && step.until === 'disappears' && step.target) {
      const isStillVisible = async (): Promise<boolean> => {
        if (isRefTarget(step.target!)) {
          const ref = lookupLoopElement(ctx.scope, step.target!.ref);
          if (!ref) return false;
          return session.isVisible ? await session.isVisible(ref) : true;
        }
        const frameTarget = stepFrameTarget(flowName, step, index);
        const rawSelectors = step.target!.selectors;
        const selectors = isParameterizedTarget(rawSelectors) ? interpolateSelectors(rawSelectors, recipe.vars, effectiveVars) : rawSelectors;
        let within: ElementRef | undefined = lookupLoopElement(ctx.scope, step.target!.within);
        if (step.target!.within && !within) return false;
        if (!within && frameTarget) {
          const frame = await resolveFrame(session, recipe, frameTarget, { ladder: ctx.ladder ?? [candidatesResolver], promote: false, timeoutMs: Math.min(stepTimeout, ctx.pollMs ?? WAIT_POLL_MS) });
          if (!frame.root) return false;
          within = frame.root;
        }
        const hit = await resolveFirst(session, selectors, within);
        if (!hit) return false;
        if (!session.isVisible) return true;
        for (const ref of hit.refs) {
          if (await session.isVisible(ref)) return true;
        }
        return false;
      };
      await pollUntil(async () => !(await isStillVisible()), stepTimeout, ctx.pollMs ?? WAIT_POLL_MS, sleep, () => fail(`target did not disappear within ${stepTimeout} ms`, { heal: null, candidate: null }));
      finish({ ...base, outcome: 'ok', heal: null, candidate: null });
      return { info, report: finalReport };
    }

    if (step.kind === 'await-user') {
      const request: AwaitUserRequest = {
        flow: flowName,
        index,
        step,
        window: session,
        label: awaitUserLabel(flowName, step, index),
        stillNeeded: async () => !(await awaitUserHolds(ctx.windows, step, recipe, effectiveVars)),
      };
      if (ctx.awaitUser) {
        try {
          await ctx.awaitUser(request);
        } catch (error) {
          if (step.optional && error instanceof RunFailure && error.reason === 'paused') {
            fail(error.message, { heal: null, candidate: null });
          }
          throw error;
        }
      } else {
        await pollUntil(() => awaitUserHolds(ctx.windows, step, recipe, effectiveVars), stepTimeout, ctx.pollMs ?? WAIT_POLL_MS, sleep, () => fail(`was not satisfied within ${stepTimeout} ms`, { heal: null, candidate: null }));
      }
      finish({ ...base, outcome: 'ok', heal: null, candidate: null });
      return { info, report: finalReport };
    }

    if (step.kind === 'agent') {
      const agent = await runAgentStep(recipe, flowName, step, index, session, ctx, effectiveVars, sleep, stepTimeout);
      if (agent.info) info = agent.info;
      if (agent.failure) fail(agent.failure, { heal: null, candidate: null, agent: agent.report });
      finish({ ...base, outcome: 'ok', heal: null, candidate: null, agent: agent.report, ...(agent.download ? { download: agent.download } : {}) });
      return { info, report: finalReport };
    }

    let downloadName: string | undefined;
    if (step.kind === 'download' && step.value !== undefined) {
      downloadName = fillText(step.value, recipe.vars, effectiveVars);
      const problem = downloadNameProblem(downloadName);
      if (problem) fail(`cannot save its download: value ${JSON.stringify(step.value)}: ${problem}`, { heal: null, candidate: null });
    }
    const takeDownload = async (since: number, found: Pick<StepReport, 'heal' | 'candidate' | 'frame'> & { notes?: string[] }): Promise<StepReport['download']> => {
      try {
        const saved = await session.nextDownload({ since, timeoutMs: stepTimeout, ...(downloadName !== undefined ? { name: downloadName } : {}) });
        ctx.onDownloadTaken?.(saved, { flow: flowName, index, ...(step.label ? { label: step.label } : {}) });
        return { file: saved.file, name: saved.name, url: saved.url, bytes: saved.bytes };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return fail(/^no download started/.test(message) ? `saw no download: ${message}` : `saw its download fail: ${message}`, found);
      }
    };
    if (step.kind === 'download' && !step.target) {
      const download = await takeDownload(0, { heal: null, candidate: null });
      finish({ ...base, outcome: 'ok', heal: null, candidate: null, download });
      return { info, report: finalReport };
    }

    let found: Found = { ref: null, heal: null, candidate: null, notes: [] };
    if (step.target) {
      found = await locate(session, recipe, flowName, step, index, ctx, effectiveVars, sleep, stepTimeout);
      if (!found.ref) {
        fail(step.kind === 'wait' ? `found no element within ${stepTimeout} ms` : 'found no element', found);
      }
    }

    const fillOpts = step.kind === 'fill' ? await fillOptions(recipe, step, ctx, effectiveVars, stepTimeout) : undefined;
    const previousUrl = await session.url();
    const downloadMark = session.downloadMark();
    try {
      await act(session, recipe, step, found.ref, effectiveVars, fillOpts);
    } catch (error) {
      if (error instanceof RunFailure) throw error;
      if (error instanceof FillUnresolvedError) fail(error.message, { ...found, heal: { kind: 'unresolved' }, candidate: null });
      fail(`could not run: ${error instanceof Error ? error.message : String(error)}`, found);
    }
    if (step.kind !== 'wait' && !session.isClosed()) {
      const settled = await session.settle({ timeoutMs: stepTimeout, previousUrl }).catch((error: unknown) => {
        if (session.isClosed()) return null;
        throw error;
      });
      if (settled && session === ctx.windows.main) {
        info = settled;
        if (settled.url !== previousUrl && !settled.download && ctx.onNavigated) info = await ctx.onNavigated(settled);
      }
    }
    const download = step.kind === 'download' ? await takeDownload(downloadMark, found) : undefined;
    finish({
      ...base,
      outcome: isHealed(found.heal) ? 'healed' : 'ok',
      heal: found.heal,
      candidate: found.candidate,
      ...(found.notes.length > 0 ? { notes: found.notes } : {}),
      ...(found.frame ? { frame: found.frame } : {}),
      ...(download ? { download } : {}),
    });
    return { info, report: finalReport };
  } catch (error) {
    if (error === SKIPPED) return { info, report: finalReport };
    throw error;
  }
}

/**
 * Replay a flow's action steps in order, in the window each step names.
 * Control-flow steps inside flows are executed by `SequenceRun`'s unified step-tree interpreter.
 */
export async function runFlow(recipe: Recipe, flow: Flow, origin: Session, ctx: FlowContext): Promise<FlowResult> {
  const reports: StepReport[] = [];
  const mark = ctx.windows.mark();
  let info: PageInfo | null = null;

  for (const [index, step] of flow.steps.entries()) {
    if (step.kind === 'extract' || step.kind === 'each' || step.kind === 'if' || step.kind === 'paginate' || step.kind === 'call') {
      continue;
    }
    const res = await executeActionStep(recipe, flow.name, step, index, origin, ctx, mark);
    reports.push(res.report);
    if (res.info) info = res.info;
  }
  return { info, steps: reports };
}

/** What an `agent` step came to. */
interface AgentStepResult {
  report: AgentReport;
  /** Why the step did not reach its goal, when it did not. */
  failure?: string;
  download?: NonNullable<StepReport['download']>;
  /** The main window's page after the last navigation the step caused. */
  info?: PageInfo;
}

/** Run an `agent` step's loop in its window; with `until` `download`, the file it ended on is taken as a `download` step takes one; with `appears` or `disappears`, its target ends the loop. */
async function runAgentStep(
  recipe: Recipe,
  flow: string,
  step: ActionStep,
  index: number,
  session: Session,
  ctx: FlowContext,
  effectiveVars: Readonly<Record<string, string>>,
  sleep: (ms: number) => Promise<void>,
  stepTimeout: number,
): Promise<AgentStepResult> {
  const who = { flow, index, ...(step.label ? { label: step.label } : {}) };
  const llm = ctx.llmFor?.(step.llm);
  if (!llm?.available) {
    return { report: { turns: 0, end: 'no-llm', actions: [] }, failure: 'could not run: no language model is available (--no-llm, or no endpoint is configured)' };
  }
  let downloadName: string | undefined;
  if (step.value !== undefined) {
    downloadName = fillText(step.value, recipe.vars, effectiveVars);
    const problem = downloadNameProblem(downloadName);
    if (problem) return { report: { turns: 0, end: 'gave-up', actions: [] }, failure: `cannot save its download: value ${JSON.stringify(step.value)}: ${problem}` };
  }
  const main = session === ctx.windows.main;
  let info: PageInfo | undefined;
  const since = session.downloadMark();
  // Secret variables stay placeholders in the goal; the loop types their values and masks them.
  const secretVars = recipe.vars.filter((v) => v.secret);
  const placeholders = Object.fromEntries(secretVars.map((v) => [v.name, `{${v.name}}`]));
  const secrets = new Map(secretVars.flatMap((v) => (effectiveVars[v.name] !== undefined ? [[`{${v.name}}`, effectiveVars[v.name]!] as const] : [])));
  const stepLabel = step.label ?? `${flow}:${index}`;
  const selectorTarget = step.target && isSelectorTarget(step.target) ? step.target : null;
  const result = await runAgent({
    llm,
    session,
    windows: ctx.windows,
    goal: fillText(step.goal ?? '', recipe.vars, { ...effectiveVars, ...placeholders }),
    ...(secrets.size > 0 ? { secrets } : {}),
    submitPolicy: ctx.submitPolicy ?? step.submit ?? 'ask',
    ...(ctx.confirmSubmit ? { confirmSubmit: (request: { line: string; url: string }) => ctx.confirmSubmit!({ flow, index, label: stepLabel, window: session, ...request }) } : {}),
    maxTurns: step.maxTurns ?? DEFAULT_MAX_TURNS,
    ...(step.until === 'download' ? { until: 'download' as const } : {}),
    ...((step.until === 'appears' || step.until === 'disappears') && selectorTarget
      ? {
          until: step.until,
          condition: async () => (await targetPresent(session, selectorTarget)) === (step.until === 'appears'),
          conditionLabel: selectorTarget.selectors[0]?.value ?? 'the target',
        }
      : {}),
    scope: step.scope ?? 'page',
    timeoutMs: stepTimeout,
    sleep,
    ...(ctx.signal ? { signal: ctx.signal } : {}),
    ...(main && ctx.onNavigated
      ? {
          onNavigated: async (at: PageInfo) => {
            info = await ctx.onNavigated!(at);
            return info;
          },
        }
      : {}),
    onTurn: (turn) => ctx.onAgentTurn?.(who, turn),
  });
  const found = info ? { info } : {};
  if (!result.ok) {
    return { report: result.report, failure: `ended without reaching its goal (${result.report.end}${result.why ? `: ${result.why}` : ''})`, ...found };
  }
  ctx.onAgentRecorded?.(who, result.recorded);
  if (step.until !== 'download') return { report: result.report, ...found };
  try {
    const saved = await session.nextDownload({ since, timeoutMs: stepTimeout, ...(downloadName !== undefined ? { name: downloadName } : {}) });
    ctx.onDownloadTaken?.(saved, who);
    return { report: result.report, download: { file: saved.file, name: saved.name, url: saved.url, bytes: saved.bytes }, ...found };
  } catch (error) {
    return { report: result.report, failure: `saw its download fail: ${error instanceof Error ? error.message : String(error)}`, ...found };
  }
}

/** Poll a condition until it holds, or call `timedOut` when the time runs out. */
async function pollUntil(holds: () => Promise<boolean>, timeoutMs: number, pollMs: number, sleep: (ms: number) => Promise<void>, timedOut: () => never): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (await holds()) return;
    if (Date.now() >= deadline) timedOut();
    await sleep(Math.min(pollMs, Math.max(0, deadline - Date.now())));
  }
}

/** A step's target as `locate` found it. */
interface Found {
  ref: ElementRef | null;
  heal: HealOutcome | null;
  candidate: SelectorCandidate | null;
  notes: string[];
  frame?: FrameReport;
}

/** Thrown by `fail` for an optional step, so the loop moves on. */
const SKIPPED = Symbol('skipped');

/**
 * Find a step's target: the selectors an earlier run of the step settled on
 * first, else the healing ladder. A `wait` step looks with its stored
 * candidates until the timeout, then gives the whole ladder one try.
 */
async function locate(
  session: Session,
  recipe: Recipe,
  flow: string,
  step: ActionStep,
  index: number,
  ctx: FlowContext,
  effectiveVars: Readonly<Record<string, string>>,
  sleep: (ms: number) => Promise<void>,
  stepTimeout: number,
): Promise<Found> {
  const target = step.target!;
  // Direct loop-element reference: `{ ref: "$opt" }` binds directly without healing.
  if (isRefTarget(target)) {
    const ref = lookupLoopElement(ctx.scope, target.ref);
    if (!ref) {
      return { ref: null, heal: null, candidate: null, notes: [`loop variable "${target.ref}" is not bound in scope`] };
    }
    return { ref, heal: null, candidate: null, notes: [] };
  }

  const key = ctx.stepPath ? `${flow}:${ctx.stepPath}` : `${flow}:${index}`;
  const cached = ctx.cache.get(key);
  let within: ElementRef | undefined;
  let frameSelectors: SelectorCandidate[] | undefined;
  let frameReport: { frame: FrameReport } | Record<string, never> = {};

  if (target.within !== undefined) {
    const loopRef = lookupLoopElement(ctx.scope, target.within);
    if (!loopRef) {
      return { ref: null, heal: { kind: 'unresolved' }, candidate: null, notes: [`loop variable "${target.within}" is not bound in scope`] };
    }
    within = loopRef;
  } else {
    // A framed target resolves inside its iframe's document; the frame itself is found first, in the top document.
    const frameTarget = stepFrameTarget(flow, step, index);
    if (frameTarget) {
      const ladder = ctx.ladder ?? [candidatesResolver];
      const frameOpts = { ladder, promote: ctx.promote ?? false, timeoutMs: stepTimeout };
      let frame = cached?.frame ? await resolveFrame(session, recipe, frameTarget, { ...frameOpts, reuse: cached.frame }) : null;
      if (!frame?.root) frame = await resolveFrame(session, recipe, frameTarget, frameOpts);
      if (frame.promotion) ctx.onHealed?.(frame.promotion);
      frameReport = { frame: frame.report };
      if (!frame.root) return { ref: null, heal: { kind: 'unresolved' }, candidate: null, notes: [...(frame.report.notes ?? []), 'the frame did not resolve'], ...frameReport };
      within = frame.root;
      frameSelectors = frame.selectors;
    }
  }

  const rawSelectors = target.selectors;
  if (isParameterizedTarget(rawSelectors)) {
    const interpolated = interpolateSelectors(rawSelectors, recipe.vars, effectiveVars);
    const ladder = ctx.ladder ?? [candidatesResolver];
    // Healing disabled uses only the first candidate; otherwise try all stored candidates in order.
    // Fuzzy fingerprint matching is always disabled for parameterized targets.
    const healingEnabled = ladder.includes(candidatesResolver) || ladder.length > 1;
    const toTry = healingEnabled ? interpolated : interpolated.slice(0, 1);
    const stepTarget: HealTarget = {
      kind: 'step',
      flow,
      index,
      step: step.kind,
      optional: step.optional,
      ...(step.label ? { label: step.label } : {}),
      selectors: rawSelectors,
    };

    if (step.kind === 'wait') {
      const deadline = Date.now() + stepTimeout;
      for (;;) {
        const hit = await resolveFirst(session, toTry, within);
        if (hit) {
          let visibleRef: ElementRef | null = null;
          for (const ref of hit.refs) {
            if (!session.isVisible || (await session.isVisible(ref))) {
              visibleRef = ref;
              break;
            }
          }
          if (visibleRef) {
            if (hit.index > 0 && healingEnabled) {
              const promoted = [rawSelectors[hit.index]!, ...rawSelectors.filter((_, i) => i !== hit.index)];
              ctx.onHealed?.({
                target: stepTarget,
                outcome: { kind: 'candidate', index: hit.index },
                oldPrimary: rawSelectors[0]!,
                newPrimary: rawSelectors[hit.index]!,
                selectors: promoted,
              });
            }
            return { ref: visibleRef, heal: { kind: 'candidate', index: hit.index }, candidate: rawSelectors[hit.index]!, notes: [], ...frameReport };
          }
        }
        if (Date.now() >= deadline) break;
        await sleep(Math.min(ctx.pollMs ?? WAIT_POLL_MS, Math.max(0, deadline - Date.now())));
      }
      return { ref: null, heal: { kind: 'unresolved' }, candidate: null, notes: ['fuzzy matching disabled for parameterized target'], ...frameReport };
    }

    const hit = await resolveFirst(session, toTry, within);
    if (!hit) {
      return { ref: null, heal: { kind: 'unresolved' }, candidate: null, notes: ['fuzzy matching disabled for parameterized target'], ...frameReport };
    }
    if (hit.index > 0 && healingEnabled) {
      const promoted = [rawSelectors[hit.index]!, ...rawSelectors.filter((_, i) => i !== hit.index)];
      ctx.onHealed?.({
        target: stepTarget,
        outcome: { kind: 'candidate', index: hit.index },
        oldPrimary: rawSelectors[0]!,
        newPrimary: rawSelectors[hit.index]!,
        selectors: promoted,
      });
    }
    return { ref: hit.refs[0]!, heal: { kind: 'candidate', index: hit.index }, candidate: rawSelectors[hit.index]!, notes: [], ...frameReport };
  }

  if (cached) {
    const hit = await resolveFirst(session, cached.selectors, within);
    if (hit) return { ref: hit.refs[0]!, heal: { kind: 'candidate', index: 0 }, candidate: hit.candidate, notes: [], ...frameReport };
  }
  if (step.kind === 'wait') {
    const deadline = Date.now() + stepTimeout;
    const selectors = cached?.selectors ?? rawSelectors;
    for (;;) {
      const hit = await resolveFirst(session, selectors, within);
      if (hit) {
        let visibleRef: ElementRef | null = null;
        for (const ref of hit.refs) {
          if (!session.isVisible || (await session.isVisible(ref))) {
            visibleRef = ref;
            break;
          }
        }
        if (visibleRef) return { ref: visibleRef, heal: { kind: 'candidate', index: hit.index }, candidate: hit.candidate, notes: [], ...frameReport };
      }
      if (Date.now() >= deadline) break;
      await sleep(Math.min(ctx.pollMs ?? WAIT_POLL_MS, Math.max(0, deadline - Date.now())));
    }
  }
  const result = await resolveStepTarget(session, recipe, flow, step, index, { ladder: ctx.ladder ?? [candidatesResolver], promote: ctx.promote ?? false, ...(within ? { within } : {}) });
  if (step.kind === 'wait' && result.ref && session.isVisible && !(await session.isVisible(result.ref))) {
    return { ref: null, heal: { kind: 'unresolved' }, candidate: null, notes: [...result.notes, 'element matched but remained hidden'], ...frameReport };
  }
  if (result.promotion) ctx.onHealed?.(result.promotion);
  if (result.ref) ctx.cache.set(key, { selectors: result.selectors, ...(frameSelectors ? { frame: frameSelectors } : {}) });
  return {
    ref: result.ref,
    heal: result.outcome,
    candidate: result.ref ? (result.selectors[0] ?? null) : null,
    notes: result.notes,
    ...frameReport,
  };
}

/**
 * A fill's options: the files of a value made of one `path` variable alone,
 * resolved against the host's working directory and checked readable before
 * the step acts, and the timeout for a combobox option.
 */
async function fillOptions(
  recipe: Recipe,
  step: ActionStep,
  ctx: FlowContext,
  effectiveVars: Readonly<Record<string, string>>,
  stepTimeout: number,
): Promise<FillOptions> {
  const opts: FillOptions = { timeoutMs: stepTimeout, ...(step.pickOption ? { pickOption: true } : {}) };
  const raw = step.value ?? '';
  const whole = /^\{\+?([A-Za-z_][A-Za-z0-9_]*)\}$/.exec(raw.trim());
  const variable = whole ? recipe.vars.find((v) => v.name === whole[1] && v.type === 'path') : undefined;
  if (!variable) return opts;
  const value = fillText(raw, recipe.vars, effectiveVars);
  const files: string[] = [];
  for (const path of splitPaths(value)) {
    const absolute = ctx.files ? ctx.files.resolve(path) : path;
    if (ctx.files && !(await ctx.files.readable(absolute))) {
      throw new RunFailure('invalid-input', `variable "${variable.name}": no readable file at ${path}`);
    }
    files.push(absolute);
  }
  return { ...opts, files };
}

/** The paths of a `path` variable's value, separated by `:`. */
export function splitPaths(value: string): string[] {
  return value.split(':').map((p) => p.trim()).filter((p) => p !== '');
}

async function act(
  session: Session,
  recipe: Recipe,
  step: ActionStep,
  ref: ElementRef | null,
  vars: Readonly<Record<string, string>> | undefined,
  fillOpts?: FillOptions,
): Promise<void> {
  switch (step.kind) {
    case 'click':
    case 'download':
      return session.click(ref!);
    case 'fill':
      return session.fill(ref!, fillText(step.value ?? '', recipe.vars, vars), fillOpts);
    case 'press':
      return session.press(step.value ?? 'Enter', ref ?? undefined);
    case 'wait':
    case 'await-user':
      return;
  }
}
