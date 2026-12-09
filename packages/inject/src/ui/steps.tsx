import { useState } from 'react';
import {
  enclosingScopeAt,
  isDraftRefTarget,
  isDraftSelectorTarget,
  type Draft,
  type DraftCondition,
  type DraftStep,
  type StepBranch,
  type StepKind,
  type StepOwner,
  type StepPatch,
  type StepPath,
  type StepPathSegment,
} from '@webscoop/core/page';
import { AddStepTrigger } from './add-step-menu';
import { useActions } from './context';
import { CallEditor, EachEditor, ExtractEditor, IfEditor, PaginateEditor } from './control-flow-editors';
import { Icon } from './icons';
import { Section } from './section';

/** Compact condition preview for a collapsed `if` step row. */
function conditionSummary(c: DraftCondition | undefined): string {
  if (!c) return 'condition';
  if (c.kind === 'and') return c.conditions.map(conditionSummary).join(' and ');
  if (c.kind === 'or') return c.conditions.map(conditionSummary).join(' or ');
  if (c.kind === 'not') return `not ${conditionSummary(c.condition)}`;
  const subject =
    'ref' in c && c.ref
      ? c.ref
      : 'list' in c && c.list
      ? c.list
      : 'target' in c && c.target?.selectors[0]
      ? c.target.selectors[0].value
      : '?';
  const within = 'within' in c && c.within ? ` within ${c.within}` : '';
  if (c.kind === 'matches') return `matches ${subject} "${c.selector}"`;
  if (c.kind === 'text') return `text ${subject} ${c.op} "${c.value}"`;
  if (c.kind === 'attr') return `attr ${subject}[${c.name}] ${c.op}${c.value !== undefined ? ` "${c.value}"` : ''}`;
  if (c.kind === 'count') return `count ${subject}${within} ${c.op} ${c.value}`;
  return `${c.kind} ${subject}${within}`;
}

/** Compact target/label preview for any step row. */
function stepSummary(step: DraftStep): string {
  if (step.kind === 'each') {
    const src = step.list ?? step.item?.selectors[0]?.value ?? '?';
    const idx = step.index ? ` (${step.index})` : '';
    const within = step.within ? ` within ${step.within}` : '';
    return `$${step.as ?? 'item'}${idx} in ${src}${within}`;
  }
  if (step.kind === 'if') return conditionSummary(step.condition);
  if (step.kind === 'paginate') {
    const parts: string[] = [step.mode ?? 'next'];
    if (step.driving) parts.push(`driving: ${step.driving}`);
    return `(${parts.join(', ')})`;
  }
  if (step.kind === 'call') return step.flow || '(select flow)';
  if (step.kind === 'extract') return step.table || '(select table)';
  if (isDraftRefTarget(step.target)) return step.target.ref;
  if (isDraftSelectorTarget(step.target)) {
    const sel = step.target.selectors[0]?.value ?? '';
    const within = step.target.within ? ` within ${step.target.within}` : '';
    return `${sel}${within}`;
  }
  if (step.kind === 'fill' || step.kind === 'press' || step.kind === 'wait') return step.value ?? step.until ?? '';
  if (step.kind === 'agent') return step.goal ?? '';
  return step.label ?? '';
}

function countStepsRecursive(steps: readonly DraftStep[]): number {
  let n = 0;
  for (const s of steps) {
    n++;
    if (s.do) n += countStepsRecursive(s.do);
    if (s.then) n += countStepsRecursive(s.then);
    if (s.else) n += countStepsRecursive(s.else);
  }
  return n;
}

function firstStepError(steps: readonly DraftStep[]): string | null {
  for (const s of steps) {
    if (s.error) return s.error;
    if (s.do) {
      const e = firstStepError(s.do);
      if (e) return e;
    }
    if (s.then) {
      const e = firstStepError(s.then);
      if (e) return e;
    }
    if (s.else) {
      const e = firstStepError(s.else);
      if (e) return e;
    }
  }
  return null;
}

/** First blocking error in `Steps` or `Flows`, for the footer Save/Test blocker. */
export function stepsBlocker(draft: Draft): string | null {
  if (draft.sequenceErrors.length > 0) return draft.sequenceErrors[0]!.message;
  const mainErr = firstStepError(draft.steps ?? []);
  if (mainErr) return mainErr;
  for (const f of draft.flows) {
    const err = firstStepError(f.steps);
    if (err) return err;
  }
  return null;
}

interface ActionStepInlineEditorProps {
  draft: Draft;
  owner: StepOwner;
  path: StepPath;
  step: DraftStep;
  elements: readonly string[];
  indices: readonly string[];
  onPatch: (patch: StepPatch) => void;
}

function ActionStepInlineEditor({ draft, owner, path, step, elements, indices, onPatch }: ActionStepInlineEditorProps) {
  const actions = useActions();
  const isRef = isDraftRefTarget(step.target);
  const selTarget = isDraftSelectorTarget(step.target) ? step.target : undefined;
  const [selectorText, setSelectorText] = useState(selTarget?.selectors[0]?.value ?? '');
  const [withinVar, setWithinVar] = useState(selTarget?.within ?? '');
  const targetMode: 'ref' | 'scoped' | 'selector' = isRef ? 'ref' : selTarget?.within ? 'scoped' : 'selector';

  const commitSelector = (sel: string, within: string) => {
    const trimmed = sel.trim();
    if (!trimmed) return;
    void actions.send({
      kind: 'step.setTarget',
      owner,
      path,
      target: {
        selectors: [{ strategy: 'css', value: trimmed, stability: 'medium' }],
        ...(within ? { within } : {}),
      },
    });
    if (within) {
      void actions.send({ kind: 'step.countScoped', owner, path, within, selector: trimmed });
    }
  };

  return (
    <div className="ws-cf-editor ws-col" data-ws="action-step-editor">
      {elements.length > 0 && (
        <div className="ws-cf-row">
          <span className="ws-cf-label">target</span>
          <div className="ws-seg" role="group" aria-label="Step target mode">
            <button
              type="button"
              className={`ws-seg-btn ${targetMode === 'selector' ? 'ws-seg-active' : ''}`}
              data-ws="target-mode-selector"
              onClick={() => {
                setWithinVar('');
                if (selectorText.trim()) commitSelector(selectorText, '');
                else void actions.send({ kind: 'step.setTarget', owner, path, target: null });
              }}
            >
              Selector
            </button>
            <button
              type="button"
              className={`ws-seg-btn ${targetMode === 'ref' ? 'ws-seg-active' : ''}`}
              data-ws="target-mode-ref"
              onClick={() => void actions.send({ kind: 'step.setTarget', owner, path, target: { ref: `$${elements[0]}` } })}
            >
              Loop element
            </button>
            <button
              type="button"
              className={`ws-seg-btn ${targetMode === 'scoped' ? 'ws-seg-active' : ''}`}
              data-ws="target-mode-scoped"
              onClick={() => {
                const w = withinVar || `$${elements[0]}`;
                setWithinVar(w);
                if (selectorText.trim()) commitSelector(selectorText, w);
              }}
            >
              Scoped
            </button>
          </div>
        </div>
      )}

      {!step.target && elements.length > 0 && (
        <div className="ws-row" style={{ gap: '4px', flexWrap: 'wrap' }}>
          {elements.map((el) => (
            <button
              key={el}
              type="button"
              className="ws-btn ws-btn-sm ws-btn-outline"
              data-ws={`quick-use-$${el}`}
              onClick={() => void actions.send({ kind: 'step.setTarget', owner, path, target: { ref: `$${el}` } })}
            >
              Use ${el}
            </button>
          ))}
        </div>
      )}

      {targetMode === 'ref' && isDraftRefTarget(step.target) ? (
        <div className="ws-cf-row">
          <span className="ws-cf-label">element</span>
          <select
            className="ws-input ws-cf-input ws-mono-sm"
            value={step.target.ref}
            data-ws="target-ref-select"
            onChange={(e) => void actions.send({ kind: 'step.setTarget', owner, path, target: { ref: e.target.value } })}
          >
            {elements.map((el) => (
              <option key={el} value={`$${el}`}>
                ${el}
              </option>
            ))}
          </select>
        </div>
      ) : (
        <>
          {targetMode === 'scoped' && elements.length > 0 && (
            <div className="ws-cf-row">
              <span className="ws-cf-label">within</span>
              <select
                className="ws-input ws-cf-input ws-mono-sm"
                value={withinVar || `$${elements[0]}`}
                data-ws="target-within-select"
                onChange={(e) => {
                  setWithinVar(e.target.value);
                  if (selectorText.trim()) commitSelector(selectorText, e.target.value);
                }}
              >
                {elements.map((el) => (
                  <option key={el} value={`$${el}`}>
                    ${el}
                  </option>
                ))}
              </select>
            </div>
          )}
          <div className="ws-cf-row">
            <span className="ws-cf-label">selector</span>
            <input
              type="text"
              className="ws-input ws-cf-input ws-mono-sm"
              value={selectorText}
              placeholder=".btn, [data-sku]"
              data-ws="step-target-selector"
              onChange={(e) => setSelectorText(e.target.value)}
              onBlur={() => commitSelector(selectorText, targetMode === 'scoped' ? withinVar || `$${elements[0] ?? ''}` : '')}
            />
          </div>
          {step.scopedCount && (
            <span className="ws-meta" data-ws="scoped-match-readout">
              Matches in {step.scopedCount.matched} of {step.scopedCount.total} {withinVar || selTarget?.within} items
            </span>
          )}
        </>
      )}

      {(step.kind === 'fill' || step.kind === 'press' || step.kind === 'wait') && (
        <div className="ws-col" style={{ gap: '4px' }}>
          <div className="ws-cf-row">
            <span className="ws-cf-label">value</span>
            <input
              type="text"
              className="ws-input ws-cf-input ws-mono-sm"
              value={step.value ?? ''}
              placeholder={step.kind === 'press' ? 'Enter' : step.kind === 'wait' ? '1000' : 'text or {var}'}
              data-ws="step-value-input"
              onChange={(e) => onPatch({ value: e.target.value })}
            />
          </div>
          {(draft.vars.length > 0 || indices.length > 0) && (
            <div className="ws-row" style={{ gap: '4px', flexWrap: 'wrap' }} data-ws="insert-var-bar">
              <span className="ws-meta">Insert:</span>
              {draft.vars.map((v) => (
                <button
                  key={v.name}
                  type="button"
                  className="ws-pill ws-pill-var"
                  onClick={() => onPatch({ value: `${step.value ?? ''}{${v.name}}` })}
                >
                  {`{${v.name}}`}
                </button>
              ))}
              {indices.map((idx) => (
                <button
                  key={idx}
                  type="button"
                  className="ws-pill ws-pill-idx"
                  data-ws={`insert-index-${idx}`}
                  onClick={() => onPatch({ value: `${step.value ?? ''}{${idx}}` })}
                >
                  {`{${idx}}`}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      <label className="ws-check ws-cf-check">
        <input type="checkbox" checked={step.optional} onChange={(e) => onPatch({ optional: e.target.checked })} />
        <span>optional</span>
      </label>
    </div>
  );
}

export interface StepTreeProps {
  draft: Draft;
  owner: StepOwner;
  steps: readonly DraftStep[];
  /** Root steps of this owner, used to derive enclosing `$var` / `{index}` scope cleanly at any depth. */
  rootSteps?: readonly DraftStep[];
  parentPath?: StepPathSegment[];
  branch?: StepBranch;
  numberPrefix?: string;
  depth?: number;
}

/** Shared recursive step-tree component rendered by both `StepsSection` and each expanded flow in `FlowsSection`. */
export function StepTree({
  draft,
  owner,
  steps,
  rootSteps,
  parentPath = [],
  branch,
  numberPrefix = '',
  depth = 0,
}: StepTreeProps) {
  const actions = useActions();
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [collapsedBodies, setCollapsedBodies] = useState<Record<string, boolean>>({});
  const [openMenuKey, setOpenMenuKey] = useState<string | null>(null);
  const [dragFrom, setDragFrom] = useState<StepPath | null>(null);
  const [dragOverIdx, setDragOverIdx] = useState<number | null>(null);

  const treeRoot = rootSteps ?? steps;

  const insertAt = (targetParent: StepPathSegment[], targetBranch: StepBranch | undefined, kind: StepKind) => {
    void actions.send({
      kind: 'step.insert',
      owner,
      ...(targetParent.length > 0 ? { parentPath: targetParent } : {}),
      ...(targetBranch ? { branch: targetBranch } : {}),
      stepKind: kind,
    });
  };

  return (
    <div className={`ws-step-tree ${depth > 0 ? 'ws-step-tree-nested' : ''}`} data-ws={depth === 0 ? `step-tree-${owner}` : undefined}>
      {steps.map((step, idx) => {
        const path: StepPath = branch ? [...parentPath, branch, idx] : [...parentPath, idx];
        const key = path.join('.');
        const num = numberPrefix ? `${numberPrefix}.${idx + 1}` : `${idx + 1}`;
        const isContainer = step.kind === 'each' || step.kind === 'if' || step.kind === 'paginate';
        const isEditing = Boolean(expanded[key]);
        const bodyCollapsed = Boolean(collapsedBodies[key]);
        const scope = enclosingScopeAt(treeRoot, path);
        const onPatch = (patch: StepPatch) => void actions.send({ kind: 'step.update', owner, path, patch });

        return (
          <div
            key={key}
            className={`ws-step-node ${step.disabled ? 'ws-step-disabled' : ''} ${step.error ? 'ws-step-has-error' : ''} ${dragOverIdx === idx ? 'ws-step-drop-target' : ''}`}
            data-ws={`step-node-${key}`}
            draggable
            onDragStart={(e) => {
              e.stopPropagation();
              setDragFrom(path);
              e.dataTransfer?.setData('application/x-ws-step', JSON.stringify({ owner, path }));
            }}
            onDragOver={(e) => {
              e.preventDefault();
              e.stopPropagation();
              setDragOverIdx(idx);
            }}
            onDragLeave={() => setDragOverIdx(null)}
            onDrop={(e) => {
              e.preventDefault();
              e.stopPropagation();
              setDragOverIdx(null);
              let from = dragFrom;
              const raw = e.dataTransfer?.getData('application/x-ws-step');
              if (raw) {
                try {
                  const parsed = JSON.parse(raw) as { owner: StepOwner; path: StepPath };
                  if (parsed.owner === owner) from = parsed.path;
                } catch {
                  // ignore malformed drag payload
                }
              }
              if (from) {
                void actions.send({
                  kind: 'step.move',
                  owner,
                  from,
                  ...(parentPath.length > 0 ? { toParentPath: parentPath } : {}),
                  ...(branch ? { toBranch: branch } : {}),
                  toIndex: idx,
                });
              }
              setDragFrom(null);
            }}
          >
            <div className="ws-step-row">
              {isContainer && (
                <button
                  type="button"
                  className="ws-icon-btn ws-step-chev"
                  aria-label={bodyCollapsed ? 'Expand container' : 'Collapse container'}
                  onClick={() => setCollapsedBodies((prev) => ({ ...prev, [key]: !prev[key] }))}
                >
                  <Icon name={bodyCollapsed ? 'caret-right' : 'caret-down'} size={10} />
                </button>
              )}
              <span className="ws-step-num">{num}</span>
              <button
                type="button"
                className="ws-step-head"
                onClick={() => setExpanded((prev) => ({ ...prev, [key]: !prev[key] }))}
                data-ws={`step-toggle-${key}`}
              >
                <span className={`ws-step-kind ws-step-kind-${step.kind}`}>{step.kind}</span>
                <span className="ws-step-summary">{stepSummary(step)}</span>
              </button>
              <div className="ws-step-actions">
                <button
                  type="button"
                  className="ws-icon-btn"
                  title={step.disabled ? 'Enable step' : 'Disable step'}
                  aria-label={step.disabled ? 'Enable step' : 'Disable step'}
                  onClick={() => void actions.send({ kind: 'step.toggleDisabled', owner, path })}
                  data-ws={`step-disable-${key}`}
                >
                  <Icon name={step.disabled ? 'eye-slash' : 'eye'} size={11} />
                </button>
                <button
                  type="button"
                  className="ws-icon-btn"
                  title="Remove step"
                  aria-label="Remove step"
                  onClick={() => void actions.send({ kind: 'step.remove', owner, path })}
                  data-ws={`step-remove-${key}`}
                >
                  <Icon name="trash" size={11} />
                </button>
              </div>
            </div>

            {step.error && (
              <div className="ws-step-error" data-ws={`step-error-${key}`}>
                <Icon name="warning" size={11} />
                <span>{step.error}</span>
              </div>
            )}

            {isEditing && (
              <div className="ws-step-editor-wrap">
                {step.kind === 'each' ? (
                  <EachEditor draft={draft} owner={owner} path={path} step={step} scope={scope} onPatch={onPatch} />
                ) : step.kind === 'if' ? (
                  <IfEditor draft={draft} owner={owner} path={path} step={step} scope={scope} onPatch={onPatch} />
                ) : step.kind === 'call' ? (
                  <CallEditor draft={draft} owner={owner} path={path} step={step} scope={scope} onPatch={onPatch} />
                ) : step.kind === 'paginate' ? (
                  <PaginateEditor draft={draft} owner={owner} path={path} step={step} scope={scope} onPatch={onPatch} />
                ) : step.kind === 'extract' ? (
                  <ExtractEditor draft={draft} owner={owner} path={path} step={step} scope={scope} onPatch={onPatch} />
                ) : (
                  <ActionStepInlineEditor
                    draft={draft}
                    owner={owner}
                    path={path}
                    step={step}
                    elements={scope.elements}
                    indices={scope.indices}
                    onPatch={onPatch}
                  />
                )}
              </div>
            )}

            {isContainer && !bodyCollapsed && (
              <div className="ws-tree-children">
                {step.kind === 'if' ? (
                  <>
                    <div className="ws-branch-label">then</div>
                    <StepTree
                      draft={draft}
                      owner={owner}
                      steps={step.then ?? []}
                      rootSteps={treeRoot}
                      parentPath={path}
                      branch="then"
                      numberPrefix={num}
                      depth={depth + 1}
                    />
                    <AddStepTrigger
                      compact
                      label="Add step"
                      testId={`add-step-${key}-then`}
                      open={openMenuKey === `${key}:then`}
                      onToggle={() => setOpenMenuKey((k) => (k === `${key}:then` ? null : `${key}:then`))}
                      onClose={() => setOpenMenuKey(null)}
                      onSelect={(k) => insertAt(path, 'then', k)}
                    />
                    {step.else !== undefined && (
                      <>
                        <div className="ws-branch-label">else</div>
                        <StepTree
                          draft={draft}
                          owner={owner}
                          steps={step.else}
                          rootSteps={treeRoot}
                          parentPath={path}
                          branch="else"
                          numberPrefix={`${num}e`}
                          depth={depth + 1}
                        />
                        <AddStepTrigger
                          compact
                          label="Add step"
                          testId={`add-step-${key}-else`}
                          open={openMenuKey === `${key}:else`}
                          onToggle={() => setOpenMenuKey((k) => (k === `${key}:else` ? null : `${key}:else`))}
                          onClose={() => setOpenMenuKey(null)}
                          onSelect={(k) => insertAt(path, 'else', k)}
                        />
                      </>
                    )}
                  </>
                ) : (
                  <>
                    <StepTree
                      draft={draft}
                      owner={owner}
                      steps={step.do ?? []}
                      rootSteps={treeRoot}
                      parentPath={path}
                      branch="do"
                      numberPrefix={num}
                      depth={depth + 1}
                    />
                    <AddStepTrigger
                      compact
                      label="Add step"
                      testId={`add-step-${key}-do`}
                      open={openMenuKey === `${key}:do`}
                      onToggle={() => setOpenMenuKey((k) => (k === `${key}:do` ? null : `${key}:do`))}
                      onClose={() => setOpenMenuKey(null)}
                      onSelect={(k) => insertAt(path, 'do', k)}
                    />
                  </>
                )}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

/** Top-level `Steps` section (main unified step tree), replacing legacy `SequenceSection`. */
export function StepsSection({
  draft,
  collapsed,
  onCollapse,
}: {
  draft: Draft;
  collapsed: boolean;
  onCollapse: (collapsed: boolean) => void;
}) {
  const actions = useActions();
  const [menuOpen, setMenuOpen] = useState(false);
  const steps = draft.steps ?? [];
  const total = countStepsRecursive(steps);
  const error = stepsBlocker(draft);
  const isRecordingMain = draft.recordingTarget === 'main';

  const summary = (
    <span className="ws-row" style={{ gap: '6px' }}>
      <span className="ws-meta">
        {total} {total === 1 ? 'step' : 'steps'}
      </span>
      {error && (
        <span className="ws-badge ws-badge-danger" data-ws="steps-collapsed-error">
          error
        </span>
      )}
    </span>
  );

  return (
    <Section
      id="steps"
      title="Steps"
      count={total}
      collapsible
      collapsed={collapsed}
      onCollapse={onCollapse}
      summary={summary}
      actions={
        <div className="ws-row" style={{ gap: '4px' }}>
          {isRecordingMain && <span className="ws-badge ws-badge-accent">REC</span>}
          <AddStepTrigger
            open={menuOpen}
            testId="steps-add-step"
            onToggle={() => setMenuOpen((v) => !v)}
            onClose={() => setMenuOpen(false)}
            onSelect={(kind) => void actions.send({ kind: 'step.insert', owner: 'main', stepKind: kind })}
          />
        </div>
      }
    >
      <div className="ws-col" style={{ gap: '6px' }} data-ws="steps-section-body">
        {steps.length === 0 ? (
          <span className="ws-meta">No steps yet — click + Add step or record in browse mode.</span>
        ) : (
          <StepTree draft={draft} owner="main" steps={steps} />
        )}
      </div>
    </Section>
  );
}
