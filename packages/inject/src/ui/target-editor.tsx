import { useRef, useState } from 'react';
import { isDraftRefTarget, isDraftSelectorTarget, type Crumb, type DraftStep, type EnclosingScope, type TargetEdit, type TargetRef } from '@webscoop/core/page';
import { SelectorCandidateList } from './candidates';
import { useActions, useSnapshot } from './context';
import { FrameCard } from './frame';
import { Icon } from './icons';
import { ElementInspector } from './picking';
import { SelectorChip } from './selector-chip';
import { SelectorInput } from './selector-input';
import type { Actions } from '../store';
import { useRevealOnPick } from './reveal';
import { Kbd } from './shell';
import { Tooltip } from './tooltip';

type Target = NonNullable<DraftStep['target']>;

const VAR_TOKEN = /\{[A-Za-z_][A-Za-z0-9_]*\}/;
const hasVarToken = (text: string) => VAR_TOKEN.test(text);

export const sameRef = (a: TargetRef, b: TargetRef): boolean => JSON.stringify(a) === JSON.stringify(b);
const textOf = (c: { strategy: string; value: string }) => `${c.strategy}=${c.value}`;

/**
 * The target editor of a step, a reactive flow's trigger, or the paginate
 * target: its chip, how many candidates it has, Re-pick and Edit selector,
 * and the typed selector input while it is open.
 */
export function TargetEditor({
  targetRef,
  target,
  edit,
  disabled = null,
  onClear,
  enclosingScope,
  onBindRef,
  testId = 'step-target-edit',
}: {
  targetRef: TargetRef;
  target: Target | undefined;
  /** The target edit in progress, of any target. */
  edit: TargetEdit | null;
  /** Why Re-pick and Edit selector are disabled. */
  disabled?: string | null;
  /** When provided and `target` is set, renders a subtle Clear button to remove the target. */
  onClear?: () => void;
  /** Enclosing `each` loop scope (`$var` elements + `{idx}` indices) for `I7`, `U1`, `W1`. */
  enclosingScope?: Pick<EnclosingScope, 'elements' | 'indices'>;
  /** Quick-bind callback for `Use $var` (`W1`). */
  onBindRef?: (ref: string) => void;
  testId?: string;
}) {
  const actions = useActions();
  const own = edit && sameRef(edit.ref, targetRef) ? edit : null;
  const start = (mode: 'pick' | 'type') => void actions.send({ kind: 'target.edit.start', ref: targetRef, mode });
  const selTarget = isDraftSelectorTarget(target) ? target : undefined;
  const refTarget = isDraftRefTarget(target) ? target : undefined;
  const n = selTarget?.selectors.length ?? 0;
  const parameterized = Boolean(selTarget?.selectors.some((c) => hasVarToken(c.value)));
  const loopElements = enclosingScope?.elements ?? [];
  const loopIndices = enclosingScope?.indices ?? [];
  return (
    <div className="ws-col ws-spacer" data-ws={testId}>
      <div className="ws-row ws-wrap">
        <span className="ws-row" data-ws={`${testId}-chip`}>
          {refTarget ? (
            <span className="ws-pill ws-pill-var" data-ws={`${testId}-ref-chip`}>
              {refTarget.ref}
            </span>
          ) : selTarget ? (
            <>
              <SelectorChip candidate={selTarget.selectors[0]!} level="page" />
              {selTarget.within && (
                <span className="ws-pill ws-pill-muted" data-ws={`${testId}-within-chip`}>
                  within {selTarget.within}
                </span>
              )}
            </>
          ) : (
            <span className="ws-target-empty">none yet</span>
          )}
          {parameterized && (
            <span className="ws-badge ws-badge-recipe" data-ws={`${testId}-var-badge`}>
              {'{var}'}
            </span>
          )}
        </span>
        {!target && loopElements.length > 0 && onBindRef && (
          <span className="ws-row" style={{ gap: '4px' }}>
            {loopElements.map((el) => (
              <button
                key={el}
                type="button"
                className="ws-btn ws-btn-sm ws-btn-outline"
                data-ws={`${testId}-use-$${el}`}
                onClick={() => onBindRef(`$${el}`)}
              >
                Use ${el}
              </button>
            ))}
          </span>
        )}
        {own && own.phase !== 'typing' ? (
          <span className="ws-meta" data-ws={`${testId}-repicking`}>
            re-picking…
          </span>
        ) : (
          <>
            <Tooltip content={disabled ?? 'Pick the element on the page'}>
              <button type="button" className="ws-btn ws-btn-sm" disabled={disabled !== null} onClick={() => start('pick')} data-ws={`${testId}-repick`}>
                <Icon name="crosshair-simple" size={12} />
                {target ? 'Re-pick' : 'Pick'}
              </button>
            </Tooltip>
            <Tooltip content={disabled ?? 'Type a selector'}>
              <button
                type="button"
                className={`ws-btn ws-btn-sm${own?.phase === 'typing' ? ' ws-btn-outline' : ' ws-btn-ghost'}`}
                disabled={disabled !== null}
                aria-pressed={own?.phase === 'typing' || undefined}
                onClick={() => (own?.phase === 'typing' ? void actions.send({ kind: 'target.edit.cancel' }) : start('type'))}
                data-ws={`${testId}-type`}
              >
                <Icon name="brackets-angle" size={12} />
                Edit selector
              </button>
            </Tooltip>
            {target && onClear && (
              <Tooltip content="Remove target">
                <button
                  type="button"
                  className="ws-btn ws-btn-sm ws-btn-ghost ws-btn-clear"
                  disabled={disabled !== null}
                  aria-label="Clear target"
                  onClick={onClear}
                  data-ws={`${testId}-clear`}
                >
                  <Icon name="x" size={11} />
                  Clear
                </button>
              </Tooltip>
            )}
          </>
        )}
      </div>
      {selTarget && (
        <span className="ws-meta ws-row" data-ws={`${testId}-candidates`}>
          <Icon name="stack" size={11} />
          {n} candidate{n === 1 ? '' : 's'}, first used
        </span>
      )}
      {disabled && (
        <span className="ws-meta ws-tone-warn-text" data-ws={`${testId}-disabled`}>
          {disabled}
        </span>
      )}
      {own?.phase === 'typing' && (
        <TypedTarget targetRef={targetRef} initial={selTarget ? textOf(selTarget.selectors[0]!) : ''} loopIndices={loopIndices} testId={testId} />
      )}
    </div>
  );
}

type LiveCountResult = { count: number; error: string | null; evaluated?: string | null; warning?: string | null };

/** What the live count of typed target text says. */
function typedStatus(result: LiveCountResult): { text: string; tone: 'ok' | 'warn' } | null {
  if (result.error) return null;
  if (result.warning) return { text: result.warning, tone: 'warn' };
  if (result.count === 0) return { text: 'Matches nothing on this page. Use still saves it.', tone: 'warn' };
  if (result.count === 1) return { text: '1 match', tone: 'ok' };
  return { text: `${result.count} matches. The first match is used.`, tone: 'warn' };
}

/**
 * The typed selector input of a target edit: the live count in the target's
 * window and frame, clickable `{var}` insert chips for step targets, live
 * evaluated preview, a warning for 0 matches or unset test values, an error
 * for invalid text or secret vars, and Use, which puts it first.
 */
export function TypedTarget({
  targetRef,
  initial,
  testId,
  cancel = true,
  loopIndices = [],
}: {
  targetRef: TargetRef;
  initial: string;
  testId: string;
  cancel?: boolean;
  loopIndices?: readonly string[];
}) {
  const actions = useActions();
  const vars = useSnapshot().host?.draft.vars ?? [];
  const [seed, setSeed] = useState(initial);
  const [live, setLive] = useState<{ text: string; result: LiveCountResult | null }>({ text: initial, result: null });
  const invalid = Boolean(live.result?.error);
  const status = live.result ? typedStatus(live.result) : null;
  const isStep = targetRef.kind === 'step';
  const parameterized = hasVarToken(live.text);
  const insertVar = (name: string) => {
    const base = live.text || seed;
    const next = base ? `${base}{${name}}` : `css={${name}}`;
    setSeed(next);
    setLive((prev) => ({ ...prev, text: next }));
  };
  const apply = (text: string) => {
    if (!text || invalid) return;
    actions.previewSelector?.(null);
    void actions.send({ kind: 'target.edit.apply', ref: targetRef, by: 'selector', selector: text });
  };
  const close = () => {
    actions.previewSelector?.(null);
    void actions.send({ kind: 'target.edit.cancel' });
  };
  return (
    <div className="ws-col ws-typed-card" data-ws={`${testId}-input`} data-invalid={invalid || undefined}>
      <div className="ws-row ws-row-between">
        <span className="ws-caps">Typed selector</span>
        <span className="ws-meta">prefilled from primary</span>
      </div>
      <SelectorInput
        value={seed}
        label="Target selector"
        testId={`${testId}-selector`}
        counter={(text) => actions.countTarget?.(targetRef, text) ?? Promise.resolve(null)}
        onLive={(text, result) => {
          setLive({ text, result });
          actions.previewSelector?.(result && !result.error && result.count > 1 ? text : null);
        }}
        onSubmit={apply}
        onEscape={cancel ? close : undefined}
      />
      {isStep && (vars.length > 0 || loopIndices.length > 0) && (
        <div className="ws-row ws-wrap" data-ws={`${testId}-var-chips`}>
          <span className="ws-meta">Insert:</span>
          {vars.map((v) =>
            v.secret || v.type === 'path' ? (
              <Tooltip key={v.name} content={v.secret ? 'Secret vars cannot be used in selectors' : 'Path vars cannot be used in selectors'}>
                <span className="ws-var-chip ws-var-chip-locked" data-ws="var-chip" data-var={v.name} data-locked="true">
                  <Icon name="lock-simple" size={9} />
                  {`{${v.name}}`}
                </span>
              </Tooltip>
            ) : (
              <button
                key={v.name}
                type="button"
                className="ws-var-chip"
                onClick={() => insertVar(v.name)}
                data-ws="var-chip"
                data-var={v.name}
              >
                {`{${v.name}}`}
              </button>
            ),
          )}
          {loopIndices.map((idx) => (
            <button
              key={`idx-${idx}`}
              type="button"
              className="ws-var-chip ws-pill-idx"
              onClick={() => insertVar(idx)}
              data-ws="index-chip"
              data-index={idx}
            >
              {`{${idx}}`}
            </button>
          ))}
        </div>
      )}
      {live.result?.evaluated && !live.result.error && (
        <div className="ws-row ws-var-evaluated" data-ws={`${testId}-evaluated`}>
          <span className="ws-dot-ok">●</span>
          <span className="ws-mono-sm ws-ellipsis">
            Evaluated: {live.result.evaluated} → {live.result.count} match{live.result.count === 1 ? '' : 'es'}
          </span>
        </div>
      )}
      {status && (
        <span className={`ws-meta${status.tone === 'warn' ? ' ws-tone-warn-text' : ''}`} data-ws={`${testId}-status`} data-count={live.result?.count}>
          {status.text}
        </span>
      )}
      {isStep && parameterized && (
        <div className="ws-var-healing-note" data-ws={`${testId}-healing-note`}>
          <Icon name="sparkle" size={12} />
          <span>
            <strong>Healing with {'{var}'}:</strong> Candidate fallback promotes the winning {'{var}'} template (never runtime values). Fuzzy fingerprint matching is disabled for parameterized targets.
          </span>
        </div>
      )}
      <span className="ws-row">
        <span className="ws-spacer" />
        {cancel && (
          <button type="button" className="ws-btn ws-btn-ghost ws-btn-sm" onClick={close} data-ws={`${testId}-cancel`}>
            Cancel <Kbd>Esc</Kbd>
          </button>
        )}
        <button type="button" className="ws-btn ws-btn-outline ws-btn-lg" disabled={!live.text || invalid} onClick={() => apply(live.text)} data-ws={`${testId}-use`}>
          Use <Kbd>Enter</Kbd>
        </button>
      </span>
    </div>
  );
}

/**
 * The Pick section while a target is re-picked: a header naming the target
 * with a link back to it, then, after the pick, the inspector, the iframe
 * card, the ranked candidates, the typed input, and Use or Cancel.
 */
export function TargetPickPanel({ edit, trail, onBack }: { edit: TargetEdit; trail: Crumb[]; onBack: () => void }) {
  const actions = useActions();
  const selection = edit.selection;
  const cancel = () => void actions.send({ kind: 'target.edit.cancel' });
  const ref = useRef<HTMLDivElement>(null);
  useRevealOnPick(ref);
  return (
    <div className="ws-col" ref={ref} data-ws="pick-target" data-phase={edit.phase}>
      <div className="ws-row">
        <Icon name="crosshair-simple" size={13} />
        <span className="ws-title ws-spacer" data-ws="pick-target-title">
          {edit.title}
        </span>
        <button type="button" className="ws-link" onClick={onBack} data-ws="pick-target-back">
          <Icon name="arrow-left" size={12} />
          back
        </button>
      </div>
      {!selection ? (
        <div className="ws-pick-card">
          <div className="ws-row">
            <span className="ws-pick-dot" />
            <span className="ws-meta" data-ws="pick-target-waiting">
              Click the element on the page.
            </span>
          </div>
        </div>
      ) : (
        <>
          <ElementInspector selection={selection} trail={trail} onSelectPath={actions.selectPath} />
          {edit.frame && <FrameCard frame={edit.frame} />}
          <SelectorCandidateList candidates={selection.candidates} primary={edit.primary} onPrimary={(index) => void actions.send({ kind: 'inspect.primary', index })} level="page" />
          <TypedTarget key={selection.path.join('.')} targetRef={edit.ref} initial="" testId="pick-target-typed" cancel={false} />
        </>
      )}
      <span className="ws-row">
        <button type="button" className="ws-btn ws-btn-outline ws-btn-lg ws-spacer" disabled={!selection} onClick={() => void actions.send({ kind: 'target.edit.apply', ref: edit.ref, by: 'selection' })} data-ws="pick-target-use">
          <Icon name="check" weight="bold" size={12} />
          {edit.use} <Kbd>Enter</Kbd>
        </button>
        <button type="button" className="ws-btn ws-btn-lg" onClick={cancel} data-ws="pick-target-cancel">
          Cancel <Kbd>Esc</Kbd>
        </button>
      </span>
    </div>
  );
}

/** The back link of the Pick section: open the edited step, trigger, or paginate settings again. */
export function targetBack(edit: TargetEdit, host: { draft: { flows: { name: string }[] } }, actions: Pick<Actions, 'setUi'>): void {
  const ref = edit.ref;
  if (ref.kind === 'step' && ref.flow !== undefined && ref.index !== undefined) actions.setUi({ editingStep: { flow: ref.flow, index: ref.index }, focusedStep: { flow: ref.flow, index: ref.index } });
  else if (ref.kind === 'pagination') actions.setUi({ paginateOpen: true });
  else if (ref.kind === 'trigger') {
    const name = host.draft.flows[ref.flow]?.name;
    if (name) actions.setUi({ openFlows: [name] });
  }
}
