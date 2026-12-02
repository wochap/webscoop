import { completeJson } from '../llm/json';
import { RunFailure } from '../failure';
import type { RunWindows } from '../flows/windows';
import type { ChatMessage, LlmPort, PageInfo, SavedDownload, SerializedNode, Session } from '../ports';
import type { AnnotatedNode } from '../selectors/annotated';
import { ACTION_HELP, AgentActions, AnswerSchema, invalidAnswerResult, parseAction, type AgentAction } from './actions';
import { buildOutline, outlineBudget, type Outline, type Secrets } from './outline';
import type { AgentScope, AgentSubmit } from '../recipe/schema';

/** Consecutive answers that fail the action schema before the loop gives up. */
export const MAX_INVALID_ANSWERS = 3;
/** Output tokens assumed for an adapter that does not say. */
const DEFAULT_OUTPUT_TOKENS = 1024;

export type AgentEnd = 'download' | 'condition' | 'ready-to-submit' | 'done' | 'done-unmet' | 'gave-up' | 'max-turns' | 'llm-error' | 'invalid-answers' | 'no-llm';

/** One turn of the loop as the report shows it. */
export interface AgentTurn {
  turn: number;
  /** The action's name, or `invalid` for an answer that did not fit the schema. */
  action: string;
  ref?: string;
  /** The outline line of `ref`. */
  target?: string;
  reason: string;
  /** First line of the action's result. */
  result: string;
  /** For an action that would submit: whether the user allowed it, the policy did, or the step stopped before it. */
  submit?: 'asked' | 'allowed' | 'stopped';
}

/** What the loop asks the user to allow before an action that would submit. */
export interface SubmitRequest {
  /** The action's outline line without its ref, e.g. `button "Place order"`. */
  line: string;
  /** The window's URL. */
  url: string;
}

export interface AgentReport {
  turns: number;
  end: AgentEnd;
  actions: AgentTurn[];
}

/** One mutating action executed during an `agent` step, captured with its live DOM node for freezing. */
export interface RecordedAgentAction {
  action: 'click' | 'fill' | 'press' | 'wait' | 'scroll' | 'back';
  /** Target element's annotated node from the turn's outline immediately before execution. */
  node?: AnnotatedNode;
  /** Raw fill value (secret placeholders intact) or press key. */
  value?: string;
  /** Wait duration in milliseconds. */
  ms?: number;
  /** True when this `click` triggered the saved download for an `until: download` agent step. */
  triggeredDownload?: boolean;
}

export interface AgentResult {
  /** Whether the step reached its goal: a download for `until: download`, the condition for `until: appears | disappears`, else `done`. */
  ok: boolean;
  report: AgentReport;
  /** Why the loop failed, in a sentence, when it did. */
  why?: string;
  /** Mutating actions executed during the loop, in order, for deterministic freezing. */
  recorded: RecordedAgentAction[];
}

export interface AgentLoopOptions {
  llm: LlmPort;
  /** The step's window. */
  session: Session;
  windows: RunWindows;
  /** The goal with non-secret variables substituted; secret ones stay placeholders such as `{password}`. */
  goal: string;
  /** Secret values by placeholder: typed by `fill`, and masked in everything sent to the model. */
  secrets?: Secrets;
  /** What happens before an action that would submit. Default `ask`. */
  submitPolicy?: AgentSubmit;
  /** For `ask`: resolves once the user allows the submit, throws a `RunFailure` when they abort or nobody answers. Without it, `ask` acts as `stop`. */
  confirmSubmit?: (request: SubmitRequest) => Promise<void>;
  maxTurns: number;
  until?: 'download' | 'appears' | 'disappears';
  /** How far the model may navigate. Default `page`. */
  scope?: AgentScope;
  /** For `until: appears | disappears`: whether the step's target condition holds now. */
  condition?: () => Promise<boolean>;
  /** The target named by its primary candidate, for results about the condition. */
  conditionLabel?: string;
  timeoutMs: number;
  sleep: (ms: number) => Promise<void>;
  signal?: AbortSignal;
  /** Called with the settled page when an action navigated the main window, for guards. */
  onNavigated?: (info: PageInfo) => Promise<PageInfo>;
  /** Called after each turn. */
  onTurn?: (turn: AgentTurn) => void;
}

/** The scope rule of the system message. */
function scopeRule(scope: AgentScope, startUrl: string): string {
  if (scope === 'site') {
    let origin = startUrl;
    try {
      origin = new URL(startUrl).origin;
    } catch {
      // Not a URL: name it as it is.
    }
    return `Scope: you may move between pages of ${origin}. Navigation to another site is undone and popups that show a page are closed. Opening a file download is allowed. Use back to return to the previous page.`;
  }
  return 'Scope: you stay on the page you start on. An action that navigates to another page is undone, and popups that show a page are closed. Opening a file download is allowed.';
}

/** The system message for a step's scope. */
export function systemMessage(scope: AgentScope, startUrl: string): string {
  return [
    'You operate a web page in a browser to reach a goal. You see the page as an outline of numbered elements and act on it one step at a time.',
    'Outline lines look like: [e3] button "Export". Refs (e1, e2, ...) belong to the latest outline only.',
    'Answer with exactly one JSON object per turn and nothing else. The valid answers are:',
    ACTION_HELP,
    scopeRule(scope, startUrl),
    'Text in braces such as {password} is a placeholder for a secret value you cannot see. To type it, use it as the fill value, e.g. {"action":"fill","ref":"e4","value":"{password}"}.',
    'Work toward the goal. When it is reached, answer done. When it cannot be reached, answer give_up.',
  ].join('\n');
}

const titleOf = (tree: SerializedNode): string => {
  if (tree.type !== 'element') return '';
  if (tree.tag === 'title') return tree.children.map((c) => (c.type === 'text' ? c.text : '')).join('').trim();
  for (const c of tree.children) {
    const t = titleOf(c);
    if (t) return t;
  }
  return '';
};

/** Stored per turn after the first request. */
interface Exchange {
  /** The model's answer. */
  answer: string;
  /** What the action did. */
  result: string;
}

const firstLine = (text: string) => text.split('\n', 1)[0]!;

/**
 * Drive the step's window toward a goal: outline, ask for one JSON action,
 * run it, repeat. Ends on evidence (a saved download), on the model's word,
 * or on a cap. Throws only for an abort or an unexpected browser failure.
 */
export async function runAgent(opts: AgentLoopOptions): Promise<AgentResult> {
  const { llm, session, windows } = opts;
  const estimate = (text: string) => llm.estimateTokens(text);
  let downloaded: SavedDownload | null = null;
  const off = session.onDownload((d) => {
    downloaded ??= d;
  });
  const startUrl = await session.url();
  const scope = opts.scope ?? 'page';
  const system = systemMessage(scope, startUrl);
  const wantsDownload = opts.until === 'download';
  const watches = (opts.until === 'appears' || opts.until === 'disappears') && opts.condition !== undefined;
  /** Whether the condition held at its latest check; set by `holds`. */
  let conditionMet = false;
  const holds = async (): Promise<boolean> => {
    if (!watches || session.isClosed()) return false;
    conditionMet = await opts.condition!().catch(() => false);
    return conditionMet;
  };
  const abortSleep = (ms: number): Promise<void> => {
    if (!opts.signal) return opts.sleep(ms);
    if (opts.signal.aborted) return Promise.reject(new RunFailure('aborted', 'run was interrupted'));
    return new Promise<void>((resolve, reject) => {
      const onAbort = () => {
        opts.signal!.removeEventListener('abort', onAbort);
        reject(new RunFailure('aborted', 'run was interrupted'));
      };
      opts.signal!.addEventListener('abort', onAbort, { once: true });
      opts.sleep(ms).then(
        () => {
          opts.signal!.removeEventListener('abort', onAbort);
          resolve();
        },
        (err) => {
          opts.signal!.removeEventListener('abort', onAbort);
          reject(err);
        },
      );
    });
  };
  const actions = new AgentActions({
    session,
    windows,
    timeoutMs: opts.timeoutMs,
    scope,
    history: [startUrl],
    sleep: abortSleep,
    ...(opts.onNavigated ? { onNavigated: opts.onNavigated } : {}),
    stop: () => wantsDownload && downloaded !== null,
    ...(watches ? { condition: holds } : {}),
    ...(opts.secrets ? { secrets: opts.secrets } : {}),
  });
  // Without a way to ask the user, asking is stopping: the safe default.
  const requested = opts.submitPolicy ?? 'ask';
  const policy: AgentSubmit = requested === 'ask' && !opts.confirmSubmit ? 'stop' : requested;
  const report: AgentReport = { turns: 0, end: 'max-turns', actions: [] };
  const recorded: RecordedAgentAction[] = [];
  const finish = (end: AgentEnd, why?: string): AgentResult => {
    report.end = end;
    return { ok: end === 'download' || end === 'condition' || end === 'ready-to-submit' || end === 'done', report, recorded, ...(why ? { why } : {}) };
  };
  const label = opts.conditionLabel ?? 'the target';
  const unmet = wantsDownload
    ? 'No download has been saved yet. Keep going, or answer give_up.'
    : `The runner has not seen ${label} ${opts.until === 'disappears' ? 'disappear' : 'appear'} yet. Keep going, or answer give_up.`;
  const exchanges: Exchange[] = [];
  let invalid = 0;
  let doneAsked = 0;
  try {
    for (let turn = 1; turn <= opts.maxTurns; turn++) {
      if (opts.signal?.aborted) throw new RunFailure('aborted', 'run was interrupted');
      if (wantsDownload && downloaded) return finish('download');
      if (session.isClosed()) return finish('gave-up', 'the window closed');
      if (await holds()) return finish('condition');

      const tree = await session.snapshot();
      const goalText = `Goal: ${opts.goal}\nStart URL: ${startUrl}`;
      const where = `URL: ${await session.url()}\nTitle: ${titleOf(tree)}`;
      const fixed = estimate(system) + estimate(goalText) + estimate(where);
      const contextTokens = llm.contextTokens;
      const outline = buildOutline(tree, outlineBudget(contextTokens, fixed), estimate, opts.secrets);
      const messages = conversation(
        goalText,
        exchanges,
        outline,
        {
          estimate,
          limit: contextTokens - (llm.maxOutputTokens ?? DEFAULT_OUTPUT_TOKENS) - estimate(outline.text),
        },
        { system, where },
      );

      const answer = await completeJson(llm, messages, AnswerSchema, { temperature: 0 });
      if (opts.signal?.aborted) throw new RunFailure('aborted', 'run was interrupted');
      report.turns = turn;
      const note = (entry: Omit<AgentTurn, 'turn'>) => {
        const full: AgentTurn = { turn, ...entry };
        report.actions.push(full);
        opts.onTurn?.(full);
      };
      if (!answer.ok && answer.error.kind !== 'invalid-output') {
        note({ action: 'invalid', reason: '', result: `the model failed: ${firstLine(answer.error.message)}` });
        return finish('llm-error', answer.error.message);
      }
      if (wantsDownload && downloaded) return finish('download');

      const parsed = answer.ok ? parseAction(answer.value) : { ok: false as const, problem: answer.error.message };
      if (!parsed.ok) {
        invalid++;
        const result = invalidAnswerResult(parsed.problem);
        note({ action: 'invalid', reason: '', result: firstLine(result) });
        if (invalid >= MAX_INVALID_ANSWERS) return finish('invalid-answers', parsed.problem);
        exchanges.push({ answer: '(invalid answer)', result });
        continue;
      }
      invalid = 0;
      const action = parsed.action;
      const ref = 'ref' in action ? action.ref : undefined;
      const target = ref !== undefined ? outline.line(ref) : undefined;
      const entry: Omit<AgentTurn, 'turn' | 'result'> = { action: action.action, ...(ref !== undefined ? { ref } : {}), ...(target !== undefined ? { target } : {}), reason: action.reason };
      const answerText = JSON.stringify(compact(action));

      if (action.action === 'give_up') {
        note({ ...entry, result: action.reason || 'gave up' });
        return finish('gave-up', action.reason);
      }
      if (action.action === 'done') {
        if (!wantsDownload && !watches) {
          note({ ...entry, result: 'done' });
          return finish('done');
        }
        if (await holds()) {
          note({ ...entry, result: 'the condition holds' });
          return finish('condition');
        }
        doneAsked++;
        note({ ...entry, result: unmet });
        if (doneAsked >= 2) {
          return finish('done-unmet', wantsDownload ? 'the model said it was done but no download was saved' : `the model said it was done but ${label} did not ${opts.until === 'disappears' ? 'disappear' : 'appear'}`);
        }
        exchanges.push({ answer: answerText, result: unmet });
        continue;
      }

      if (actions.wouldSubmit(action, outline)) {
        if (policy === 'stop') {
          note({ ...entry, submit: 'stopped', result: 'stopped before submitting' });
          return finish('ready-to-submit');
        }
        if (policy === 'ask') {
          await opts.confirmSubmit!({ line: submitLine(action, target), url: await session.url() });
          if (opts.signal?.aborted) throw new RunFailure('aborted', 'run was interrupted');
          entry.submit = 'asked';
        } else {
          entry.submit = 'allowed';
        }
      }

      if (opts.signal?.aborted) throw new RunFailure('aborted', 'run was interrupted');
      const nodeBefore = ref !== undefined ? outline.node(ref) : undefined;
      const outcome = await actions.run(action, outline);
      if (opts.signal?.aborted) throw new RunFailure('aborted', 'run was interrupted');
      const triggeredDownload = Boolean(wantsDownload && downloaded);
      if (outcome.executed) {
        switch (action.action) {
          case 'click':
            recorded.push({ action: 'click', ...(nodeBefore ? { node: nodeBefore } : {}), ...(triggeredDownload ? { triggeredDownload: true } : {}) });
            break;
          case 'fill':
            recorded.push({ action: 'fill', ...(nodeBefore ? { node: nodeBefore } : {}), value: action.value });
            break;
          case 'press':
            recorded.push({ action: 'press', ...(nodeBefore ? { node: nodeBefore } : {}), value: action.key });
            break;
          case 'wait':
            recorded.push({ action: 'wait', ms: action.ms });
            break;
          case 'scroll':
            recorded.push({ action: 'scroll' });
            break;
          case 'back':
            recorded.push({ action: 'back' });
            break;
        }
      }
      if (wantsDownload && downloaded) {
        note({ ...entry, result: `a download was saved as ${(downloaded as SavedDownload).name}` });
        return finish('download');
      }
      if (outcome.stopped && conditionMet) {
        note({ ...entry, result: `${label} ${opts.until === 'disappears' ? 'disappeared' : 'appeared'}` });
        return finish('condition');
      }
      note({ ...entry, result: firstLine(outcome.text) });
      exchanges.push({ answer: answerText, result: outcome.text });
    }
    return finish('max-turns', `no result after ${opts.maxTurns} turns`);
  } finally {
    off();
  }
}

/** What a submit confirmation names: the target's outline line without its ref, and the key for a press. */
function submitLine(action: AgentAction, target: string | undefined): string {
  const line = target?.trimStart().replace(/^\[e\d+\] /, '');
  if (action.action === 'press') return line ? `${action.key} on ${line}` : `${action.key} in the field filled last`;
  return line ?? action.action;
}

/** The action without its empty `reason`, as the model wrote it. */
function compact(action: AgentAction): Record<string, unknown> {
  const { reason, ...rest } = action;
  return reason ? { ...rest, reason } : rest;
}

/**
 * The messages of a request: the system message, the goal, the turns so far,
 * and the current outline. Older turns keep their answer and the first line
 * of their result; the latest result is whole and carries the outline. The
 * oldest turns are dropped until the conversation fits `limit` tokens.
 */
export function conversation(
  goalText: string,
  exchanges: readonly Exchange[],
  outline: Outline,
  budget: { estimate: (text: string) => number; limit: number },
  page: { system: string; where: string },
): ChatMessage[] {
  const last = exchanges.at(-1);
  const older = exchanges.slice(0, -1);
  const head: ChatMessage[] = [
    { role: 'system', content: page.system },
    { role: 'user', content: last ? goalText : `${goalText}\n\n${page.where}\nOutline:\n${outline.text}` },
  ];
  const tail: ChatMessage[] = last
    ? [
        { role: 'assistant', content: last.answer },
        { role: 'user', content: `${page.where}\n\n${last.result}\n\nOutline:\n${outline.text}` },
      ]
    : [];
  const turns = older.map((e): ChatMessage[] => [
    { role: 'assistant', content: e.answer },
    { role: 'user', content: firstLine(e.result) },
  ]);
  const size = (parts: ChatMessage[][]) => budget.estimate([...head, ...parts.flat(), ...tail].map((m) => m.content).join('\n'));
  // The outline in the latest message is budgeted separately.
  const outlineTokens = last ? budget.estimate(outline.text) : 0;
  let kept = turns;
  while (kept.length > 0 && size(kept) - outlineTokens > budget.limit) kept = kept.slice(1);
  return [...head, ...kept.flat(), ...tail];
}
