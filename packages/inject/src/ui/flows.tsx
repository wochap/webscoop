import { Fragment, useEffect, useRef, useState, type HTMLAttributes, type ReactNode, type RefObject } from 'react';
import { DEFAULT_MAX_RETRIES, DEFAULT_MAX_TURNS, STEP_KINDS, isDraftRefTarget, isDraftSelectorTarget, popupClosedReason, templateVariables, type AgentSubmit, type Draft, type DraftFlow, type DraftStep, type LoadingSuggestion, type StepPatch, type VarValue } from '@webscoop/core/page';
import type { StepRef } from '../store';
import { useActions, useSnapshot } from './context';
import { Dropdown, type DropdownOption } from './dropdown';
import { ZeroMatchWarning } from './fields';
import { dropIndex, lineClass, rowHeader, useDragList, type DragRowState } from './drag';
import { FrameBadge } from './frame';
import { Icon, type IconName } from './icons';
import { Toggle } from './items';
import { Section } from './section';
import { SelectorChip } from './selector-chip';
import { Textarea } from './textarea';
import { Tooltip } from './tooltip';
import { Kbd } from './shell';
import { KeyCaps, PRESS_KEY_HINT, PressKeyField } from './press-key';
import { TargetEditor, sameRef } from './target-editor';
import { TimeoutLine, formatTimeout } from './timeout-line';
import { useClickOutside } from './use-click-outside';

type StepKind = DraftStep['kind'];
type WaitMode = 'delay' | 'appears' | 'disappears' | 'networkidle' | 'response';

function waitModeOf(step: DraftStep): WaitMode {
  if (step.until === 'appears' || step.until === 'disappears' || step.until === 'networkidle' || step.until === 'response') return step.until;
  if (step.target) return 'appears';
  return 'delay';
}

const WAIT_MODE_OPTIONS: readonly DropdownOption<WaitMode>[] = [
  { value: 'delay', glyph: <Icon name="timer" size={12} />, name: 'Delay (ms)', hint: 'fixed ms' },
  { value: 'appears', glyph: <Icon name="eye" size={12} />, name: 'Element appears', hint: 'visible' },
  { value: 'disappears', glyph: <Icon name="eye-slash" size={12} />, name: 'Element disappears', hint: 'detached or hidden' },
  { value: 'networkidle', glyph: <Icon name="globe" size={12} />, name: 'Network idle', hint: 'no requests' },
  { value: 'response', glyph: <Icon name="brackets-curly" size={12} />, name: 'Response URL', hint: 'regex' },
];

const KIND_ICON: Record<StepKind, IconName> = {
  click: 'cursor-click',
  fill: 'textbox',
  press: 'keyboard',
  wait: 'hourglass-medium',
  'await-user': 'hand',
  download: 'download-simple',
  agent: 'sparkle',
  extract: 'table',
  each: 'rows',
  if: 'check',
  paginate: 'arrow-right',
  call: 'play',
};

/** Kinds whose value the user edits, with the placeholder the input shows. */
const VALUE_HINT: Partial<Record<StepKind, string>> = {
  fill: 'Text to fill or option to choose, {var} allowed',
  press: 'Enter, Escape, Tab, or a key',
  wait: 'Milliseconds',
  download: 'File name, {var} allowed; empty keeps the name the server suggests',
  agent: 'Save the download as, {var} allowed; empty keeps the name the server suggests',
};

/** Help texts of the agent step fields, shown behind the `?` next to each label. */
const AGENT_HINTS = {
  goal: 'The model reads this goal and an outline of the page, then acts. {var} values are sent to the model as text, and secret variables stay placeholders the model cannot see.',
  entry: 'Name of an entry under llms in the config. Empty uses --llm, or the default entry.',
  turns: 'Each turn is one request to the model. When the cap is reached the step ends with max-turns.',
  until: 'download, appears, and disappears are checked by the runner after every action: a file was saved, or the target appeared or disappeared. done: the model says it is finished, which cannot be checked.',
  target: 'Element the runner looks for after each action; the step succeeds when it appears (or disappears). Pick one that exists only once the goal is reached.',
  value: 'File name for the saved download. Empty keeps the name the server suggests.',
  window: 'Which tab the agent acts in. Popup acts in the newest popup opened by an earlier step.',
  optional: 'Off: if the goal is not reached, the run fails with missing-required (exit 3). On: the step is skipped.',
  scope: 'page: the agent stays on its start page. site: it may move within the start page\'s origin, and may submit forms there. Other sites are undone and popups are closed.',
  submit: 'What happens when the agent is about to submit a form or press Pay, Order, Delete, Send…: ask pauses for you, allow goes ahead, stop ends the step there.',
} as const;

const SUBMIT_TEXT: Record<AgentSubmit, string> = {
  ask: 'pauses for you before a submit',
  allow: 'submits without asking',
  stop: 'stops before a submit (dry run)',
};

const STEP_KIND_HINT: Record<StepKind, string> = {
  click: 'click element',
  fill: 'type or select',
  press: 'press a key',
  wait: 'pause ms',
  'await-user': 'wait for user',
  download: 'save file',
  agent: 'LLM goal',
  extract: 'extract table',
  each: 'loop over list',
  if: 'conditional branch',
  paginate: 'walk pages',
  call: 'call reusable flow',
};

const ACTION_KINDS: readonly StepKind[] = ['click', 'fill', 'press', 'wait', 'await-user', 'download', 'agent'];

const STEP_KIND_OPTIONS: readonly DropdownOption<StepKind>[] = ACTION_KINDS.map((k) => ({
  value: k,
  glyph: <Icon name={KIND_ICON[k]} size={12} />,
  name: k,
  hint: STEP_KIND_HINT[k],
}));

export function KindSelect({ value, onChange }: { value: StepKind; onChange: (kind: StepKind) => void }) {
  return (
    <Dropdown
      value={value}
      options={STEP_KIND_OPTIONS}
      onChange={onChange}
      label="Step kind"
      testId="step-kind"
      width={200}
      className={`ws-step-kind-btn${value === 'await-user' ? ' ws-select-await' : ''}`}
      renderTrigger={() => (
        <>
          <Icon name={KIND_ICON[value]} size={12} className="ws-step-kind-icon" />
          <span className="ws-step-kind-label">{value}</span>
          <Icon name="caret-down" size={8} className="ws-step-kind-caret" />
        </>
      )}
    />
  );
}

/** Short description of what a step acts on: role and name, else tag and text, else null when only the selector says. */
export function targetLabel(step: Pick<DraftStep, 'kind' | 'target'>): string | null {
  const target = step.target;
  if (!target) return step.kind === 'press' ? 'focused element' : step.kind === 'download' ? 'next download' : 'no target';
  if (isDraftRefTarget(target)) return target.ref;
  const fp = target.fingerprint;
  if (fp?.role && fp.name) return `${fp.role} "${fp.name}"`;
  if (fp?.textSample) return `${fp.tag} "${fp.textSample.slice(0, 40)}"`;
  return null;
}

/** Short description of what a step acts on, as text: the label, else the primary selector as `strategy=value`. */
export function targetSummary(step: Pick<DraftStep, 'kind' | 'target'>): string {
  if (isDraftRefTarget(step.target)) return step.target.ref;
  const primary = isDraftSelectorTarget(step.target) ? step.target.selectors[0] : undefined;
  return targetLabel(step) ?? (primary ? `${primary.strategy}=${primary.value}` : 'no target');
}

/** The collapsed Flows summary: the active flow and how many flows of each kind there are. */
export function flowsSummary(draft: Pick<Draft, 'flows' | 'activeFlow'>): string {
  if (draft.flows.length === 0) return 'no flows';
  const active = draft.activeFlow !== null ? draft.flows[draft.activeFlow]?.name : undefined;
  const reactive = draft.flows.filter((f) => f.trigger).length;
  const reusable = draft.flows.length - reactive;
  return `${active ? `into ${active} · ` : ''}${reusable} reusable · ${reactive} reactive`;
}

type StepProvenance =
  | { kind: 'linked'; sourceId: string; sourceIndex: number; sourceGoal?: string; contiguous: boolean }
  | { kind: 'orphaned'; sourceId: string };

/** Resolve provenance for a step carrying `generatedBy` within its flow. */
export function stepProvenance(steps: readonly DraftStep[], index: number): StepProvenance | null {
  const step = steps[index];
  if (!step?.generatedBy) return null;
  const sourceId = step.generatedBy;
  const sourceIndex = steps.findIndex((s) => s.id === sourceId);
  if (sourceIndex === -1) return { kind: 'orphaned', sourceId };
  const source = steps[sourceIndex]!;
  const contiguous =
    source.kind === 'agent' &&
    Boolean(source.disabled) &&
    sourceIndex < index &&
    steps.slice(sourceIndex + 1, index + 1).every((s) => s.generatedBy === sourceId);
  return { kind: 'linked', sourceId, sourceIndex, ...(source.goal ? { sourceGoal: source.goal } : {}), contiguous };
}

/** The value line under a step row: the value, the await-user condition, and badges. */
function StepMeta({
  step,
  provenance,
  onHoverSource,
}: {
  step: DraftStep;
  provenance?: StepProvenance | null;
  onHoverSource?: (sourceId: string | null) => void;
}) {
  const parts: ReactNode[] = [];
  if (step.kind === 'await-user') {
    parts.push(
      <span key="until" className="ws-meta" data-ws="step-until">
        until {step.until ?? '…'}
        {step.label ? ` · “${step.label}”` : ''}
      </span>,
    );
  } else if (step.kind === 'agent') {
    parts.push(
      <span key="agent" className="ws-mono-sm ws-agent-meta" data-ws="step-agent-meta">
        until {step.until ?? 'done'}{step.scope === 'site' ? ' · site' : ''} · {step.maxTurns ?? DEFAULT_MAX_TURNS} turns{step.llm ? ` · ${step.llm}` : ''}
        {step.value ? ` · saved as ${step.value}` : ''}
      </span>,
    );
  } else if (step.kind !== 'wait' && step.kind !== 'press' && step.value !== undefined && step.value !== '') {
    parts.push(
      <span key="value" className="ws-mono-sm ws-ellipsis" data-ws="step-value-text">
        {step.value}
      </span>,
    );
  }
  if (step.disabled) {
    parts.push(
      <Tooltip key="disabled" content="Skipped when the flow runs">
        <span className="ws-step-disabled-pill" data-ws="step-disabled-badge">
          <Icon name="prohibit" size={10} />
          disabled
        </span>
      </Tooltip>,
    );
  }
  if (provenance?.kind === 'linked') {
    const goalHint = provenance.sourceGoal ? `Generated from step #${provenance.sourceIndex + 1}: "${provenance.sourceGoal}"` : `Generated from agent step #${provenance.sourceIndex + 1}`;
    parts.push(
      <Tooltip key="prov" content={goalHint}>
        <span
          className="ws-step-prov-pill"
          data-ws="step-provenance-badge"
          onMouseEnter={() => onHoverSource?.(provenance.sourceId)}
          onMouseLeave={() => onHoverSource?.(null)}
        >
          <Icon name="sparkle" size={10} />
          from #{provenance.sourceIndex + 1}
        </span>
      </Tooltip>,
    );
  } else if (provenance?.kind === 'orphaned') {
    parts.push(
      <Tooltip key="prov" content="Generated from a frozen agent step (source step removed)">
        <span className="ws-step-prov-pill ws-step-prov-orphan" data-ws="step-provenance-badge">
          <Icon name="sparkle" size={10} />
          frozen
        </span>
      </Tooltip>,
    );
  }
  if (step.window === 'popup') {
    parts.push(
      <Tooltip key="popup" content="Acts in the newest popup opened by an earlier step of this flow">
        <span className="ws-window-badge" data-ws="step-window-badge">
          <Icon name="app-window" size={10} />
          popup
        </span>
      </Tooltip>,
    );
  }
  if (isDraftSelectorTarget(step.target) && step.target.frame) parts.push(<FrameBadge key="frame" frame={step.target.frame} />);
  if (step.timeoutMs !== undefined) {
    const formatted = formatTimeout(step.timeoutMs);
    parts.push(
      <Tooltip key="timeout" content={`Step timeout: ${formatted}`}>
        <span className="ws-timeout-badge" data-ws="step-timeout-badge">
          <Icon name="timer" size={10} />
          {formatted}
        </span>
      </Tooltip>,
    );
  }
  if (step.optional) {
    parts.push(
      <Tooltip key="optional" content={step.kind === 'wait' || step.kind === 'await-user' ? 'Skipped if wait times out' : 'Skipped when its element is missing'}>
        <span className="ws-tag" data-ws="step-optional-marker">
          optional
        </span>
      </Tooltip>,
    );
  }
  if (parts.length === 0) return null;
  return <div className="ws-row ws-row-indent ws-wrap">{parts}</div>;
}

/** The step's value, edited as text; variable chips insert `{name}` at the caret, and "make variable" turns a literal into one. */
function ValueField({ step, at, vars }: { step: DraftStep; at: StepRef; vars: VarValue[] }) {
  const actions = useActions();
  const [value, setValue] = useState(step.value ?? '');
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => setValue(step.value ?? ''), [step.value]);
  const commit = (next = value) => {
    if (next !== (step.value ?? '')) void actions.send({ kind: 'draft.updateStep', flow: at.flow, index: at.index, patch: { value: next } });
  };
  const insert = (name: string) => {
    const el = input.current;
    const from = el?.selectionStart ?? value.length;
    const end = el?.selectionEnd ?? from;
    const next = `${value.slice(0, from)}{${name}}${value.slice(end)}`;
    setValue(next);
    commit(next);
  };
  const literal = step.kind === 'fill' && value !== '' && !/\{[A-Za-z_]\w*\}/.test(value);
  const makeVariable = async () => {
    const taken = new Set(vars.map((v) => v.name));
    let name = (step.label ?? 'value').toLowerCase().replace(/[^a-z0-9_]+/g, '_').replace(/^_+|_+$/g, '') || 'value';
    if (/^\d/.test(name)) name = `v_${name}`;
    for (let n = 2; taken.has(name); n++) name = `${name.replace(/_\d+$/, '')}_${n}`;
    const literalValue = value;
    await actions.send({ kind: 'draft.updateStep', flow: at.flow, index: at.index, patch: { value: `{${name}}` } });
    await actions.send({ kind: 'draft.setVar', name, value: literalValue });
  };
  return (
    <div className="ws-col ws-spacer">
      <input
        ref={input}
        className={`ws-input ws-mono-sm ws-agent-input${step.error ? ' ws-invalid' : ''}`}
        value={value}
        placeholder={VALUE_HINT[step.kind]}
        aria-label="Step value"
        data-ws="step-value"
        onChange={(e) => setValue(e.target.value)}
        onBlur={() => commit()}
        onKeyDown={(e) => e.key === 'Enter' && commit()}
      />
      {(vars.length > 0 || literal) && (
        <div className="ws-row ws-wrap">
          {(step.kind === 'fill' || step.kind === 'download' || step.kind === 'agent') &&
            vars.map((v) => (
              <Tooltip key={v.name} content={`Insert {${v.name}}`} mono>
                <button type="button" className="ws-chip" onMouseDown={(e) => e.preventDefault()} onClick={() => insert(v.name)} data-ws={`step-var-${v.name}`}>
                  {`{${v.name}}`}
                </button>
              </Tooltip>
            ))}
          {literal && (
            <Tooltip content="Replace the value with a variable holding it">
              <button type="button" className="ws-btn ws-btn-ghost ws-btn-sm" onClick={() => void makeVariable()} data-ws="step-make-variable">
                {'{}'} make variable
              </button>
            </Tooltip>
          )}
        </div>
      )}
    </div>
  );
}

/** Two or more choices as a segmented control. */
export function Segmented<T extends string>({ options, value, onChange, label, testId }: { options: readonly { value: T; label: string }[]; value: T | undefined; onChange: (value: T) => void; label: string; testId: string }) {
  return (
    <div className="ws-seg" role="group" aria-label={label} data-ws={testId}>
      {options.map((o) => (
        <button key={o.value} type="button" aria-pressed={o.value === value} onClick={() => onChange(o.value)} data-ws={`${testId}-${o.value}`}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** One labelled line of an edit state. */
function EditLine({ label, hint, hintLabel, danger = false, stack = false, children }: { label: string; hint?: ReactNode; hintLabel?: string; danger?: boolean; stack?: boolean; children: ReactNode }) {
  const ariaHint = hintLabel ?? (typeof hint === 'string' ? hint : label);
  return (
    <div className="ws-edit-line">
      <span className={`ws-edit-label${danger ? ' ws-edit-label-danger' : ''}`}>
        <span>{label}</span>
        {hint && (
          <Tooltip content={hint} tone={danger ? 'danger' : 'default'}>
            <button type="button" className="ws-hint ws-helptip-btn" tabIndex={0} aria-label={ariaHint} data-ws={`step-hint-${label}`}>
              ?
            </button>
          </Tooltip>
        )}
      </span>
      <div className={stack ? 'ws-col' : 'ws-row ws-wrap'}>{children}</div>
    </div>
  );
}

/** Why a step's target cannot be re-picked: a popup step while no popup is open. */
function repickBlocked(step: DraftStep, at: StepRef, host: { popups: number; popup: boolean }): string | null {
  if (step.window !== 'popup' || host.popup || host.popups > 0) return null;
  return popupClosedReason(at.index);
}

/** The goal of an `agent` step as a multi-line field; variable chips insert `{name}` at the caret. */
function GoalField({ step, at, vars, onDone }: { step: DraftStep; at: StepRef; vars: VarValue[]; onDone?: () => void }) {
  const actions = useActions();
  const [goal, setGoal] = useState(step.goal ?? '');
  const area = useRef<HTMLTextAreaElement>(null);
  useEffect(() => setGoal(step.goal ?? ''), [step.goal]);
  const commit = (next = goal) => {
    if (next !== (step.goal ?? '')) void actions.send({ kind: 'draft.updateStep', flow: at.flow, index: at.index, patch: { goal: next } });
  };
  const insert = (name: string) => {
    const el = area.current;
    const from = el?.selectionStart ?? goal.length;
    const end = el?.selectionEnd ?? from;
    const next = `${goal.slice(0, from)}{${name}}${goal.slice(end)}`;
    setGoal(next);
    commit(next);
  };
  const secrets = templateVariables(goal).filter((name) => vars.some((v) => v.name === name && v.secret));
  return (
    <div className="ws-col ws-spacer">
      <Textarea
        ref={area}
        rows={3}
        value={goal}
        error={Boolean(step.error)}
        placeholder="Describe what the agent should do on this page…"
        aria-label="Agent goal"
        data-ws="step-goal"
        onChange={setGoal}
        onBlur={() => commit()}
        onSubmit={() => {
          commit();
          onDone?.();
        }}
      />
      <div className="ws-row ws-wrap">
        {vars.map((v) => (
          <Tooltip key={v.name} content={`Insert {${v.name}}`} mono>
            <button type="button" className="ws-chip" onMouseDown={(e) => e.preventDefault()} onClick={() => insert(v.name)} data-ws={`step-goal-var-${v.name}`}>
              {v.secret && <Icon name="lock-simple" size={9.5} />}
              {`{${v.name}}`}
            </button>
          </Tooltip>
        ))}
        <span className="ws-spacer" />
        <span className="ws-meta" style={{ fontSize: 10 }}>
          Enter newline
        </span>
      </div>
      {secrets.length > 0 && (
        <div className="ws-secret-note">
          <Icon name="lock-simple" size={11} />
          <span className="ws-meta" data-ws="step-goal-secret-note">
            {secrets.map((name) => `{${name}}`).join(', ')} {secrets.length === 1 ? 'is secret: the model sees only the placeholder and the runner types the value.' : 'are secret: the model sees only the placeholders and the runner types the values.'}
          </span>
        </div>
      )}
    </div>
  );
}

/** The LLM entry name and the turn cap of an `agent` step. */
function AgentLimits({ step, update }: { step: DraftStep; update: (patch: StepPatch) => void }) {
  const [entry, setEntry] = useState(step.llm ?? '');
  const [turns, setTurns] = useState(step.maxTurns !== undefined ? String(step.maxTurns) : '');
  useEffect(() => setEntry(step.llm ?? ''), [step.llm]);
  useEffect(() => setTurns(step.maxTurns !== undefined ? String(step.maxTurns) : ''), [step.maxTurns]);
  const commitEntry = () => entry.trim() !== (step.llm ?? '') && update({ llm: entry.trim() || null });
  const commitTurns = () => {
    const n = Number(turns);
    if (turns.trim() === '') update({ maxTurns: null });
    else if (Number.isInteger(n) && n > 0) update({ maxTurns: n });
  };
  return (
    <>
      <EditLine label="entry" hint={AGENT_HINTS.entry}>
        <input className="ws-input ws-mono-sm ws-agent-input ws-spacer" value={entry} placeholder="LLM entry name; empty uses the run's" aria-label="LLM entry" onChange={(e) => setEntry(e.target.value)} onBlur={commitEntry} onKeyDown={(e) => e.key === 'Enter' && commitEntry()} data-ws="step-llm" />
      </EditLine>
      <EditLine label="turns" hint={AGENT_HINTS.turns}>
        <input className="ws-input ws-mono-sm ws-turns-input" inputMode="numeric" value={turns} placeholder={String(DEFAULT_MAX_TURNS)} aria-label="Turn cap" onChange={(e) => setTurns(e.target.value)} onBlur={commitTurns} onKeyDown={(e) => e.key === 'Enter' && commitTurns()} data-ws="step-max-turns" />
        <span className="ws-meta">at most · 1 request each</span>
      </EditLine>
    </>
  );
}

/** Inline text of an agent step's until choice. */
const UNTIL_TEXT = {
  download: 'succeeds when a download is saved',
  appears: 'succeeds when the target appears',
  disappears: 'succeeds when the target disappears',
  done: 'succeeds when the model says it is done (not checked)',
} as const;

/** The origin of a URL, or the URL itself when it has none. */
function originOf(url: string): string {
  try {
    const origin = new URL(url).origin;
    return origin === 'null' ? url : origin;
  } catch {
    return url;
  }
}

/** Regex input for `wait` with `until: "response"`, with live regex syntax feedback. */
function WaitResponseInput({ step, update }: { step: DraftStep; update: (patch: StepPatch) => void }) {
  const [text, setText] = useState(step.value ?? '');
  useEffect(() => setText(step.value ?? ''), [step.value]);
  let regexErr: string | null = null;
  if (text.trim() !== '') {
    try {
      new RegExp(text);
    } catch (error) {
      regexErr = error instanceof Error ? error.message : 'Invalid regular expression';
    }
  }
  const commit = () => {
    if (text !== (step.value ?? '')) update({ value: text });
  };
  return (
    <div className="ws-col ws-spacer">
      <input
        className={`ws-input ws-input-sm ws-mono-sm${regexErr ? ' ws-invalid' : ''}`}
        value={text}
        placeholder="/api/search"
        aria-label="Response URL regex"
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => e.key === 'Enter' && commit()}
        data-ws="step-wait-pattern"
      />
      {regexErr ? (
        <span className="ws-error" data-ws="step-wait-pattern-error">
          {regexErr}
        </span>
      ) : (
        <span className="ws-meta">Regex matched against response URL (e.g. /api/search)</span>
      )}
    </div>
  );
}

/** Single-line collapsed summary for all 5 wait modes (X1). */
function WaitSummary({ step }: { step: DraftStep }) {
  const mode = waitModeOf(step);
  if (mode === 'delay') {
    return (
      <span className="ws-wait-pill" data-ws="step-wait-summary">
        {step.value ? `${step.value}ms` : '…ms'}
      </span>
    );
  }
  if (mode === 'networkidle') {
    return (
      <span className="ws-wait-pill" data-ws="step-wait-summary">
        <Icon name="globe" size={11} />
        networkidle
      </span>
    );
  }
  if (mode === 'response') {
    return (
      <span className="ws-row ws-ellipsis ws-spacer" data-ws="step-wait-summary">
        <span className="ws-wait-mode">response</span>
        <span className="ws-faint">·</span>
        <span className="ws-wait-pattern ws-ellipsis">{step.value || '…'}</span>
      </span>
    );
  }
  return (
    <span className="ws-row ws-ellipsis ws-spacer" data-ws="step-wait-summary">
      <span className="ws-wait-mode">{mode}</span>
      <span className="ws-faint">·</span>
      {isDraftSelectorTarget(step.target) ? <SelectorChip candidate={step.target.selectors[0]!} level="page" /> : isDraftRefTarget(step.target) ? <span className="ws-pill ws-pill-var">{step.target.ref}</span> : <span className="ws-meta">none yet</span>}
    </span>
  );
}

/** The edit state of a step: target, value, window, frame, optional; label, until, and timeout for await-user. */
function StepEditor({
  step,
  at,
  vars,
  onDone,
  recordingKey = false,
  onRecordingKeyChange,
}: {
  step: DraftStep;
  at: StepRef;
  vars: VarValue[];
  onDone: () => void;
  recordingKey?: boolean;
  onRecordingKeyChange?: (on: boolean) => void;
}) {
  const actions = useActions();
  const update = (patch: StepPatch) => void actions.send({ kind: 'draft.updateStep', flow: at.flow, index: at.index, patch });
  const { host } = useSnapshot();
  const [label, setLabel] = useState(step.label ?? '');
  const watches = step.kind === 'agent' && (step.until === 'appears' || step.until === 'disappears');
  const waitMode = step.kind === 'wait' ? waitModeOf(step) : null;
  useEffect(() => setLabel(step.label ?? ''), [step.label]);
  return (
    <div className="ws-col ws-step-edit" data-ws="step-edit">
      {step.kind === 'wait' && waitMode !== null && (
        <>
          <EditLine label="wait for">
            <Dropdown
              value={waitMode}
              options={WAIT_MODE_OPTIONS}
              onChange={(mode) => update({ until: mode === 'delay' ? null : mode })}
              label="Wait condition"
              testId="step-wait-mode"
              width={236}
            />
          </EditLine>
          {waitMode === 'delay' && (
            <EditLine label="duration" stack>
              <ValueField step={step} at={at} vars={vars} />
            </EditLine>
          )}
          {waitMode === 'networkidle' && (
            <span className="ws-meta ws-wait-note" data-ws="step-wait-networkidle-note">
              Waits until no network requests are active (Playwright networkidle).
            </span>
          )}
          {waitMode === 'response' && (
            <EditLine label="pattern" stack>
              <WaitResponseInput step={step} update={update} />
            </EditLine>
          )}
        </>
      )}
      {step.kind === 'await-user' && (
        <EditLine label="label">
          <input
            className="ws-input ws-input-sm ws-spacer"
            value={label}
            placeholder="What the user does, e.g. Log in to the portal"
            aria-label="Step label"
            onChange={(e) => setLabel(e.target.value)}
            onBlur={() => label !== (step.label ?? '') && update({ label: label.trim() || null })}
            data-ws="step-label"
          />
        </EditLine>
      )}
      {step.kind === 'await-user' && (
        <EditLine label="until">
          <Segmented label="Until" testId="step-until" value={step.until} onChange={(until) => update({ until })} options={[{ value: 'appears', label: 'appears' }, { value: 'disappears', label: 'disappears' }]} />
        </EditLine>
      )}
      {step.kind === 'agent' && (
        <>
          <div className="ws-agent-callout" data-ws="step-agent-callout" role="note">
            <Icon name="compass" size={14} className="ws-agent-callout-icon" />
            <span>
              <span className="ws-mono-sm ws-agent-callout-code">agent</span> is strictly for navigation and page interaction. Use Tables or Captures to extract data.
            </span>
          </div>
          <EditLine label="goal" hint={AGENT_HINTS.goal} danger={Boolean(step.error)} stack>
            <GoalField step={step} at={at} vars={vars} onDone={onDone} />
          </EditLine>
          <AgentLimits step={step} update={update} />
          <EditLine label="until" hint={AGENT_HINTS.until} stack>
            <Segmented
              label="Until"
              testId="step-agent-until"
              value={step.until ?? 'done'}
              onChange={(until) => update({ until: until === 'done' ? null : until })}
              options={[
                { value: 'download', label: 'download' },
                { value: 'appears', label: 'appears' },
                { value: 'disappears', label: 'disappears' },
                { value: 'done', label: 'done' },
              ]}
            />
            <span className="ws-meta">{UNTIL_TEXT[(step.until && step.until in UNTIL_TEXT ? step.until : 'done') as keyof typeof UNTIL_TEXT]}</span>
          </EditLine>
          {watches && (
            <EditLine label="target" hint={AGENT_HINTS.target}>
              <TargetEditor targetRef={{ kind: 'step', ...at }} target={step.target} edit={host?.targetEdit ?? null} disabled={host ? repickBlocked(step, at, host) : null} testId="step-agent-target" />
            </EditLine>
          )}
          <EditLine label="scope" hint={AGENT_HINTS.scope}>
            <Segmented label="Scope" testId="step-agent-scope" value={step.scope ?? 'page'} onChange={(scope) => update({ scope })} options={[{ value: 'page', label: 'page' }, { value: 'site', label: 'site' }]} />
            <span className="ws-meta" data-ws="step-agent-scope-text">
              {step.scope === 'site' ? `may move within ${originOf(host?.draft.url ?? '')}` : 'stays on this page'}
            </span>
          </EditLine>
          <EditLine label="submit" hint={AGENT_HINTS.submit} stack>
            <Segmented
              label="Submit"
              testId="step-agent-submit"
              value={step.submit ?? 'ask'}
              onChange={(submit) => update({ submit: submit as AgentSubmit })}
              options={[
                { value: 'ask', label: 'ask' },
                { value: 'allow', label: 'allow' },
                { value: 'stop', label: 'stop' },
              ]}
            />
            <span className="ws-meta" data-ws="step-agent-submit-text">
              {SUBMIT_TEXT[step.submit ?? 'ask']}
            </span>
          </EditLine>
        </>
      )}
      {step.kind === 'press' && (
        <EditLine label="key" hint={PRESS_KEY_HINT} hintLabel="Key and combo syntax" stack>
          <PressKeyField
            value={step.value ?? ''}
            error={Boolean(step.error)}
            recording={recordingKey}
            onRecordingChange={(on) => onRecordingKeyChange?.(on)}
            onChange={(value) => update({ value })}
          />
        </EditLine>
      )}
      {step.kind !== 'agent' && (step.kind !== 'wait' || waitMode === 'appears' || waitMode === 'disappears') && (
        <EditLine label={step.kind === 'await-user' ? 'element' : 'target'}>
          <TargetEditor
            targetRef={{ kind: 'step', ...at }}
            target={step.target}
            edit={host?.targetEdit ?? null}
            disabled={host ? repickBlocked(step, at, host) : null}
            onClear={step.kind === 'wait' || step.kind === 'press' || step.kind === 'download' ? () => update({ target: null }) : undefined}
            testId="step-target-edit"
          />
        </EditLine>
      )}
      {step.kind !== 'wait' && step.kind !== 'press' && step.kind in VALUE_HINT && (step.kind !== 'agent' || step.until === 'download') && (
        <EditLine label="value" hint={step.kind === 'agent' ? AGENT_HINTS.value : undefined} stack>
          <ValueField step={step} at={at} vars={vars} />
        </EditLine>
      )}
      {step.kind === 'fill' && (
        <EditLine label="pick option">
          <Toggle on={Boolean(step.pickOption)} onChange={(pickOption) => update({ pickOption })} label="Pick option" testId="step-pick-option" />
          <span className="ws-meta">click matching dropdown option after typing</span>
        </EditLine>
      )}
      <EditLine label="window" hint={step.kind === 'agent' ? AGENT_HINTS.window : undefined}>
        <Segmented label="Window" testId="step-window" value={step.window} onChange={(window) => update({ window })} options={[{ value: 'same', label: 'same' }, { value: 'popup', label: 'popup' }]} />
        <span className="ws-meta">{step.window === 'popup' ? 'the newest popup opened by an earlier step' : 'where the flow started'}</span>
      </EditLine>
      {isDraftSelectorTarget(step.target) && step.target.frame && (
        <EditLine label="frame">
          <FrameBadge frame={step.target.frame} />
        </EditLine>
      )}
      {waitMode !== 'delay' && (
        <TimeoutLine
          value={step.timeoutMs}
          defaultLabel={step.kind === 'await-user' ? 'guard budget' : 'run timeout'}
          defaultDuration={step.kind === 'await-user' ? '10m' : '30s'}
          defaultOverride={step.kind === 'await-user' ? '300' : '5'}
          onChange={(timeoutMs) => update({ timeoutMs })}
          testIdPrefix="step-timeout"
        />
      )}
      {step.kind === 'await-user' && !step.optional && (
        <span className="ws-meta ws-tone-warn-text">
          {step.timeoutMs === undefined ? "Shares the run's guard budget. If it runs out, the run fails with reason paused." : 'Waits at most this long. Then the run fails with reason paused.'}
        </span>
      )}
      <EditLine label="optional" hint={step.kind === 'agent' ? AGENT_HINTS.optional : undefined}>
        <Toggle on={step.optional} onChange={(optional) => update({ optional })} label="Optional" testId="step-optional" />
        <span className="ws-meta">
          {step.kind === 'wait' || step.kind === 'await-user'
            ? 'skip if wait times out'
            : step.kind === 'download'
              ? 'skip if no download starts'
              : step.kind === 'agent'
                ? 'skip if the goal is not reached'
                : 'skip if the target is missing'}
        </span>
      </EditLine>
      <EditLine label="disabled">
        <Toggle on={Boolean(step.disabled)} onChange={(disabled) => update({ disabled })} label="Disabled" testId="step-disabled" />
        <span className="ws-meta">skipped when the flow runs</span>
      </EditLine>
      <div className="ws-row">
        <span className="ws-spacer" />
        <button type="button" className="ws-btn ws-btn-outline ws-btn-sm" onClick={onDone} data-ws="step-done">
          Done <Kbd>{step.kind === 'agent' ? 'Ctrl ↵' : 'Enter'}</Kbd>
        </button>
      </div>
    </div>
  );
}

export function StepRow({
  step,
  at,
  vars,
  focused,
  editing,
  repicking,
  onFocus,
  drag,
  provenance,
  pairHighlighted,
  justInserted = false,
  onHoverSource,
}: {
  step: DraftStep;
  at: StepRef;
  vars: VarValue[];
  focused: boolean;
  editing: boolean;
  repicking: boolean;
  onFocus: () => void;
  drag: { props: Omit<HTMLAttributes<HTMLDivElement>, 'className'>; state: DragRowState };
  provenance?: StepProvenance | null;
  pairHighlighted?: boolean;
  justInserted?: boolean;
  onHoverSource?: (sourceId: string | null) => void;
}) {
  const actions = useActions();
  const [recordingKey, setRecordingKey] = useState(false);
  useEffect(() => {
    if (!editing || step.kind !== 'press') setRecordingKey(false);
  }, [editing, step.kind]);
  const update = (patch: StepPatch) => void actions.send({ kind: 'draft.updateStep', flow: at.flow, index: at.index, patch });
  const edit = (on: boolean) => actions.setUi({ editingStep: on ? at : null });
  const isDisabledSource = step.kind === 'agent' && step.disabled && Boolean(step.id);
  const hasRail = provenance?.kind === 'linked' && provenance.contiguous;
  return (
    <div
      {...drag.props}
      className={`ws-step${focused || editing ? ' ws-field-focused' : ''}${editing ? ' ws-step-editing' : ''}${step.kind === 'agent' ? ' ws-step-agent' : ''}${step.disabled ? ' ws-step-disabled' : ''}${hasRail ? ' ws-step-prov-rail' : ''}${pairHighlighted ? ' ws-step-pair-highlight' : ''}${justInserted ? ' ws-step-just-inserted' : ''}${step.error ? ' ws-step-invalid' : ''}${drag.state.dragging ? ' ws-field-dragging' : ''}${lineClass(drag.state)}${step.kind === 'await-user' ? ' ws-step-await' : ''}`}
      data-ws="step"
      data-kind={step.kind}
      data-index={at.index}
      data-disabled={step.disabled || undefined}
      data-generated-by={step.generatedBy}
      data-pair-highlighted={pairHighlighted || undefined}
      tabIndex={-1}
      draggable={!editing}
      onFocus={onFocus}
      onClick={onFocus}
      onMouseEnter={isDisabledSource ? () => onHoverSource?.(step.id!) : undefined}
      onMouseLeave={isDisabledSource ? () => onHoverSource?.(null) : undefined}
      onKeyDown={(e) => {
        if (!editing) return;
        const tag = (e.target as HTMLElement).tagName;
        if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
          e.preventDefault();
          edit(false);
        } else if (e.key === 'Enter' && tag !== 'INPUT' && tag !== 'TEXTAREA') {
          edit(false);
        }
      }}
    >
      <div className="ws-row">
        <Tooltip content="Drag to reorder" kbd="Alt+Up / Alt+Down">
          <span className="ws-handle" aria-hidden="true">
            <Icon name="dots-six-vertical" size={12} />
          </span>
        </Tooltip>
        <span className="ws-num" aria-hidden="true">
          {at.index + 1}
        </span>
        <KindSelect value={step.kind} onChange={(kind) => update({ kind })} />
        {step.kind === 'agent' ? (
          editing ? (
            <span className="ws-spacer" />
          ) : (
            <Tooltip content={step.goal}>
              <span className={`ws-ellipsis ws-spacer ws-agent-goal-summary${step.goal ? '' : ' ws-agent-goal-empty'}${step.disabled ? ' ws-step-strike' : ''}`} data-ws="step-goal-text">
                {(step.goal ?? '').split('\n')[0] || 'no goal yet'}
              </span>
            </Tooltip>
          )
        ) : step.kind === 'wait' ? (
          <span className={`ws-meta ws-ellipsis ws-spacer ws-row${step.disabled ? ' ws-step-strike' : ''}`} data-ws="step-target">
            <WaitSummary step={step} />
          </span>
        ) : step.kind === 'press' ? (
          editing ? (
            recordingKey ? (
              <span className="ws-key-rec-badge ws-spacer" data-ws="press-recording-badge">
                <span className="ws-pulse" />
                recording…
              </span>
            ) : (
              <>
                <KeyCaps value={step.value ?? ''} size="sm" strike={step.disabled} />
                <span className="ws-spacer" />
              </>
            )
          ) : (
            <>
              <KeyCaps value={step.value ?? ''} size="sm" strike={step.disabled} />
              <Tooltip content={targetSummary(step)}>
                <span className={`ws-meta ws-ellipsis ws-spacer ws-row${step.disabled ? ' ws-step-strike' : ''}`} data-ws="step-target">
                  {isDraftSelectorTarget(step.target) ? <SelectorChip candidate={step.target.selectors[0]!} level="page" /> : isDraftRefTarget(step.target) ? <span className="ws-pill ws-pill-var">{step.target.ref}</span> : <span className="ws-step-focus-label">focused element</span>}
                </span>
              </Tooltip>
            </>
          )
        ) : (
          <Tooltip content={targetSummary(step)}>
            <span className={`ws-meta ws-ellipsis ws-spacer ws-row${step.disabled ? ' ws-step-strike' : ''}`} data-ws="step-target">
              {targetLabel(step) ?? (isDraftSelectorTarget(step.target) ? <SelectorChip candidate={step.target.selectors[0]!} level="page" /> : null)}
            </span>
          </Tooltip>
        )}
        {editing && step.disabled && (
          <span className="ws-step-disabled-pill" data-ws="step-disabled-header">
            <Icon name="prohibit" size={10} />
            disabled
          </span>
        )}
        {repicking && !editing && (
          <span className="ws-badge ws-tone-accent" data-ws="step-repicking">
            re-picking…
          </span>
        )}
        {step.target && (
          <Tooltip content="Matches of the target on this page">
            <span className={`ws-num${step.count === 0 ? ' ws-num-zero' : ''}`} data-ws="step-count">
              {step.count ?? '…'}
            </span>
          </Tooltip>
        )}
        <Tooltip content={step.disabled ? 'Enable step' : 'Disable step'}>
          <button
            type="button"
            className={`ws-icon-btn ws-step-disable-toggle${step.disabled ? ' ws-step-disable-toggle-on' : ''}`}
            aria-label={step.disabled ? `Enable step ${at.index + 1}` : `Disable step ${at.index + 1}`}
            aria-pressed={Boolean(step.disabled)}
            onClick={(e) => {
              e.stopPropagation();
              update({ disabled: !step.disabled });
            }}
            data-ws="step-disable-toggle"
          >
            <Icon name="power" size={11} />
          </button>
        </Tooltip>
        <Tooltip content={step.disabled ? 'Disabled steps are skipped' : 'Run this step on the page'}>
          <button
            type="button"
            className="ws-icon-btn"
            disabled={Boolean(step.disabled)}
            aria-label={`Replay step ${at.index + 1}`}
            onClick={() => !step.disabled && void actions.send({ kind: 'draft.replayStep', flow: at.flow, index: at.index })}
            data-ws="step-replay"
          >
            <Icon name="play" size={11} />
          </button>
        </Tooltip>
        <button type="button" className="ws-icon-btn" aria-label={`${editing ? 'Close' : 'Edit'} step ${at.index + 1}`} aria-expanded={editing} onClick={() => edit(!editing)} data-ws="step-edit-toggle">
          <Icon name={editing ? 'caret-up' : 'pencil-simple'} size={11} />
        </button>
        <button type="button" className="ws-icon-btn ws-step-remove" aria-label={`Remove step ${at.index + 1}`} onClick={() => void actions.send({ kind: 'draft.removeStep', flow: at.flow, index: at.index })} data-ws="step-remove">
          <Icon name="x" size={11} />
        </button>
      </div>
      {editing ? (
        <StepEditor step={step} at={at} vars={vars} onDone={() => edit(false)} recordingKey={recordingKey} onRecordingKeyChange={setRecordingKey} />
      ) : (
        <StepMeta step={step} provenance={provenance} onHoverSource={onHoverSource} />
      )}
      {step.error && (
        <div className="ws-step-error-row" data-ws="step-error">
          <Icon name="warning-circle" size={12} />
          <span>{step.error}</span>
        </div>
      )}
      {step.count === 0 && !repicking && step.kind !== 'await-user' && step.kind !== 'agent' && (
        <ZeroMatchWarning
          optional={step.optional}
          onRepick={() => void actions.send({ kind: 'target.edit.start', ref: { kind: 'step', ...at }, mode: 'pick' })}
          onOptional={() => update({ optional: true })}
        />
      )}
    </div>
  );
}

/** The trigger editor of a flow: called or reactive, the element whose appearance fires it, and where it is checked. */
function TriggerEditor({ flow, index, picking }: { flow: DraftFlow; index: number; picking: boolean }) {
  const actions = useActions();
  const { host } = useSnapshot();
  const pick = () => {
    void actions.send({ kind: 'draft.pickTrigger', index });
    actions.startPicking();
  };
  return (
    <div className="ws-col ws-trigger" data-ws="trigger-editor">
      <div className="ws-row">
        <Icon name="lightning" size={12} />
        <span className="ws-title ws-spacer">Trigger</span>
        <Segmented
          label="Flow kind"
          testId="flow-kind"
          value={flow.trigger ? 'reactive' : 'reusable'}
          onChange={(kind) => (kind === 'reusable' ? void actions.send({ kind: 'draft.updateFlow', index, patch: { trigger: null } }) : pick())}
          options={[{ value: 'reusable', label: 'reusable' }, { value: 'reactive', label: 'reactive' }]}
        />
      </div>
      <EditLine label="when">
        <span className="ws-meta">appears</span>
      </EditLine>
      <EditLine label="element">
        {flow.trigger ? (
          <TargetEditor targetRef={{ kind: 'trigger', flow: index }} target={flow.trigger} edit={host?.targetEdit ?? null} testId="trigger-target-edit" />
        ) : (
          <>
            <span className="ws-meta">{picking ? 'Pick the element on the page…' : 'none yet'}</span>
            <button type="button" className="ws-btn ws-btn-ghost ws-btn-sm" onClick={pick} data-ws="trigger-pick">
              Pick
            </button>
          </>
        )}
      </EditLine>
      <EditLine label="where">
        <span className="ws-meta">any window · checked after a page settles, before each step, before extraction, and every second while waiting for you</span>
      </EditLine>
      <span className="ws-meta">Not placed in Sequence. Won't re-fire while its own steps run.</span>
    </div>
  );
}

/** A flow's "…" menu: replay, rename, make reactive or called, duplicate, retries and recover for a reactive flow, delete. */
function FlowMenu({ flow, index, onRename, onTrigger, onClose, menuRef }: { flow: DraftFlow; index: number; onRename: () => void; onTrigger: () => void; onClose: () => void; menuRef?: RefObject<HTMLDivElement | null> }) {
  const actions = useActions();
  const retries = flow.maxRetries ?? DEFAULT_MAX_RETRIES;
  const item = (label: string, testId: string, onClick: () => void, icon: IconName, danger = false) => (
    <button
      type="button"
      role="menuitem"
      className={`ws-menu-item${danger ? ' ws-menu-danger' : ''}`}
      onClick={() => {
        onClick();
        onClose();
      }}
      data-ws={testId}
    >
      <Icon name={icon} size={12} />
      {label}
    </button>
  );
  return (
    <div className="ws-menu ws-col" ref={menuRef} role="menu" data-ws="flow-menu">
      {item('Replay flow', 'flow-menu-replay', () => void actions.send({ kind: 'draft.replayFlow', index }), 'play')}
      {item('Rename', 'flow-menu-rename', onRename, 'pencil-simple')}
      {flow.trigger ? item('Make reusable', 'flow-menu-reusable', () => void actions.send({ kind: 'draft.updateFlow', index, patch: { trigger: null } }), 'flow-arrow') : item('Make reactive…', 'flow-menu-reactive', onTrigger, 'lightning')}
      {item('Duplicate', 'flow-menu-duplicate', () => void actions.send({ kind: 'draft.duplicateFlow', index }), 'rectangle')}
      {flow.trigger && (
        <div className="ws-col ws-menu-block" data-ws="flow-menu-retries">
          <div className="ws-row">
            <span className="ws-spacer">Max retries</span>
            <button type="button" className="ws-btn ws-btn-sm" aria-label="Fewer retries" onClick={() => retries > 1 && void actions.send({ kind: 'draft.updateFlow', index, patch: { maxRetries: retries - 1 } })}>
              −
            </button>
            <span className="ws-mono-sm" data-ws="flow-retries">
              {retries}
            </span>
            <button type="button" className="ws-btn ws-btn-sm" aria-label="More retries" onClick={() => void actions.send({ kind: 'draft.updateFlow', index, patch: { maxRetries: retries + 1 } })}>
              +
            </button>
          </div>
          <span className="ws-meta">
            Times this flow may fire between two successful extractions · default {DEFAULT_MAX_RETRIES}. More fails the run with <span className="ws-mono-sm">flow-loop</span>.
          </span>
          <div className="ws-row">
            <span className="ws-spacer">Recover</span>
            <Toggle on={flow.recover ?? false} onChange={(recover) => void actions.send({ kind: 'draft.updateFlow', index, patch: { recover } })} label="Recover" testId="flow-recover" />
          </div>
          <span className="ws-meta">Afterwards, reload where the current page batch began and replay the flows before this point.</span>
        </div>
      )}
      {item('Delete flow', 'flow-menu-delete', () => void actions.send({ kind: 'draft.removeFlow', index }), 'trash', true)}
    </div>
  );
}

function FlowName({ flow, index, renaming, onDone }: { flow: DraftFlow; index: number; renaming: boolean; onDone: () => void }) {
  const actions = useActions();
  const [name, setName] = useState(flow.name);
  useEffect(() => setName(flow.name), [flow.name, renaming]);
  if (!renaming) {
    return (
      <span className="ws-mono ws-ellipsis" data-ws="flow-name">
        {flow.name}
      </span>
    );
  }
  const commit = () => {
    if (name.trim() && name.trim() !== flow.name) void actions.send({ kind: 'draft.updateFlow', index, patch: { name: name.trim() } });
    onDone();
  };
  return (
    <input
      className="ws-input ws-input-sm ws-mono-sm"
      autoFocus
      value={name}
      aria-label="Flow name"
      onChange={(e) => setName(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') commit();
        if (e.key === 'Escape') onDone();
      }}
      data-ws="flow-rename"
    />
  );
}

/** Inline dismissible card for an auto-detected transient loading indicator (Y1-Y2). */
function LoadingSuggestionCard({ suggestion, onAccept, onDismiss }: { suggestion: LoadingSuggestion; onAccept: () => void; onDismiss: () => void }) {
  const duration = `${(suggestion.durationMs / 1000).toFixed(1)}s`;
  return (
    <div className="ws-loading-sug" data-ws="flow-loading-suggestion">
      <div className="ws-row">
        <Icon name="hourglass-medium" size={14} className="ws-loading-sug-icon" />
        <span className="ws-loading-sug-title">Loading state detected</span>
        <span className="ws-loading-sug-dur" data-ws="flow-loading-duration">
          {duration}
        </span>
        <span className="ws-spacer" />
        <button type="button" className="ws-icon-btn" aria-label="Dismiss suggestion" onClick={onDismiss} data-ws="flow-loading-dismiss-x">
          <Icon name="x" size={11} />
        </button>
      </div>
      <div className="ws-row ws-loading-sug-target">
        <SelectorChip candidate={suggestion.selectors[0]!} level="page" />
        <span className="ws-wait-mode">disappeared</span>
      </div>
      <div className="ws-row">
        <button type="button" className="ws-btn ws-btn-outline ws-btn-sm" onClick={onAccept} data-ws="flow-loading-accept">
          <Icon name="plus" size={11} />
          Add wait (disappears)
        </button>
        <button type="button" className="ws-btn ws-btn-ghost ws-btn-sm" onClick={onDismiss} data-ws="flow-loading-dismiss">
          Dismiss
        </button>
      </div>
    </div>
  );
}

/** One flow: its header (active dot, name, kind or trigger, step count, replay, menu) and, expanded, its steps. */
function FlowCard({ draft, flow, index }: { draft: Draft; flow: DraftFlow; index: number }) {
  const snap = useSnapshot();
  const actions = useActions();
  const { ui, host } = snap;
  const active = draft.activeFlow === index;
  const open = active || ui.openFlows.includes(flow.name);
  const [renaming, setRenaming] = useState(false);
  const [trigger, setTrigger] = useState(false);
  const [hoveredSourceId, setHoveredSourceId] = useState<string | null>(null);
  const [justInserted, setJustInserted] = useState<number | null>(null);
  useEffect(() => {
    if (justInserted === null) return;
    const t = setTimeout(() => setJustInserted(null), 1800);
    return () => clearTimeout(t);
  }, [justInserted]);
  const loadingSug = host?.loadingSuggestion?.flow === index ? host.loadingSuggestion : null;
  const acceptLoading = () => {
    if (!loadingSug) return;
    const insertAt = loadingSug.afterStepIndex !== null ? Math.min(loadingSug.afterStepIndex + 1, flow.steps.length) : 0;
    setJustInserted(insertAt);
    void actions.send({ kind: 'draft.acceptLoadingSuggestion' });
  };
  const dismissLoading = () => void actions.send({ kind: 'draft.dismissLoadingSuggestion' });
  const disabledCount = flow.steps.filter((s) => s.disabled).length;
  const activeCount = flow.steps.length - disabledCount;
  const drag = useDragList({
    list: `steps:${index}`,
    axis: 'y',
    getImage: rowHeader,
    onMove: (from, slot) => {
      const to = dropIndex(from.index, slot.index);
      void actions.send({ kind: 'draft.moveStep', flow: index, from: from.index, to });
      actions.setUi({ focusedStep: { flow: index, index: to } });
    },
  });
  const menuId = `flow-menu-${index}`;
  const menuOpen = ui.menu === menuId;
  const menuTriggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  useClickOutside(menuOpen, [menuTriggerRef, menuRef], () => actions.setUi({ menu: null }));
  const picking = host?.pickTrigger === index;
  const edit = host?.targetEdit ?? null;
  const triggerEdit = edit !== null && sameRef(edit.ref, { kind: 'trigger', flow: index });
  const toggleOpen = () => {
    if (active) return;
    actions.setUi({ openFlows: open ? ui.openFlows.filter((n) => n !== flow.name) : [...ui.openFlows, flow.name] });
  };
  return (
    <div className={`ws-flow${active ? ' ws-flow-active' : ''}`} data-ws="flow" data-name={flow.name} data-kind={flow.trigger ? 'reactive' : 'reusable'} data-active={active || undefined}>
      <div className="ws-row ws-flow-head">
        <button type="button" className="ws-btn ws-btn-ghost ws-btn-sm" aria-label={`${open ? 'Collapse' : 'Expand'} ${flow.name}`} onClick={toggleOpen} data-ws="flow-toggle">
          <Icon name={open ? 'caret-down' : 'caret-right'} size={10} />
        </button>
        <Tooltip content={active ? 'Active flow — recording goes here' : 'Make this the active flow'}>
          <button
            type="button"
            className={`ws-active-dot${active ? ' ws-active-dot-on' : ''}`}
            aria-label={`Record into ${flow.name}`}
            aria-pressed={active}
            onClick={() => void actions.send({ kind: 'draft.selectFlow', index })}
            data-ws="flow-activate"
          />
        </Tooltip>
        <FlowName flow={flow} index={index} renaming={renaming} onDone={() => setRenaming(false)} />
        {flow.trigger ? (
          <Tooltip content="Fires when this element appears">
            <span className="ws-row ws-trigger-chip" data-ws="flow-trigger">
              <Icon name="lightning" size={11} />
              <SelectorChip candidate={flow.trigger.selectors[0]!} level="page" />
            </span>
          </Tooltip>
        ) : (
          <span className="ws-meta">reusable</span>
        )}
        <span className="ws-spacer" />
        <Tooltip content={disabledCount > 0 ? `${activeCount} active · ${disabledCount} disabled` : `${flow.steps.length} steps`}>
          <span
            className="ws-mono-sm ws-faint"
            data-ws="flow-step-count"
          >
            {disabledCount > 0 ? (
              <>
                {activeCount}
                <span className="ws-step-count-total">/{flow.steps.length}</span>
              </>
            ) : (
              flow.steps.length
            )}
          </span>
        </Tooltip>
        <Tooltip content="Replay flow">
          <button type="button" className="ws-btn ws-btn-ghost ws-btn-sm" aria-label={`Replay ${flow.name}`} onClick={() => void actions.send({ kind: 'draft.replayFlow', index })} data-ws="flow-replay">
            <Icon name="play" size={11} />
          </button>
        </Tooltip>
        <button type="button" ref={menuTriggerRef} className="ws-btn ws-btn-ghost ws-btn-sm" aria-label={`${flow.name} menu`} aria-expanded={menuOpen} onClick={() => actions.setUi({ menu: menuOpen ? null : menuId })} data-ws="flow-menu-toggle">
          <Icon name="dots-three" size={12} />
        </button>
      </div>
      {menuOpen && (
        <FlowMenu
          flow={flow}
          index={index}
          menuRef={menuRef}
          onRename={() => setRenaming(true)}
          onTrigger={() => {
            setTrigger(true);
            void actions.send({ kind: 'draft.pickTrigger', index });
            actions.startPicking();
          }}
          onClose={() => actions.setUi({ menu: null })}
        />
      )}
      {flow.error && (
        <span className="ws-error" data-ws="flow-error">
          {flow.error}
        </span>
      )}
      {open && (
        <div className="ws-col ws-flow-steps" {...drag.containerProps}>
          {(trigger || picking || triggerEdit || Boolean(flow.trigger)) && <TriggerEditor flow={flow} index={index} picking={picking} />}
          {loadingSug && loadingSug.afterStepIndex === null && <LoadingSuggestionCard suggestion={loadingSug} onAccept={acceptLoading} onDismiss={dismissLoading} />}
          {flow.steps.map((step, i) => {
            const at = { flow: index, index: i };
            const provenance = stepProvenance(flow.steps, i);
            const pairHighlighted = hoveredSourceId !== null && (step.id === hoveredSourceId || step.generatedBy === hoveredSourceId);
            return (
              <Fragment key={i}>
                <StepRow
                  step={step}
                  at={at}
                  vars={draft.vars}
                  focused={ui.focusedStep?.flow === index && ui.focusedStep.index === i}
                  editing={ui.editingStep?.flow === index && ui.editingStep.index === i}
                  repicking={edit !== null && edit.phase !== 'typing' && sameRef(edit.ref, { kind: 'step', flow: index, index: i })}
                  onFocus={() => actions.setUi({ focusedStep: at, focusedField: null, focusedTab: null, focusedBlock: null })}
                  drag={drag.row(i)}
                  provenance={provenance}
                  pairHighlighted={pairHighlighted}
                  justInserted={justInserted === i}
                  onHoverSource={setHoveredSourceId}
                />
                {loadingSug && loadingSug.afterStepIndex === i && <LoadingSuggestionCard suggestion={loadingSug} onAccept={acceptLoading} onDismiss={dismissLoading} />}
              </Fragment>
            );
          })}
          <div className="ws-col ws-flow-footer">
            {active && (
              <button type="button" className="ws-dashed" onClick={ui.browsing ? actions.stopBrowsing : actions.startBrowsing} data-ws="flow-add-steps">
                <Icon name="plus" size={11} />
                {ui.browsing ? (
                  <>
                    Recording — use the page. <Kbd>B</Kbd> or <Kbd>Esc</Kbd> stops
                  </>
                ) : (
                  <>
                    Browse <Kbd>B</Kbd> or pick to add steps here
                  </>
                )}
              </button>
            )}
            <AddStepFooter flowIndex={index} stepCount={flow.steps.length} />
          </div>
        </div>
      )}
    </div>
  );
}

const MANUAL_CORE_KINDS: readonly { kind: StepKind; hint: string }[] = [
  { kind: 'click', hint: 'Click an element' },
  { kind: 'fill', hint: 'Type or select value' },
  { kind: 'press', hint: 'Press a key' },
  { kind: 'wait', hint: 'Delay, element, network' },
  { kind: 'download', hint: 'Save a file download' },
];

const MANUAL_SPECIAL_KINDS: readonly { kind: StepKind; hint: string; tone: 'warn' | 'accent' }[] = [
  { kind: 'await-user', hint: 'Pause for human', tone: 'warn' },
  { kind: 'agent', hint: 'LLM goal', tone: 'accent' },
];

/** Compact split flow footer: `+ Add step ▾` upward popover listing all 7 kinds + one-click `Agent` button. */
function AddStepFooter({ flowIndex, stepCount }: { flowIndex: number; stepCount: number }) {
  const actions = useActions();
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  useClickOutside(open, [wrapRef], () => setOpen(false));

  const add = (kind: StepKind) => {
    setOpen(false);
    void actions.send({ kind: 'draft.addStep', step: { kind }, selection: null, flow: flowIndex });
    actions.setUi({ editingStep: { flow: flowIndex, index: stepCount }, focusedStep: { flow: flowIndex, index: stepCount } });
  };

  return (
    <div className="ws-add-step-wrap" ref={wrapRef}>
      <div className="ws-flow-footer-split">
        <button
          type="button"
          className="ws-add-step-btn"
          aria-haspopup="menu"
          aria-expanded={open}
          onClick={() => setOpen((o) => !o)}
          data-ws="flow-add-step"
        >
          <Icon name="plus" size={11} />
          <span>Add step</span>
          <span className="ws-spacer" />
          <Icon name={open ? 'caret-up' : 'caret-down'} size={9} />
        </button>
        <button type="button" className="ws-add-agent-pill" onClick={() => add('agent')} data-ws="flow-add-agent">
          <Icon name="sparkle" size={11} />
          <span>Agent</span>
        </button>
      </div>
      {open && (
        <div className="ws-menu ws-col ws-add-step-menu" role="menu" data-ws="flow-add-step-menu">
          <div className="ws-add-step-header">Add step manually</div>
          {MANUAL_CORE_KINDS.map(({ kind, hint }) => (
            <button key={kind} type="button" className="ws-menu-item ws-add-step-item" role="menuitem" onClick={() => add(kind)} data-ws={`flow-add-step-${kind}`}>
              <Icon name={KIND_ICON[kind]} size={13} className="ws-step-kind-icon" />
              <span className="ws-mono-sm">{kind}</span>
              <span className="ws-spacer" />
              <span className="ws-menu-hint">{hint}</span>
            </button>
          ))}
          <div className="ws-menu-sep" />
          {MANUAL_SPECIAL_KINDS.map(({ kind, hint, tone }) => (
            <button key={kind} type="button" className={`ws-menu-item ws-add-step-item ws-add-step-item-${tone}`} role="menuitem" onClick={() => add(kind)} data-ws={`flow-add-step-${kind}`}>
              <Icon name={KIND_ICON[kind]} size={13} className="ws-step-kind-icon" />
              <span className="ws-mono-sm">{kind}</span>
              <span className="ws-spacer" />
              <span className="ws-menu-hint">{hint}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** The Alt+F switcher: `Steps` (main tree, key `0`), then every flow under "reusable" and "reactive" labels (keys 1–9), plus a new flow. */
export function FlowSwitcher({ draft, onClose, menuRef }: { draft: Draft; onClose: () => void; menuRef?: RefObject<HTMLDivElement | null> }) {
  const actions = useActions();
  const order = switcherOrder(draft);
  const isMain = draft.recordingTarget === 'main';
  return (
    <div className="ws-menu ws-col ws-switcher" ref={menuRef} role="menu" data-ws="flow-switcher">
      <span className="ws-meta">Record into</span>
      <button
        type="button"
        role="menuitem"
        className="ws-menu-item"
        onClick={() => {
          void actions.send({ kind: 'draft.selectRecordingTarget', target: 'main' });
          onClose();
        }}
        data-ws="flow-switcher-main"
      >
        <span className={`ws-active-dot${isMain ? ' ws-active-dot-on' : ''}`} />
        <span className="ws-mono ws-spacer">Steps</span>
        <span className="ws-meta">main tree</span>
        <Kbd>0</Kbd>
      </button>
      {order.map((index, n) => {
        const flow = draft.flows[index]!;
        const prev = n > 0 ? draft.flows[order[n - 1]!]! : null;
        const label = prev === null || Boolean(prev.trigger) !== Boolean(flow.trigger) ? (flow.trigger ? 'reactive' : 'reusable') : null;
        return (
          <Fragment key={flow.name}>
            {label && (
              <span className="ws-group-label" data-ws="flow-switcher-group">
                {label}
              </span>
            )}
            <button
              type="button"
              role="menuitem"
              className="ws-menu-item"
              onClick={() => {
                void actions.send({ kind: 'draft.selectRecordingTarget', target: index });
                onClose();
              }}
              data-ws="flow-switcher-item"
              data-name={flow.name}
            >
              <span className={`ws-active-dot${!isMain && draft.activeFlow === index ? ' ws-active-dot-on' : ''}`} />
              <span className="ws-mono ws-spacer">{flow.name}</span>
              {flow.trigger && <Icon name="lightning" size={11} />}
              {n < 9 && <Kbd>{String(n + 1)}</Kbd>}
            </button>
          </Fragment>
        );
      })}
      <button
        type="button"
        role="menuitem"
        className="ws-menu-item"
        onClick={() => {
          void actions.send({ kind: 'draft.addFlow' });
          onClose();
        }}
        data-ws="flow-switcher-new"
      >
        <Icon name="plus" size={11} />
        New flow and record into it
      </button>
    </div>
  );
}

/** Flow indexes in switcher order: called flows, then reactive ones, each in list order. */
export function switcherOrder(draft: Pick<Draft, 'flows'>): number[] {
  const indexes = draft.flows.map((_, i) => i);
  return [...indexes.filter((i) => !draft.flows[i]!.trigger), ...indexes.filter((i) => draft.flows[i]!.trigger)];
}

/** The Flows section: called and reactive groups, the active flow and its switcher, and adding flows. */
/** The start URL downloaded a file instead of loading a page: say so, and offer a targetless download step while the draft has no steps. */
export function StartDownloadNotice({ host }: { host: { startDownload: { name: string; file: string } | null; draft: Pick<Draft, 'flows'> } }) {
  const actions = useActions();
  if (!host.startDownload) return null;
  const empty = host.draft.flows.every((f) => f.steps.length === 0);
  return (
    <section className="ws-card ws-col" data-ws="flows-start-download">
      <span className="ws-title">
        <Icon name="download-simple" size={12} /> The URL downloaded {host.startDownload.name}
      </span>
      <Tooltip content={host.startDownload.file} mono>
        <span className="ws-meta ws-mono-sm ws-ellipsis">
          {host.startDownload.file}
        </span>
      </Tooltip>
      {empty && (
        <div className="ws-row">
          <button type="button" className="ws-btn ws-btn-sm" onClick={() => void actions.send({ kind: 'draft.addDownloadStep' })} data-ws="flows-start-download-add">
            <Icon name="plus" size={12} /> Add download step
          </button>
        </div>
      )}
    </section>
  );
}

export function FlowsSection({ draft, collapsed, onCollapse }: { draft: Draft; collapsed: boolean; onCollapse: (collapsed: boolean) => void }) {
  const snap = useSnapshot();
  const actions = useActions();
  const { ui } = snap;
  const active = draft.activeFlow !== null ? draft.flows[draft.activeFlow] : undefined;
  const called = draft.flows.map((f, i) => ({ f, i })).filter(({ f }) => !f.trigger);
  const reactive = draft.flows.map((f, i) => ({ f, i })).filter(({ f }) => f.trigger);
  const isCollapsed = collapsed && !ui.browsing;
  const switcherTriggerRef = useRef<HTMLButtonElement>(null);
  const switcherRef = useRef<HTMLDivElement>(null);
  useClickOutside(ui.switcher, [switcherTriggerRef, switcherRef], () => actions.setUi({ switcher: false }));
  const headActions = isCollapsed ? null : (
    <>
      <Tooltip content="Choose the flow recording goes into" kbd="Alt+F">
        <button type="button" ref={switcherTriggerRef} className="ws-btn ws-btn-sm ws-flows-into" onClick={() => actions.setUi({ switcher: !ui.switcher })} aria-expanded={ui.switcher} data-ws="flows-into">
        <span className={`ws-active-dot${active ? ' ws-active-dot-on' : ''}`} />
        {active ? (
          <>
            into <span className="ws-mono-sm">{active.name}</span>
          </>
        ) : (
          'no flow yet'
        )}
        <Icon name="caret-down" size={10} />
        </button>
      </Tooltip>
      <button type="button" className="ws-btn ws-btn-ghost ws-btn-sm" onClick={() => void actions.send({ kind: 'draft.addFlow' })} data-ws="flows-add">
        <Icon name="plus" size={11} />
        flow
      </button>
    </>
  );
  return (
    <Section
      id="flows"
      title="Flows"
      count={draft.flows.length > 0 ? draft.flows.length : null}
      actions={headActions}
      collapsible
      collapsed={isCollapsed}
      onCollapse={onCollapse}
      summary={
        <span className="ws-row" data-ws="flows-summary">
          {active && <span className="ws-fill-flow-dot" />}
          {flowsSummary(draft)}
        </span>
      }
    >
      <div className="ws-col" data-browsing={ui.browsing}>
        {ui.switcher && <FlowSwitcher draft={draft} menuRef={switcherRef} onClose={() => actions.setUi({ switcher: false })} />}
        {draft.flows.length === 0 && (
          <div className="ws-col">
            <span className="ws-meta">No flows. Record the clicks and typing a page needs before its data shows; the first step creates a flow.</span>
            <button type="button" className="ws-dashed" onClick={ui.browsing ? actions.stopBrowsing : actions.startBrowsing} data-ws="flows-record">
              <Icon name="record" size={11} />
              {ui.browsing ? 'Stop recording' : 'Record steps'} <Kbd>B</Kbd>
            </button>
          </div>
        )}
        {called.length > 0 && (
          <span className="ws-group-label" data-ws="flows-reusable">
            Reusable <span className="ws-faint">· via call step</span>
          </span>
        )}
        {called.map(({ f, i }) => (
          <FlowCard key={f.name} draft={draft} flow={f} index={i} />
        ))}
        {reactive.length > 0 && (
          <span className="ws-group-label" data-ws="flows-reactive">
            Reactive <span className="ws-faint">· fire on trigger</span>
          </span>
        )}
        {reactive.map(({ f, i }) => (
          <FlowCard key={f.name} draft={draft} flow={f} index={i} />
        ))}
      </div>
    </Section>
  );
}
