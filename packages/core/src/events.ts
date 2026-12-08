import type { AgentEnd, AgentTurn } from './agent/loop';
import type { HealOutcome } from './healing/types';
import type { StopReason } from './pagination/types';
import type { StepReport } from './flows/replay';
import type { Fingerprint, FieldType, GuardKind, PaginationKind, SelectorCandidate, StepKind } from './recipe/schema';

export type FieldStatus = 'ok' | 'healed' | 'partial' | 'missing';

export type Row = Record<string, unknown> & { _page: number; _index: number };

/**
 * `paused`: a guard or an `await-user` step was not cleared within its timeout.
 * `flow-loop`: a reactive flow fired more than its `maxRetries` between two extractions.
 * `pagination-lost`: the page state could not be rebuilt on a later page of click pagination.
 */
export type FailureReason = 'missing-required' | 'invalid-input' | 'timeout' | 'aborted' | 'paused' | 'cold' | 'flow-loop' | 'pagination-lost' | 'error';

export type FlowKind = 'called' | 'reactive';
export type FlowOutcome = 'ok' | 'failed';

/** One run of a flow: called from the sequence, or fired by its trigger. */
export interface FlowRunReport {
  name: string;
  kind: FlowKind;
  /** Page number the flow ran on. */
  page: number;
  outcome: FlowOutcome;
  /** For a reactive flow, the URL of the window its trigger matched in. */
  window?: string;
  steps: StepReport[];
}

/** One guard occurrence: a page that asked for a human. */
export interface GuardEntry {
  kind: GuardKind;
  page: number;
  /** URL where the guard was detected. */
  url: string;
  /** How long the run waited for the guard to clear. */
  waitedMs: number;
  /** False when the guard timeout elapsed first. */
  cleared: boolean;
}

export interface FieldReport {
  name: string;
  type: FieldType;
  optional: boolean;
  /** Index into the field's selector list of the candidate that resolved, or null when none did. */
  candidateIndex: number | null;
  candidate: SelectorCandidate | null;
  /** Which rung of the healing ladder resolved the field. */
  outcome: HealOutcome;
  status: FieldStatus;
  /** Containers (0-based, in extraction order before dropping) where the field resolved nothing. */
  missingRows: number[];
  /** Why healing rungs declined the field, such as the model's reason for picking nothing. */
  notes?: string[];
}

/** How an item container (and its list parent) resolved. */
export interface ItemReport {
  candidateIndex: number | null;
  candidate: SelectorCandidate | null;
  count: number;
  outcome: HealOutcome;
  /** Why healing rungs declined the item container. */
  notes?: string[];
  /** How the list parent (`item.within`) resolved, for a table that has one. */
  within?: {
    candidateIndex: number | null;
    candidate: SelectorCandidate | null;
    outcome: HealOutcome;
    notes?: string[];
  };
}

/** How a frame target (the `<iframe>` a table, step, or pagination target resolves in) resolved. */
export interface FrameReport {
  candidateIndex: number | null;
  candidate: SelectorCandidate | null;
  outcome: HealOutcome;
  /** Why healing rungs declined the frame, or that its document did not load. */
  notes?: string[];
}

/** One table of the run: its counts and how its targets resolved. */
export interface TableReport {
  name: string;
  /** Rows emitted. */
  rowCount: number;
  /** Rows dropped because an earlier page already had them. */
  duplicateCount: number;
  /** Rows dropped because a required field resolved nothing on them. */
  droppedCount: number;
  /** Null for a table without an item block, or before the table first resolved. */
  item: ItemReport | null;
  fields: FieldReport[];
  /** How the table's frame resolved, for a table with `frame`. */
  frame?: FrameReport;
}

export interface RunReport {
  recipe: string;
  startedAt: string;
  endedAt: string;
  durationMs: number;
  finalUrl: string | null;
  pageCount: number;
  /** Rows emitted, across every table. */
  rowCount: number;
  /** Every table, in recipe order. */
  tables: TableReport[];
  /** The primary table's item container (the first table's, without one); kept as a mirror of `tables`. */
  item: ItemReport | null;
  /** The primary table's fields (the first table's, without one); kept as a mirror of `tables`. */
  fields: FieldReport[];
  /** How the pagination target resolved, when the run needed it. */
  pagination: {
    candidate: SelectorCandidate | null;
    outcome: HealOutcome;
    notes?: string[];
    /** How the target's frame resolved, for a target with `frame`. */
    frame?: FrameReport;
  } | null;
  /** Rows of the primary table dropped because an earlier page already had them; per table counts are in `tables`. */
  duplicateCount: number;
  /** Rows dropped because a required field resolved nothing on them, across every table. */
  droppedCount: number;
  /** Why the page loop ended, or null when the run failed before it did. */
  stopReason: StopReason | null;
  /** Every extracted page: its URL and the rows it contributed after dedup. */
  pages: PageReport[];
  warnings: string[];
  /** Targets (item container, fields, pagination target, step targets) resolved by a rung other than their first candidate. */
  healed: number;
  /** Path the promoted recipe was written to, or null when it was not written. */
  savedTo: string | null;
  /** Every guard raised during the run, in order. */
  guards: GuardEntry[];
  /** Every step replay, in the order it ran; a step appears once per run of its flow. */
  steps: StepReport[];
  /** Every flow run, in the order it started, each with its steps. */
  flows: FlowRunReport[];
  /** Every file the run saved, in the order it was settled. */
  downloads: DownloadReport[];
  /** Every capture of the recipe, in recipe order. */
  captures: CaptureReport[];
}

/** `ok`: the rows reach the count; `partial`: some rows, fewer than the count; `missing`: none. */
export type CaptureStatus = 'ok' | 'partial' | 'missing';

export interface CaptureReport {
  name: string;
  count: number;
  optional: boolean;
  /** Unique URLs matched. */
  rows: number;
  status: CaptureStatus;
}

/** A unique request URL a capture matched. */
export type CaptureRow = Row & {
  url: string;
  method: string;
  /** Null when the request failed or got no response before the run ended. */
  status: number | null;
  /** `content-type` without parameters, null without a response. */
  mime: string | null;
  /** URL of the document of the frame that made the request, null when unknown. */
  frame: string | null;
};

/** A file a run saved in the download directory. */
export interface DownloadReport {
  /** Page the file was saved on. */
  page: number;
  /** Absolute path. */
  file: string;
  name: string;
  /** Source URL. */
  url: string;
  bytes: number;
  /** The `download` step that took the file, or null for a download no step waited for. */
  step: { flow: string; index: number; label?: string } | null;
}

export interface PageReport {
  page: number;
  url: string;
  /** Rows emitted for this page, across every table. */
  rows: number;
  /** Rows dropped on this page because a required field resolved nothing on them. */
  dropped: number;
  /** Per table counts, for a recipe with several tables. */
  tables?: { name: string; rows: number; dropped: number }[];
}

/** What a re-pick asks the user about. */
export interface RepickInfo {
  page: number;
  /** Table the field belongs to. */
  table: string;
  /** Field name, `item`, or `pagination`. */
  target: string;
  oldSelector: SelectorCandidate;
  fingerprint: Fingerprint | null;
}

/** Why a run needs the user in the browser. */
export type AttentionReason = 'guard' | 'repick' | 'await-user' | 'confirm-submit';

/** How an attention need ended: the guard cleared or timed out (or the `await-user` condition held), the re-pick was answered, or the run ended first. */
export type AttentionOutcome = 'cleared' | 'timeout' | 'picked' | 'skip' | 'abort' | 'ended';

export interface RunEvents {
  /** The browser opened; `pid` is its main process id when known. */
  'browser.started': { pid?: number };
  'run.start': { recipe: string; url: string; profileDir: string; at: string };
  'page.loaded': { page: number; url: string; title: string; status: number | null };
  'guard.raised': { kind: GuardKind; page: number; url: string; reason: string };
  'guard.cleared': { kind: GuardKind; page: number; url: string; waitedMs: number };
  'guard.timeout': { kind: GuardKind; page: number; url: string; waitedMs: number };
  /** A step started running; `flow` names its flow. */
  'step.started': { page: number; flow: string; index: number; kind: StepKind; label?: string; goal?: string; maxTurns?: number; summary: string };
  /** A step ran; `step.outcome` is `ok` or `healed`; `step.flow` names its flow. */
  'step.replayed': { page: number; step: StepReport };
  /** An optional step found no target (or could not run) and was left out. */
  'step.skipped': { page: number; step: StepReport };
  /** An `agent` step took a turn: one action of the model, as soon as it ran. */
  'agent.action': { page: number; flow: string; index: number; label?: string; turn: AgentTurn };
  /** An `agent` step's loop ended; `end` says why. Emitted before the step's own `step.replayed` or `step.skipped`. */
  'agent.ended': { page: number; flow: string; index: number; label?: string; turns: number; end: AgentEnd };
  'field.resolved': { page: number; table: string; field: FieldReport };
  'field.healed': {
    page: number;
    /** Table of a field, item container, or list parent target. */
    table?: string;
    /** Field name, `item`, `pagination`, or a step's label or `step:N`. */
    target: string;
    outcome: HealOutcome;
    oldPrimary: SelectorCandidate;
    newPrimary: SelectorCandidate;
  };
  'repick.requested': RepickInfo;
  'repick.resolved': { page: number; table: string; target: string; result: 'picked' | 'skip' | 'abort' };
  /** Rows of a page are emitted table by table, in recipe order. */
  'row.emitted': { page: number; table: string; row: Row };
  'page.done': { page: number; rows: number };
  /** Emitted right before the action that loads page `page`. */
  'page.advanced': { page: number; kind: PaginationKind };
  /** Emitted once, when the page loop ends; `page` is the last page extracted. */
  'pagination.stopped': { page: number; reason: StopReason };
  'recipe.saved': { path: string };
  /** A file was saved under its final name: once a `download` step took it, or at the end of the run for one no step took. */
  'download.saved': DownloadReport;
  /** A capture row is complete: its first request got a response or failed, or the run ended. Emitted in completion order; `_index` follows request order. */
  'capture.matched': { capture: string; row: CaptureRow };
  /** A flow started: called from the sequence or fired by its trigger; `window` is the trigger's window URL for a reactive flow. */
  'flow.started': { flow: string; kind: FlowKind; page: number; window?: string };
  'flow.done': { flow: string; kind: FlowKind; page: number; outcome: FlowOutcome };
  /** Right after `guard.raised` or `repick.requested`, or when an `await-user` step waits; `url` is the URL of the window that needs the user. */
  'attention.needed': { reason: AttentionReason; page: number; url: string; kind?: GuardKind; table?: string; target?: string; label?: string; flow?: string; line?: string };
  /** Exactly once for every `attention.needed`, before `run.done` or `run.failed`. */
  'attention.resolved': { reason: AttentionReason; outcome: AttentionOutcome };
  'run.done': { report: RunReport };
  'run.failed': { reason: FailureReason; message: string; fields?: string[]; report: RunReport };
  /** After `run.done` or `run.failed`, when the browser had opened. */
  'browser.closed': Record<string, never>;
}

export type RunEventName = keyof RunEvents;

export const RUN_EVENT_NAMES: readonly RunEventName[] = [
  'browser.started',
  'run.start',
  'page.loaded',
  'guard.raised',
  'guard.cleared',
  'guard.timeout',
  'flow.started',
  'flow.done',
  'step.started',
  'step.replayed',
  'step.skipped',
  'agent.action',
  'agent.ended',
  'field.resolved',
  'field.healed',
  'repick.requested',
  'repick.resolved',
  'row.emitted',
  'page.done',
  'page.advanced',
  'pagination.stopped',
  'recipe.saved',
  'download.saved',
  'capture.matched',
  'attention.needed',
  'attention.resolved',
  'run.done',
  'run.failed',
  'browser.closed',
];

type Listener<P> = (payload: P) => void;
type AnyListener<E> = <K extends keyof E>(name: K, payload: E[K]) => void;

/** Synchronous, typed, in-process event emitter. Listener errors do not affect the emitter's owner. */
export class Emitter<E extends object> {
  private readonly listeners = new Map<keyof E, Set<Listener<never>>>();
  private readonly anyListeners = new Set<AnyListener<E>>();

  on<K extends keyof E>(name: K, listener: Listener<E[K]>): () => void {
    let set = this.listeners.get(name);
    if (!set) this.listeners.set(name, (set = new Set()));
    set.add(listener as Listener<never>);
    return () => set.delete(listener as Listener<never>);
  }

  onAny(listener: AnyListener<E>): () => void {
    this.anyListeners.add(listener);
    return () => this.anyListeners.delete(listener);
  }

  emit<K extends keyof E>(name: K, payload: E[K]): void {
    for (const listener of this.listeners.get(name) ?? []) {
      try {
        (listener as Listener<E[K]>)(payload);
      } catch {
        // A faulty subscriber must not change runner behavior.
      }
    }
    for (const listener of this.anyListeners) {
      try {
        listener(name, payload);
      } catch {
        // Same as above.
      }
    }
  }
}

export class RunEmitter extends Emitter<RunEvents> {}

export interface RecordedEvent<K extends RunEventName = RunEventName> {
  name: K;
  payload: RunEvents[K];
}

/** Record every event from an emitter, for tests and diagnostics. */
export function recordEvents(emitter: RunEmitter) {
  const events: RecordedEvent[] = [];
  const stop = emitter.onAny((name, payload) => events.push({ name, payload }));
  return {
    events,
    stop,
    names: () => events.map((e) => e.name),
    /** Event names with consecutive repeats collapsed, e.g. `field.resolved` x5 becomes one entry. */
    sequence: () => events.map((e) => e.name).filter((name, i, all) => i === 0 || all[i - 1] !== name),
    of: <K extends RunEventName>(name: K): RunEvents[K][] =>
      events.filter((e) => e.name === name).map((e) => e.payload as RunEvents[K]),
  };
}
