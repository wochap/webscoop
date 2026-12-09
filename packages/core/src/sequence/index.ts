import type { RecordedAgentAction } from '../agent/loop';
import type { AttentionOutcome, FlowKind, PageReport, Row, RunEmitter, RunEvents, RunReport } from '../events';
import {
  countItems,
  extractTable,
  resolveFramedTarget,
  resolveListElements,
  type ResolvedSelectors,
  type TableExtraction,
} from '../extract';
import { RunFailure } from '../failure';
import { evaluateCondition } from '../flows/conditions';
import {
  awaitUserLabel,
  executeActionStep,
  type AwaitUserRequest,
  type ConfirmSubmitRequest,
  type FlowContext,
  type StepCache,
} from '../flows/replay';
import { EMPTY_EXEC_SCOPE, lookupLoopElement, withLoopBinding, type ExecScope, type ResolvedList } from '../flows/scope';
import { targetPresent, type RunWindows } from '../flows/windows';
import type { AttentionLease } from '../guards/attention';
import type { AttentionKind, GuardBannerHandler, GuardBannerHooks, GuardBannerInfo } from '../guards/banner';
import { GuardBudget } from '../guards/budget';
import { detect, guardContext, LOGIN_URL_PATTERN, type GuardDetector, type GuardMatch } from '../guards/detectors';
import { Recheck, waitForClear, type WaitResult } from '../guards/wait';
import { defaultLadder } from '../healing/ladder';
import type { Promotion } from '../healing/promote';
import { isHealed, type HealTarget, type Resolver } from '../healing/types';
import { NoopNotify, type FilePort, type LlmPort, type NotifyPort, type PageInfo, type SavedDownload, type Session } from '../ports';
import { Dedup, evaluateStop, type PageSummary } from '../pagination/dedup';
import { createStrategy } from '../pagination/strategies';
import type { PagerContext, PageStrategy, StopReason } from '../pagination/types';
import {
  isSelectorTarget,
  type AgentSubmit,
  type Flow,
  type PaginateStep,
  type Recipe,
  type RecipeTable,
  type SelectorCandidate,
  type Step,
} from '../recipe/schema';
import { drivingTarget, isReactive, maxRetriesOf, paginateOf, paginationFromStep } from '../recipe/sequence';
import { isListBacked, listByName, primaryTableIndex, tablesOf } from '../recipe/tables';

/** Maximum failure-time guard recovery retries per flow or extraction on one page. */
const MAX_FAILURE_GUARD_RETRIES = 2;
/** Maximum runtime nested `call` depth. */
const MAX_CALL_DEPTH = 32;

/** What the interpreter needs from the runner that owns the run. */
export interface SequenceHost {
  recipe: Recipe;
  emitter: RunEmitter;
  report: RunReport;
  /** Every row emitted so far, in order. */
  rows: Row[];
  windows: RunWindows;
  strategy: PageStrategy;
  vars?: Readonly<Record<string, string>>;
  overrideUrl?: string;
  files?: FilePort;
  timeoutMs: number;
  limit: number | 'all';
  cap: number;
  delayMs: number;
  /** False skips `call` steps and reactive flows; top-level control flow and `extract` still run. */
  flowsEnabled: boolean;
  detectors: GuardDetector[];
  budget: GuardBudget;
  banner?: GuardBannerHandler;
  notify?: NotifyPort;
  pollMs?: number;
  signal?: AbortSignal;
  healing: { enabled: boolean; resolvers: Resolver[] };
  /** The re-pick rung for required fields, for the given page, when a human is available. */
  repick?: (page: number) => Resolver;
  onHealed(page: number): (promotion: Promotion) => void;
  transition(to: RunStateName): void;
  state(): RunStateName;
  acquireAttention(): Promise<AttentionLease>;
  needAttention(payload: RunEvents['attention.needed']): void;
  resolveAttention(outcome: AttentionOutcome): void;
  sleep(ms: number): Promise<void>;
  /** The model of an `agent` step, by the step's `llm` entry name. */
  llmFor?: (name?: string) => LlmPort;
  /** The run's submit policy for every `agent` step, over the steps' own. */
  submitPolicy?: AgentSubmit;
  /** A `download` step took a saved file on the given page. */
  onDownloadTaken?(page: number, download: SavedDownload, step: { flow: string; index: number; label?: string }): void;
  /** An `agent` step succeeded and produced a recorded action trace for freezing. */
  onAgentRecorded?(step: { flow: string; index: number; label?: string }, actions: RecordedAgentAction[]): void;
  /** Enrich surviving, deduplicated rows of a table by executing its `type: "recipe"` fields. */
  enrichSubRecipes?(table: RecipeTable, rows: Row[], page: number): Promise<{ kept: Row[]; droppedCount: number; warnings: string[] }>;
}

export type RunStateName = 'idle' | 'opening' | 'navigating' | 'stepping' | 'extracting' | 'guarded' | 'repicking' | 'paginating' | 'done' | 'failed';

/** One table's state across the run. */
interface TableState {
  table: RecipeTable;
  /** Selectors the table settled on: undefined before its first extraction, null while it still has to be resolved. */
  resolved: ResolvedSelectors | null | undefined;
  /** Deduplication tracker for list-backed tables and `Per extract` tables with a `key` field. */
  dedup: Dedup | null;
  /** Monotonic row count emitted on `emittedPage` for `Per extract` tables (`!isListBacked`). */
  emittedPage: number;
  emittedCount: number;
}

/** One extraction: the table as found, and its rows after dedup, not yet emitted. */
interface Extracted {
  found: TableExtraction;
  fresh: { kept: Row[]; dropped: number; commit(): void };
}

/** The part of the run that ran since the last navigation the runner made itself, for recovery. */
interface Batch {
  url: string;
  /** Called flows of the batch that completed, in order. */
  flowsRun: string[];
}

interface PaginateBuffer {
  drivingTable: string | null;
  fromIndex?: number;
  collected: Extracted[];
  directOnly: boolean;
}

interface RunStepsContext {
  owner: string;
  origin: Session;
  scope: ExecScope;
  pathPrefix: string;
  mark: number;
  flowEntry?: RunReport['flows'][number];
  paginateBuffer?: PaginateBuffer;
}

/**
 * Unified recursive step-tree interpreter: executes actions, `extract`, `each`,
 * `if`/`else`, `paginate`, and `call` steps with guards, reactive checkpoints,
 * shared named-list healing, and pagination cursors.
 */
export class SequenceRun {
  private readonly tables: TableState[];
  private readonly multi: boolean;
  /** The table the report's top level `item` and `fields` mirror: the driving table, else the first list-backed table, else the first. */
  private readonly mirror: string | undefined;
  /** The table whose absence on its first extraction fails the run; other lists may be absent. */
  private readonly lead: string | null;
  private readonly flows: Map<string, Flow>;
  private readonly reactive: Flow[];
  private readonly retries = new Map<string, number>();
  private readonly cache: StepCache = new Map();
  private readonly listCache = new Map<string, ResolvedList>();
  private page = 1;
  private info!: PageInfo;
  private batch: Batch;
  /** Active stack of running `paginate` steps (supports nested `paginate` inside loops). */
  private readonly paginateStack: PaginateStep[] = [];
  /** A reactive flow is running: no trigger fires until it ends. */
  private reacting = false;
  private lastStopReason: StopReason = 'none';
  private ranPaginate = false;

  constructor(private readonly host: SequenceHost) {
    const { recipe } = host;
    const tables = tablesOf(recipe);
    this.tables = tables.map((table) => ({
      table,
      resolved: undefined,
      dedup: isListBacked(table) || table.fields.some((f) => f.key === true) ? new Dedup(table) : null,
      emittedPage: 0,
      emittedCount: 0,
    }));
    this.multi = tables.length > 1;
    const firstPaginate = paginateOf(recipe);
    const driving = firstPaginate ? drivingTarget(firstPaginate, recipe.lists, tables) : null;
    const drivingTableName = driving?.kind === 'table' ? driving.name : null;
    const primary = primaryTableIndex(tables);
    this.lead = drivingTableName ?? (primary >= 0 ? tables[primary]!.name : null);
    this.mirror = this.lead ?? tables[0]?.name;
    this.flows = new Map(recipe.flows.map((f) => [f.name, f]));
    this.reactive = recipe.flows.filter(isReactive);
    this.batch = { url: host.strategy.url, flowsRun: [] };
  }

  /** Navigate to the first page, check its guards, then execute the top-level `steps` tree. */
  async run(): Promise<StopReason> {
    const { host } = this;
    host.transition('navigating');
    this.info = await host.strategy.first(this.rootPager());
    this.batch = { url: host.strategy.url, flowsRun: [] };
    await this.loaded(this.info);

    this.lastStopReason = 'none';
    this.ranPaginate = false;
    await this.runSteps(host.recipe.steps, {
      owner: '<steps>',
      origin: host.windows.main,
      scope: EMPTY_EXEC_SCOPE,
      pathPrefix: '',
      mark: host.windows.mark(),
    });

    if (!this.ranPaginate) {
      const entry = host.report.pages.find((p) => p.page === this.page);
      if (entry) host.emitter.emit('page.done', { page: this.page, rows: entry.rows });
      host.report.pageCount = Math.max(host.report.pageCount, 1);
    }
    return this.lastStopReason;
  }

  /** Report a settled main window page, check its load guards, then let reactive flows look at it. */
  private async loaded(info: PageInfo): Promise<void> {
    const { host } = this;
    this.info = info;
    host.report.finalUrl = info.url;
    host.emitter.emit('page.loaded', { page: this.page, url: info.url, title: info.title, status: info.status });
    // A navigation that downloaded leaves the window on its previous document: no guard check.
    if (!info.download) await this.guardLoad();
    await this.checkpoint();
  }

  /** Execute a list of unified steps recursively in `ctx`, returning the latest (possibly refreshed) scope. */
  private async runSteps(steps: readonly Step[], ctx: RunStepsContext): Promise<ExecScope> {
    const { host } = this;
    const { recipe } = host;

    for (const [index, step] of steps.entries()) {
      if (host.signal?.aborted) throw new RunFailure('aborted', 'run was interrupted');
      const stepPath = ctx.pathPrefix ? `${ctx.pathPrefix}.${index + 1}` : `${index + 1}`;

      if (step.disabled) {
        const report = {
          flow: ctx.owner,
          index,
          kind: step.kind,
          ...(step.label ? { label: step.label } : {}),
          page: this.page,
          outcome: 'skipped' as const,
          heal: null,
          candidate: null,
          notes: ['disabled'],
        };
        ctx.flowEntry?.steps.push(report);
        host.report.steps.push(report);
        host.emitter.emit('step.skipped', { page: this.page, step: report });
        continue;
      }

      switch (step.kind) {
        case 'extract': {
          const buf = ctx.paginateBuffer;
          const fromIndex = buf && buf.drivingTable === step.table ? buf.fromIndex : undefined;
          const extracted = await this.extract(step.table, fromIndex, ctx.scope);
          if (buf?.directOnly) {
            buf.collected.push(extracted);
          } else {
            await this.emit(extracted);
          }
          break;
        }

        case 'call': {
          await this.calledFlow(step.flow, ctx.scope, ctx.origin, stepPath);
          break;
        }

        case 'each': {
          await this.runEach(step, stepPath, ctx);
          break;
        }

        case 'if': {
          await this.checkpoint();
          if (host.signal?.aborted) throw new RunFailure('aborted', 'run was interrupted');
          const passed = await evaluateCondition(ctx.origin, recipe, step.condition, {
            scope: ctx.scope,
            vars: host.vars,
            listCache: this.listCache,
            frameTimeoutMs: host.timeoutMs,
          });
          if (passed) {
            ctx.scope = await this.runSteps(step.then, { ...ctx, pathPrefix: stepPath });
          } else if (step.else && step.else.length > 0) {
            ctx.scope = await this.runSteps(step.else, { ...ctx, pathPrefix: `${stepPath}.else` });
          }
          break;
        }

        case 'paginate': {
          const reason = await this.paginate(step, ctx.scope, ctx.origin, stepPath);
          this.ranPaginate = true;
          this.lastStopReason = reason;
          break;
        }

        default: {
          // Leaf action step: click, fill, press, wait, await-user, download, agent.
          host.transition('stepping');
          const flowCtx = this.buildFlowContext(ctx.scope, stepPath, ctx.flowEntry);
          const res = await executeActionStep(recipe, ctx.owner, step, index, ctx.origin, flowCtx, ctx.mark);
          if (res.info) {
            this.info = res.info;
            host.report.finalUrl = res.info.url;
          }
          // Refresh bound loop elements after DOM-mutating actions so subsequent steps see live nodes.
          if (
            ctx.scope.refresh &&
            (step.kind === 'click' || step.kind === 'fill' || step.kind === 'press' || step.kind === 'agent' || step.kind === 'wait')
          ) {
            ctx.scope = await ctx.scope.refresh();
          }
          break;
        }
      }
    }
    return ctx.scope;
  }

  private async runEach(step: Extract<Step, { kind: 'each' }>, stepPath: string, ctx: RunStepsContext): Promise<void> {
    const { host } = this;
    const { recipe } = host;
    const listSpec = step.list !== undefined ? listByName(recipe, step.list) : step.item;
    if (!listSpec) {
      throw new RunFailure('invalid-input', `each step ${stepPath} references unknown list "${step.list}"`);
    }

    let withinRef = undefined;
    if (step.within !== undefined) {
      withinRef = lookupLoopElement(ctx.scope, step.within);
      if (!withinRef) {
        if (step.optional) return;
        throw new RunFailure('missing-required', `each step ${stepPath} references unbound loop variable "${step.within}"`, [step.within]);
      }
    }

    const resolveWith = (within: typeof withinRef) =>
      resolveListElements(ctx.origin, recipe, listSpec, {
        ...(within ? { within } : {}),
        listCache: this.listCache,
        ladder: defaultLadder({ enabled: host.healing.enabled, extra: host.healing.resolvers }),
        promote: host.healing.enabled,
        onHealed: host.onHealed(this.page),
        frameTimeoutMs: host.timeoutMs,
      });

    const startIndex =
      step.list !== undefined && ctx.scope.drivingCursor?.list === step.list ? ctx.scope.drivingCursor.fromIndex : 0;

    const initialRefs = await resolveWith(withinRef);
    if (initialRefs.length === 0) {
      if (step.optional || startIndex > 0) return;
      throw new RunFailure('missing-required', `required each step ${stepPath} matched 0 elements`, [step.list ?? step.as]);
    }

    for (let i = startIndex; ; i++) {
      if (host.signal?.aborted) throw new RunFailure('aborted', 'run was interrupted');
      // Refresh parent scope on subsequent iterations in case an earlier iteration re-rendered the DOM.
      const iterParentScope = i === startIndex ? ctx.scope : ctx.scope.refresh ? await ctx.scope.refresh() : ctx.scope;
      const iterWithin = step.within !== undefined ? lookupLoopElement(iterParentScope, step.within) : undefined;
      const refs = i === startIndex ? initialRefs : await resolveWith(iterWithin);
      if (i >= refs.length) break;
      const ref = refs[i]!;
      const makeChildScope = (parent: ExecScope, currentRef: typeof ref): ExecScope => {
        const bound = withLoopBinding(parent, step.as, currentRef, step.index, i);
        const child: ExecScope = {
          ...bound,
          drivingCursor: undefined,
          refresh: async () => {
            const refreshedParent = parent.refresh ? await parent.refresh() : parent;
            const refreshedWithin = step.within !== undefined ? lookupLoopElement(refreshedParent, step.within) : undefined;
            const refreshedRefs = await resolveWith(refreshedWithin);
            return makeChildScope(refreshedParent, refreshedRefs[i] ?? currentRef);
          },
        };
        return child;
      };
      await this.runSteps(step.do, {
        ...ctx,
        scope: makeChildScope(iterParentScope, ref),
        pathPrefix: stepPath,
        paginateBuffer: undefined,
      });
    }
  }

  private buildFlowContext(
    scope: ExecScope,
    stepPath: string,
    flowEntry?: RunReport['flows'][number],
  ): FlowContext {
    const { host } = this;
    const page = this.page;
    return {
      page,
      windows: host.windows,
      ...(host.vars ? { vars: host.vars } : {}),
      ...(host.files ? { files: host.files } : {}),
      timeoutMs: host.timeoutMs,
      ladder: defaultLadder({ enabled: host.healing.enabled, extra: host.healing.resolvers }),
      promote: host.healing.enabled,
      onHealed: host.onHealed(page),
      cache: this.cache,
      sleep: (ms) => host.sleep(ms),
      checkpoint: () => this.checkpoint(),
      awaitUser: (request) => this.awaitUser(request),
      confirmSubmit: (request) => this.confirmSubmit(request),
      ...(host.submitPolicy ? { submitPolicy: host.submitPolicy } : {}),
      ...(host.onDownloadTaken
        ? { onDownloadTaken: (download: SavedDownload, step: { flow: string; index: number; label?: string }) => host.onDownloadTaken!(page, download, step) }
        : {}),
      ...(host.llmFor ? { llmFor: host.llmFor } : {}),
      ...(host.signal ? { signal: host.signal } : {}),
      scope,
      stepPath,
      onStepStart: (step) => host.emitter.emit('step.started', { page, ...step }),
      onAgentTurn: (who, turn) => host.emitter.emit('agent.action', { page, ...who, turn }),
      ...(host.onAgentRecorded ? { onAgentRecorded: host.onAgentRecorded } : {}),
      onEvent: (step) => {
        if (step.agent) {
          host.emitter.emit('agent.ended', {
            page,
            flow: step.flow,
            index: step.index,
            ...(step.label ? { label: step.label } : {}),
            turns: step.agent.turns,
            end: step.agent.end,
          });
        }
        flowEntry?.steps.push(step);
        host.report.steps.push(step);
        if (step.outcome === 'healed') host.report.healed++;
        if (step.outcome === 'skipped') host.emitter.emit('step.skipped', { page, step });
        else if (step.outcome !== 'failed') host.emitter.emit('step.replayed', { page, step });
      },
      // A step that navigated the main window lands on a new page, which may be walled.
      onNavigated: async (at) => {
        this.info = at;
        host.report.finalUrl = at.url;
        await this.guardLoad(at.url);
        return this.info;
      },
    };
  }

  private rootPager(): PagerContext {
    const { host } = this;
    const live = host.windows.main;
    return {
      session: live,
      recipe: host.recipe,
      timeoutMs: host.timeoutMs,
      target: async () => null,
      count: async () => 1,
      advancing: () => host.emitter.emit('page.advanced', { page: this.page + 1, kind: host.strategy.kind }),
      sleep: (ms) => host.sleep(ms),
    };
  }

  // Flows

  /** Run a reusable flow invoked by a `call` step, unless flows are disabled. */
  private async calledFlow(name: string, scope: ExecScope, origin: Session, stepPath: string): Promise<void> {
    if (!this.host.flowsEnabled) return;
    if (scope.flowStack.includes(name) || scope.flowStack.length >= MAX_CALL_DEPTH) {
      throw new RunFailure('flow-loop', `cyclic or deeply nested call to flow "${name}" at step ${stepPath}`, [name]);
    }
    const flow = this.flows.get(name)!;
    const childScope: ExecScope = { ...scope, flowStack: [...scope.flowStack, name] };
    for (let attempt = 0; ; attempt++) {
      try {
        await this.runFlowTree(flow, 'called', origin, childScope);
        if (scope.elements.size === 0 && scope.flowStack.length === 0) {
          this.batch.flowsRun.push(name);
        }
        return;
      } catch (error) {
        if (!(error instanceof RunFailure) || error.reason !== 'missing-required' || attempt >= MAX_FAILURE_GUARD_RETRIES) {
          throw error;
        }
        const recovered = await this.guardOnFailure();
        if (!recovered) throw error;
      }
    }
  }

  private async runFlowTree(flow: Flow, kind: FlowKind, origin: Session, scope: ExecScope): Promise<void> {
    const { host } = this;
    const page = this.page;
    const window = kind === 'reactive' ? await origin.url().catch(() => '') : undefined;
    host.emitter.emit('flow.started', { flow: flow.name, kind, page, ...(window !== undefined ? { window } : {}) });
    const entry = {
      name: flow.name,
      kind,
      page,
      outcome: 'ok' as 'ok' | 'failed',
      ...(window !== undefined ? { window } : {}),
      steps: [] as RunReport['steps'],
    };
    host.report.flows.push(entry);
    host.transition('stepping');
    try {
      await this.runSteps(flow.steps, {
        owner: flow.name,
        origin,
        scope,
        pathPrefix: flow.name,
        mark: host.windows.mark(),
        flowEntry: entry,
      });
    } catch (error) {
      entry.outcome = 'failed';
      host.emitter.emit('flow.done', { flow: flow.name, kind, page, outcome: 'failed' });
      throw error;
    }
    host.emitter.emit('flow.done', { flow: flow.name, kind, page, outcome: 'ok' });
  }

  /**
   * A checkpoint: fire the first reactive flow, in recipe order, whose trigger
   * resolves in any open window of the run. Nothing fires while a reactive
   * flow runs. A flow that would fire more than its `maxRetries` since the
   * last successful extraction fails the run with `flow-loop`.
   */
  async checkpoint(): Promise<void> {
    if (this.reacting || !this.host.flowsEnabled || this.reactive.length === 0) return;
    const windows = this.host.windows.open();
    for (const flow of this.reactive) {
      for (const window of windows) {
        if (!(await targetPresent(window, flow.trigger!.appears))) continue;
        const fired = (this.retries.get(flow.name) ?? 0) + 1;
        if (fired > maxRetriesOf(flow)) {
          throw new RunFailure('flow-loop', `reactive flow "${flow.name}" fired more than ${maxRetriesOf(flow)} times without a successful extraction in between`, [flow.name]);
        }
        this.retries.set(flow.name, fired);
        const from = this.host.state();
        this.reacting = true;
        try {
          await this.runFlowTree(flow, 'reactive', window, { ...EMPTY_EXEC_SCOPE, flowStack: [flow.name] });
        } finally {
          this.reacting = false;
        }
        if (flow.recover) await this.recover();
        this.host.transition(from);
        return;
      }
    }
  }

  // Extraction

  /** Extract one table on the main window's current page, after its guards. The rows are deduplicated, not emitted. */
  private async extract(name: string, fromIndex: number | undefined, scope: ExecScope): Promise<Extracted> {
    const { host } = this;
    const { recipe } = host;
    await this.checkpoint();
    // A wall can show up without a navigation, such as an SPA's login form.
    await this.guardLoad();
    host.transition('extracting');
    const state = this.tables.find((t) => t.table.name === name)!;
    const live = host.windows.main;
    const page = this.page;
    const label = this.multi ? { label: name } : {};
    const indexOffset = !isListBacked(state.table) && state.emittedPage === page ? state.emittedCount : 0;
    const run = (): Promise<TableExtraction> =>
      extractTable(live, recipe, state.table, {
        pageUrl: this.info.url,
        page,
        frameTimeoutMs: host.timeoutMs,
        scope,
        ...(host.vars ? { vars: host.vars } : {}),
        listCache: this.listCache,
        indexOffset,
        ...label,
        ...(state.resolved
          ? { resolved: state.resolved }
          : {
              ladder: defaultLadder({ enabled: host.healing.enabled, extra: [...host.healing.resolvers, ...(host.repick && !state.table.optional ? [host.repick(page)] : [])] }),
              promote: host.healing.enabled,
              onHealed: host.onHealed(page),
            }),
        ...(fromIndex !== undefined ? { fromIndex } : {}),
      });
    let found = await run();
    let loadRetries = 0;
    const laterPage = state.resolved !== undefined;
    const zeroCtx = (at: PageInfo, extraction: TableExtraction) =>
      guardContext({ session: live, recipe, info: at, intendedUrl: this.batch.url, extraction: { tables: [extraction], promotions: [], resolved: [] }, laterPage });
    for (;;) {
      const fatalMissing =
        found.name !== this.lead
          ? found.missingRequired.filter((m) => m !== 'item' && m !== 'within')
          : found.missingRequired;
      const hasMissing =
        !state.table.optional &&
        state.resolved === undefined &&
        (fatalMissing.length > 0 || (found.containerCount > 0 && found.rows.length === 0));
      if (hasMissing && loadRetries < MAX_FAILURE_GUARD_RETRIES && (await this.guardOnFailure())) {
        loadRetries++;
        host.transition('extracting');
        found = await run();
        continue;
      }
      const match = await detect(host.detectors, 'extract', zeroCtx(this.info, found));
      if (!match) break;
      await this.pauseGuard(match, async (settled) =>
        detect(
          this.only(match.kind),
          'extract',
          zeroCtx(
            settled,
            await extractTable(live, recipe, state.table, {
              pageUrl: settled.url,
              page,
              frameTimeoutMs: host.timeoutMs,
              scope,
              ...(host.vars ? { vars: host.vars } : {}),
              listCache: this.listCache,
              ...label,
              ...(state.resolved ? { resolved: state.resolved } : {}),
            }),
          ),
        ),
      );
      host.transition('extracting');
      found = await run();
    }
    this.settle(state, found);
    // A successful extraction gives every reactive flow its retries back.
    this.retries.clear();
    const fresh = state.dedup?.preview(found.rows, page) ?? { kept: found.rows, dropped: 0, commit: () => {} };
    return { found, fresh };
  }

  /** Report how a table resolved the first time, and apply the first extraction rules: required targets and rows. */
  private settle(state: TableState, found: TableExtraction): void {
    const { host } = this;
    const { report } = host;
    const page = this.page;
    const at = this.multi ? `table "${found.name}": ` : '';
    const first = state.resolved === undefined;
    const isNew = !state.resolved;
    if (isNew && (first || found.resolved)) {
      const table = report.tables.find((t) => t.name === found.name)!;
      table.item = found.item;
      table.fields = found.fields;
      if (found.frame) table.frame = found.frame;
      report.healed +=
        found.fields.filter((f) => isHealed(f.outcome)).length +
        (isHealed(found.item?.outcome) ? 1 : 0) +
        (isHealed(found.item?.within?.outcome) ? 1 : 0) +
        (isHealed(found.frame?.outcome) ? 1 : 0);
      if (found.name === this.mirror) {
        report.item = found.item;
        report.fields = found.fields;
      }
      for (const field of found.fields) host.emitter.emit('field.resolved', { page, table: found.name, field });
    }
    let names = found.missingRequired;
    if (state.table.optional) {
      if (names.length > 0) {
        const reason = names.includes('frame')
          ? 'the iframe matched no element'
          : names.includes('within')
            ? 'the list parent (item.within) matched no element'
            : names.includes('item')
              ? 'the item container matched no element'
              : `required field${names.length > 1 ? 's' : ''} ${names.join(', ')} matched no element`;
        report.warnings.push(`${at}${reason} on page ${page}; optional table yields no rows`);
        names = [];
      }
      if (first && found.containerCount > 0 && found.rows.length === 0) {
        report.warnings.push(`${at}optional table yielded no rows on page ${page}`);
      }
    } else if (first && found.name !== this.lead && (names.includes('item') || names.includes('within'))) {
      report.warnings.push(`${at}the item container matched no element on page ${page}; the table yields no rows`);
      names = names.filter((name) => name !== 'item' && name !== 'within');
    }
    if (first) {
      if (names.length > 0) {
        throw new RunFailure(
          'missing-required',
          at +
            (names.includes('within')
              ? 'the list parent (item.within) matched no element, so the item container is unresolved'
              : names.includes('item')
                ? 'the item container matched no element'
                : `required field${names.length > 1 ? 's' : ''} ${names.join(', ')} matched no element`),
          names,
        );
      }
      if (!state.table.optional && found.containerCount > 0 && found.rows.length === 0) {
        const causes = new Set(found.dropped.flatMap((d) => d.fields));
        const dropped = found.fields.map((f) => f.name).filter((name) => causes.has(name));
        throw new RunFailure('missing-required', `${at}every row on page ${page} was dropped for missing required field${dropped.length > 1 ? 's' : ''} ${dropped.join(', ')}`, dropped);
      }
    } else {
      const gone = names.filter((name) => name !== 'item' && name !== 'within');
      if (gone.length > 0) {
        throw new RunFailure('missing-required', `${at}required field${gone.length > 1 ? 's' : ''} ${gone.join(', ')} matched no element on page ${page}`, gone);
      }
    }
    if (isNew) state.resolved = found.resolved;
    report.warnings.push(...found.warnings);
  }

  /** Emit an extraction's rows and count them in the report. */
  private async emit({ found, fresh }: Extracted): Promise<void> {
    const { host } = this;
    const { report } = host;
    const page = this.page;
    fresh.commit();
    const state = this.tables.find((t) => t.table.name === found.name)!;
    let kept = fresh.kept;
    let extraDropped = 0;
    if (host.enrichSubRecipes && kept.length > 0 && state.table.fields.some((f) => f.type === 'recipe')) {
      const enriched = await host.enrichSubRecipes(state.table, kept, page);
      kept = enriched.kept;
      extraDropped = enriched.droppedCount;
      report.warnings.push(...enriched.warnings);
    }
    const perExtract = !isListBacked(state.table);
    if (state.emittedPage !== page) {
      state.emittedPage = page;
      state.emittedCount = 0;
    }
    kept.forEach((row, at) => {
      row._index = perExtract ? state.emittedCount + at : at;
      host.rows.push(row);
      host.emitter.emit('row.emitted', { page, table: found.name, row });
    });
    state.emittedCount += kept.length;
    const table = report.tables.find((t) => t.name === found.name)!;
    table.rowCount += kept.length;
    table.duplicateCount = state.dedup?.duplicates ?? 0;
    table.droppedCount += found.dropped.length + extraDropped;
    let entry: PageReport | undefined = report.pages.find((p) => p.page === page);
    if (!entry) {
      entry = { page, url: this.info.url, rows: 0, dropped: 0, ...(this.multi ? { tables: [] } : {}) };
      report.pages.push(entry);
    }
    entry.rows += kept.length;
    entry.dropped += found.dropped.length + extraDropped;
    entry.tables?.push({ name: found.name, rows: kept.length, dropped: found.dropped.length + extraDropped });
    report.pageCount = Math.max(report.pageCount, page);
    report.rowCount = host.rows.length;
    report.duplicateCount = report.tables.find((t) => t.name === this.mirror)?.duplicateCount ?? 0;
    report.droppedCount += found.dropped.length + extraDropped;
  }

  // Pagination

  /** Execute a `paginate` step with local pagination state (supporting nested `paginate` inside loops). */
  private async paginate(
    step: PaginateStep,
    scope: ExecScope,
    origin: Session,
    stepPath: string,
  ): Promise<StopReason> {
    const { host } = this;
    const { recipe } = host;
    const isTopLevel = this.paginateStack.length === 0 && scope.elements.size === 0 && scope.flowStack.length === 0;
    const strategy: PageStrategy =
      isTopLevel && step.mode === host.strategy.kind
        ? host.strategy
        : createStrategy(recipe, paginationFromStep(step), host.vars, host.overrideUrl);
    const limit = isTopLevel ? host.limit : step.limit;
    const delayMs = isTopLevel ? host.delayMs : step.delayMs;
    const timeoutMs = step.timeoutMs ?? host.timeoutMs;
    const tables = this.tables.map((t) => t.table);
    const driving = drivingTarget(step, recipe.lists, tables);
    const drivingTableName = driving?.kind === 'table' ? driving.name : null;
    const drivingListName = driving?.kind === 'list' ? driving.name : null;
    const directOnly = !step.do.some((s) => s.kind === 'each' || s.kind === 'if' || s.kind === 'paginate');

    let targetSelectors: { selectors: SelectorCandidate[]; frame?: SelectorCandidate[] } | null = null;
    const pager: PagerContext = {
      session: origin,
      recipe,
      timeoutMs,
      target: async () => {
        const stored = step.target;
        if (!stored) return null;
        const { healing } = host;
        const target: HealTarget = {
          kind: 'pagination',
          selectors: stored.selectors,
          ...(stored.fingerprint ? { fingerprint: stored.fingerprint } : {}),
        };
        const frame: (HealTarget & { kind: 'frame' }) | null = stored.frame
          ? { kind: 'frame', of: 'pagination', selectors: stored.frame.selectors, ...(stored.frame.fingerprint ? { fingerprint: stored.frame.fingerprint } : {}) }
          : null;
        if (targetSelectors) {
          return (await resolveFramedTarget(origin, recipe, target, frame, { timeoutMs, reuse: targetSelectors })).ref;
        }
        const result = await resolveFramedTarget(origin, recipe, target, frame, {
          ladder: defaultLadder({ enabled: healing.enabled, extra: healing.resolvers }),
          promote: healing.enabled,
          timeoutMs,
        });
        host.report.pagination = {
          candidate: result.ref ? (result.selectors[0] ?? null) : null,
          outcome: result.outcome,
          ...(result.notes.length > 0 ? { notes: result.notes } : {}),
          ...(result.frame ? { frame: result.frame.report } : {}),
        };
        if (isHealed(result.outcome)) host.report.healed++;
        if (isHealed(result.frame?.outcome)) host.report.healed++;
        if (result.frame?.promotion) host.onHealed(this.page)(result.frame.promotion);
        if (result.promotion) host.onHealed(this.page)(result.promotion);
        if (result.ref) targetSelectors = { selectors: result.selectors, ...(result.frame ? { frame: result.frame.selectors } : {}) };
        return result.ref;
      },
      count: async () => {
        if (drivingListName) {
          const listDef = listByName(recipe, drivingListName);
          if (!listDef) return 0;
          const refs = await resolveListElements(origin, recipe, listDef, {
            listCache: this.listCache,
            frameTimeoutMs: timeoutMs,
          });
          return refs.length;
        }
        const state = this.tables.find((t) => t.table.name === (drivingTableName ?? this.lead));
        return countItems(origin, state?.table ?? null, state?.resolved, recipe, this.listCache);
      },
      advancing: () => host.emitter.emit('page.advanced', { page: this.page + 1, kind: strategy.kind }),
      sleep: (ms) => host.sleep(ms),
    };

    this.paginateStack.push(step);
    let previous: PageSummary | null = null;
    let fromIndex: number | undefined;
    let localPage = 1;
    try {
      for (;;) {
        const rowsBefore = host.rows.length;
        const pageScope: ExecScope =
          drivingListName !== null && fromIndex !== undefined
            ? { ...scope, drivingCursor: { list: drivingListName, fromIndex } }
            : scope;
        const paginateBuffer: PaginateBuffer | undefined = directOnly
          ? { drivingTable: drivingTableName, ...(fromIndex !== undefined ? { fromIndex } : {}), collected: [], directOnly: true }
          : undefined;

        await this.runSteps(step.do, {
          owner: '<steps>',
          origin,
          scope: pageScope,
          pathPrefix: stepPath,
          mark: host.windows.mark(),
          ...(paginateBuffer ? { paginateBuffer } : {}),
        });

        const page = this.page;
        let summary: PageSummary;
        if (paginateBuffer) {
          const lead = paginateBuffer.collected.find((e) => e.found.name === drivingTableName);
          const dedup = this.tables.find((t) => t.table.name === drivingTableName)?.dedup;
          summary =
            lead && dedup
              ? {
                  page: localPage,
                  url: this.info.url,
                  firstKey: lead.found.firstRow ? dedup.keyOf(lead.found.firstRow) : null,
                  raw: lead.found.containerCount,
                  kept: lead.fresh.kept.length,
                }
              : { page: localPage, url: this.info.url, firstKey: null, raw: 1, kept: 1 };
        } else {
          const emittedHere = host.rows.length - rowsBefore;
          const totalCount = drivingListName ? await pager.count() : emittedHere;
          const newCount = fromIndex !== undefined ? Math.max(0, totalCount - fromIndex) : totalCount;
          summary = {
            page: localPage,
            url: this.info.url,
            firstKey: null,
            raw: drivingListName ? newCount : Math.max(1, emittedHere),
            kept: drivingListName ? Math.max(newCount, emittedHere) : Math.max(1, emittedHere),
          };
        }

        const verdict = evaluateStop({
          current: summary,
          previous,
          kind: strategy.kind,
          stopRules: step.stopRules,
          limit,
          cap: host.cap,
        });
        if (!verdict.discard) {
          if (paginateBuffer) {
            for (const e of paginateBuffer.collected) await this.emit(e);
          }
          const entry = host.report.pages.find((p) => p.page === page);
          host.emitter.emit('page.done', { page, rows: entry?.rows ?? 0 });
        }
        if (verdict.reason) return verdict.reason;

        if (delayMs > 0) await host.sleep(delayMs);
        host.transition('paginating');
        const advance = await strategy.next(pager, localPage);
        if (advance.kind === 'stop') return advance.reason;
        previous = summary;
        localPage++;
        this.page++;
        if (advance.kind === 'page') {
          fromIndex = undefined;
          host.transition('navigating');
          if (strategy.kind === 'url') this.batch = { url: advance.url ?? advance.info.url, flowsRun: [] };
          await this.loaded(advance.info);
        } else {
          fromIndex = advance.from;
        }
      }
    } finally {
      this.paginateStack.pop();
    }
  }

  // Guards, attention, and recovery

  private only(kind: GuardMatch['kind']): GuardDetector[] {
    return this.host.detectors.filter((d) => d.kind === kind);
  }

  private async guardLoad(landing?: string): Promise<void> {
    const { host } = this;
    if (host.detectors.length === 0) return;
    const live = host.windows.main;
    for (;;) {
      const ctx = (info: PageInfo) => guardContext({ session: live, recipe: host.recipe, info, intendedUrl: landing ?? this.batch.url });
      const match = await detect(host.detectors, 'load', ctx(this.info));
      if (!match) return;
      if (await this.pauseGuard(match, (settled) => detect(this.only(match.kind), 'load', ctx(settled)), landing)) return;
      host.report.finalUrl = this.info.url;
      host.emitter.emit('page.loaded', { page: this.page, url: this.info.url, title: this.info.title, status: this.info.status });
    }
  }

  private async refreshInfo(): Promise<PageInfo> {
    const live = this.host.windows.main;
    const url = await live.url().catch(() => this.info.url);
    const title = await live.title().catch(() => this.info.title);
    this.info = { ...this.info, url, title };
    return this.info;
  }

  private async guardOnFailure(): Promise<boolean> {
    const { host } = this;
    if (host.detectors.length === 0) return false;
    const live = host.windows.main;
    await this.refreshInfo();
    const ctx = (info: PageInfo) => guardContext({ session: live, recipe: host.recipe, info, intendedUrl: this.batch.url });
    const match = await detect(host.detectors, 'load', ctx(this.info));
    if (!match) return false;
    await this.pauseGuard(match, (settled) => detect(this.only(match.kind), 'load', ctx(settled)));
    host.report.finalUrl = this.info.url;
    return true;
  }

  private async pauseGuard(match: GuardMatch, check: (info: PageInfo) => Promise<GuardMatch | null>, landing?: string): Promise<boolean> {
    const { host } = this;
    const live = host.windows.main;
    const from = host.state();
    host.transition('guarded');
    const lease = await host.acquireAttention();
    try {
      let cleared = false;
      if (lease.waited) {
        const url = landing ?? this.batch.url;
        const reloaded = await live.goto(url, { timeoutMs: host.timeoutMs }).catch(() => null);
        const settled = reloaded ?? (await live.settle({ timeoutMs: host.timeoutMs }).catch(() => null));
        if (settled) this.info = settled;
        cleared = settled !== null && (await check(settled).catch(() => match)) === null;
      }
      if (!cleared) await this.guardHeld(match, check, lease);
    } finally {
      lease.release();
    }
    if (landing !== undefined) {
      if (!sameUrl(this.info.url, landing) && !LOGIN_URL_PATTERN.test(pathOf(landing))) this.info = await live.goto(landing, { timeoutMs: host.timeoutMs });
      host.transition(from);
      return false;
    }
    const navigated = await this.recover();
    host.transition(from);
    return navigated;
  }

  private async guardHeld(match: GuardMatch, check: (info: PageInfo) => Promise<GuardMatch | null>, lease: AttentionLease): Promise<void> {
    const { host } = this;
    const { kind, reason } = match;
    const page = this.page;
    const url = this.info.url;
    host.emitter.emit('guard.raised', { kind, page, url, reason });
    host.needAttention({ reason: 'guard', page, url, kind });
    const result = await this.hold({
      kind,
      reason,
      window: host.windows.main,
      url,
      budget: host.budget,
      lease,
      notify: `${kind} guard on page ${page}: ${reason}`,
      check,
      abortMessage: 'the run was aborted while it waited for a guard',
    });
    host.report.guards.push({ kind, page, url, waitedMs: result.waitedMs, cleared: result.cleared });
    if (!result.cleared) {
      host.emitter.emit('guard.timeout', { kind, page, url, waitedMs: result.waitedMs });
      host.resolveAttention('timeout');
      throw new RunFailure('paused', `${kind} guard on page ${page} was not cleared within the guard timeout (${reason}): ${url}`);
    }
    host.emitter.emit('guard.cleared', { kind, page, url, waitedMs: result.waitedMs });
    host.resolveAttention('cleared');
    this.info = result.info;
  }

  private async awaitUser(request: AwaitUserRequest): Promise<void> {
    const { host } = this;
    const { step, window, label } = request;
    if (!(await request.stillNeeded())) return;
    const lease = await host.acquireAttention();
    try {
      if (lease.waited && !(await request.stillNeeded())) return;
      const page = this.page;
      const url = await window.url().catch(() => this.info.url);
      host.needAttention({ reason: 'await-user', page, url, label, flow: request.flow });
      const budget = step.timeoutMs !== undefined ? new GuardBudget(step.timeoutMs) : host.budget;
      const firstCand = step.target && isSelectorTarget(step.target) ? step.target.selectors[0] : undefined;
      const result = await this.hold({
        kind: 'await-user',
        label,
        ...(step.until ? { until: step.until } : {}),
        ...(firstCand ? { target: { strategy: firstCand.strategy, value: firstCand.value } } : {}),
        reason: `waiting for you: ${label}`,
        window,
        url,
        budget,
        lease,
        notify: `${label} (page ${page})`,
        check: async () => ((await request.stillNeeded()) ? true : null),
        settle: async () => this.info,
        abortMessage: `the run was aborted while it waited for the user (${label})`,
      });
      if (!result.cleared) {
        host.resolveAttention('timeout');
        throw new RunFailure('paused', `await-user step "${awaitUserLabel(request.flow, step, request.index)}" of flow "${request.flow}" was not completed within ${step.timeoutMs !== undefined ? `its timeout of ${step.timeoutMs} ms` : 'the guard timeout'}`);
      }
      host.resolveAttention('cleared');
    } finally {
      lease.release();
    }
  }

  private async confirmSubmit(request: ConfirmSubmitRequest): Promise<void> {
    const { host } = this;
    const { window, line, url } = request;
    const lease = await host.acquireAttention();
    try {
      const page = this.page;
      host.needAttention({ reason: 'confirm-submit', page, url, label: request.label, flow: request.flow, line });
      const result = await this.hold({
        kind: 'confirm-submit',
        label: line,
        reason: `the agent wants to submit: ${line}`,
        window,
        url,
        budget: host.budget,
        lease,
        notify: `allow the agent to submit ${line}? (page ${page})`,
        check: async () => true,
        clearOnContinue: true,
        settle: async () => this.info,
        abortMessage: `the run was aborted at the submit confirmation (${line})`,
      }).catch((error: unknown) => {
        host.resolveAttention(error instanceof RunFailure && error.reason === 'aborted' ? 'abort' : 'ended');
        throw error;
      });
      if (!result.cleared) {
        host.resolveAttention('timeout');
        throw new RunFailure('paused', `agent step "${request.label}" of flow "${request.flow}" asked to submit ${line}, and nobody allowed it within the guard timeout`);
      }
      host.resolveAttention('cleared');
    } finally {
      lease.release();
    }
  }

  private async hold(opts: {
    kind: AttentionKind;
    label?: string;
    until?: GuardBannerInfo['until'];
    target?: GuardBannerInfo['target'];
    reason: string;
    window: Session;
    url: string;
    budget: GuardBudget;
    lease: AttentionLease;
    notify: string;
    check: (info: PageInfo) => Promise<unknown>;
    clearOnContinue?: boolean;
    settle?: () => Promise<PageInfo>;
    abortMessage: string;
  }): Promise<WaitResult> {
    const { host } = this;
    const { window, budget, lease } = opts;
    await quietly(() => window.focus());
    await quietly(() =>
      (host.notify ?? new NoopNotify()).notify({ title: `webscoop: ${host.recipe.name} needs you`, body: opts.notify, urgency: 'critical' }),
    );
    const recheck = new Recheck();
    const waitAbort = new AbortController();
    const onRunAbort = () => waitAbort.abort();
    host.signal?.addEventListener('abort', onRunAbort, { once: true });
    if (host.signal?.aborted) waitAbort.abort();
    let userAborted = false;
    let hooks: GuardBannerHooks | null = null;
    let offSignal = () => {};
    const banner = host.banner;
    try {
      let continued = false;
      let allowed = false;
      const onContinue = () => {
        continued = true;
        if (opts.clearOnContinue) allowed = true;
        recheck.trigger();
      };
      const onAbort = () => {
        userAborted = true;
        waitAbort.abort();
      };
      offSignal = lease.onSignal((sent) => (sent === 'continue' ? onContinue() : onAbort()));
      if (banner && !budget.exhausted) {
        hooks = await banner
          .show(window, {
            kind: opts.kind,
            ...(opts.label ? { label: opts.label } : {}),
            ...(opts.until ? { until: opts.until } : {}),
            ...(opts.target ? { target: opts.target } : {}),
            reason: opts.reason,
            page: this.page,
            url: opts.url,
            deadline: Date.now() + budget.remainingMs,
            ...(window !== host.windows.main ? { popup: true } : {}),
          })
          .catch(() => null);
        hooks?.onContinue(onContinue);
        hooks?.onAbort(onAbort);
      }
      const check = opts.clearOnContinue ? async (info: PageInfo) => (allowed ? null : opts.check(info)) : opts.check;
      return await waitForClear(check, window, {
        budget,
        signal: waitAbort.signal,
        recheck,
        onTick: async () => {
          if (continued) {
            continued = false;
            lease.stillBlocked();
          }
          await this.checkpoint();
        },
        ...(opts.settle ? { settle: opts.settle } : {}),
        ...(host.pollMs !== undefined ? { pollMs: host.pollMs } : {}),
      });
    } catch (error) {
      if (userAborted) throw new RunFailure('aborted', opts.abortMessage);
      throw error;
    } finally {
      offSignal();
      host.signal?.removeEventListener('abort', onRunAbort);
      if (hooks) await quietly(() => banner!.hide());
    }
  }

  async recover(): Promise<boolean> {
    const { host } = this;
    const activePaginate = this.paginateStack[this.paginateStack.length - 1];
    const mode = activePaginate?.mode;
    if ((mode === 'next' || mode === 'more') && this.page >= 2) {
      throw new RunFailure('pagination-lost', `the page state of page ${this.page} cannot be rebuilt after an interruption, since ${mode} pagination reached it by clicking; rows of earlier pages are kept`);
    }
    const live = host.windows.main;
    const flows = [...this.batch.flowsRun];
    const current = await live.url().catch(() => '');
    if (flows.length === 0 && sameUrl(current, this.batch.url)) return false;
    host.transition('navigating');
    const info = await live.goto(this.batch.url, { timeoutMs: host.timeoutMs });
    this.batch.flowsRun = [];
    await this.loaded(info);
    for (const name of flows) await this.calledFlow(name, EMPTY_EXEC_SCOPE, live, `recover:${name}`);
    return true;
  }
}

/** Side effects such as notifications must never fail the run. */
export async function quietly(fn: () => Promise<void> | undefined): Promise<void> {
  try {
    await fn();
  } catch {
    // Ignored on purpose.
  }
}

function pathOf(url: string): string {
  try {
    return new URL(url).pathname;
  } catch {
    return url;
  }
}

export function sameUrl(a: string, b: string): boolean {
  try {
    return new URL(a).href === new URL(b).href;
  } catch {
    return a === b;
  }
}
