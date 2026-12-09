import { useState } from 'react';
import {
  ATTR_CONDITION_OPS,
  CONDITION_KINDS,
  COUNT_CONDITION_OPS,
  PAGINATE_MODES,
  STRING_CONDITION_OPS,
  type Draft,
  type DraftCondition,
  type DraftStep,
  type EnclosingScope,
  type StepOwner,
  type StepPatch,
  type StepPath,
} from '@webscoop/core/page';
import { useActions, useSnapshot } from './context';
import { Icon } from './icons';
import { TargetEditor } from './target-editor';

interface EditorBaseProps {
  draft: Draft;
  owner: StepOwner;
  path: StepPath;
  step: DraftStep;
  scope: EnclosingScope;
  onPatch: (patch: StepPatch) => void;
}

/** `C2`: Expanded `each` loop editor. */
export function EachEditor({ draft, owner, path, step, scope, onPatch }: EditorBaseProps) {
  const actions = useActions();
  const isNamed = step.list !== undefined;
  const lists = draft.lists ?? [];
  const [inlineSel, setInlineSel] = useState(step.item?.selectors[0]?.value ?? '');

  const switchSource = (mode: 'named' | 'inline') => {
    if (mode === 'named') {
      const first = lists[0]?.name ?? '';
      onPatch({ list: first, item: null });
    } else {
      onPatch({
        list: null,
        item: step.item ?? {
          selectors: [{ strategy: 'css', value: inlineSel.trim() || '.item', stability: 'fragile' }],
          exclude: [],
          count: null,
          total: null,
        },
      });
    }
  };

  return (
    <div className="ws-cf-editor ws-col" data-ws="each-editor">
      <div className="ws-cf-row">
        <span className="ws-cf-label">source</span>
        <div className="ws-seg" role="group" aria-label="Each list source">
          <button type="button" className={`ws-seg-btn ${isNamed ? 'ws-seg-active' : ''}`} onClick={() => switchSource('named')} data-ws="each-source-named">
            Named list
          </button>
          <button type="button" className={`ws-seg-btn ${!isNamed ? 'ws-seg-active' : ''}`} onClick={() => switchSource('inline')} data-ws="each-source-inline">
            Inline
          </button>
        </div>
      </div>

      {isNamed ? (
        <div className="ws-cf-row">
          <span className="ws-cf-label">list</span>
          <select
            className="ws-input ws-cf-input"
            value={step.list ?? ''}
            onChange={(e) => onPatch({ list: e.target.value })}
            data-ws="each-list-select"
          >
            <option value="">Select list…</option>
            {lists.map((l) => (
              <option key={l.name} value={l.name}>
                {l.name}
                {l.count !== null ? ` (${l.count})` : ''}
              </option>
            ))}
          </select>
        </div>
      ) : (
        <div className="ws-col" style={{ gap: '6px' }}>
          <div className="ws-cf-row">
            <span className="ws-cf-label">selector</span>
            <input
              type="text"
              className="ws-input ws-cf-input ws-mono-sm"
              value={inlineSel}
              placeholder=".option-item"
              data-ws="each-inline-selector"
              onChange={(e) => setInlineSel(e.target.value)}
              onBlur={() => {
                const v = inlineSel.trim();
                if (!v) return;
                onPatch({
                  item: {
                    ...(step.item ?? { exclude: [], count: null, total: null }),
                    selectors: [{ strategy: 'css', value: v, stability: 'medium' }],
                  },
                });
              }}
            />
          </div>
          <div className="ws-cf-row">
            <span className="ws-cf-label" />
            <button
              type="button"
              className="ws-btn ws-btn-sm ws-btn-outline"
              data-ws="each-promote-list"
              onClick={() => void actions.send({ kind: 'list.promote', source: { kind: 'each', owner, path } })}
            >
              <Icon name="plus" size={11} />
              Promote to named List
            </button>
          </div>
        </div>
      )}

      {scope.elements.length > 0 && (
        <div className="ws-cf-row">
          <span className="ws-cf-label">within</span>
          <select
            className="ws-input ws-cf-input"
            value={step.within ?? ''}
            onChange={(e) => onPatch({ within: e.target.value || null })}
            data-ws="each-within-select"
          >
            <option value="">page</option>
            {scope.elements.map((el) => (
              <option key={el} value={`$${el}`}>
                ${el}
              </option>
            ))}
          </select>
        </div>
      )}

      <div className="ws-cf-row ws-cf-row-split">
        <label className="ws-cf-field">
          <span className="ws-cf-label">as $</span>
          <input
            type="text"
            className="ws-input ws-mono-sm"
            value={step.as ?? ''}
            placeholder="opt"
            data-ws="each-as-input"
            onChange={(e) => onPatch({ as: e.target.value.replace(/^\$/, '') })}
          />
        </label>
        <label className="ws-cf-field">
          <span className="ws-cf-label">index</span>
          <input
            type="text"
            className="ws-input ws-mono-sm"
            value={step.index ?? ''}
            placeholder="ci"
            data-ws="each-index-input"
            onChange={(e) => onPatch({ index: e.target.value.replace(/[{}]/g, '') || null })}
          />
        </label>
      </div>

      <label className="ws-check ws-cf-check">
        <input
          type="checkbox"
          checked={step.optional ?? false}
          onChange={(e) => onPatch({ optional: e.target.checked })}
          data-ws="each-optional"
        />
        <span>optional (skip silently when 0 items match)</span>
      </label>
    </div>
  );
}

/** Normalize a condition into `{ op: 'and' | 'or', items: DraftCondition[] }` for compound editing. */
function flattenCondition(cond: DraftCondition | undefined): { combinator: 'and' | 'or'; items: DraftCondition[] } {
  if (!cond) {
    return {
      combinator: 'and',
      items: [{ kind: 'exists', target: { selectors: [{ strategy: 'css', value: '.target', stability: 'fragile' }] } }],
    };
  }
  if (cond.kind === 'and') return { combinator: 'and', items: cond.conditions };
  if (cond.kind === 'or') return { combinator: 'or', items: cond.conditions };
  return { combinator: 'and', items: [cond] };
}

function unflattenCondition(combinator: 'and' | 'or', items: DraftCondition[]): DraftCondition {
  if (items.length === 1) return items[0]!;
  return { kind: combinator, conditions: items };
}

function defaultLeaf(kind: (typeof CONDITION_KINDS)[number], lists: readonly { name: string }[], scope: EnclosingScope): DraftCondition {
  const ref = scope.elements[0] ? `$${scope.elements[0]}` : undefined;
  const target = { selectors: [{ strategy: 'css' as const, value: '.target', stability: 'fragile' as const }] };
  switch (kind) {
    case 'exists':
      return lists[0] ? { kind: 'exists', list: lists[0].name } : ref ? { kind: 'exists', ref } : { kind: 'exists', target };
    case 'visible':
    case 'enabled':
    case 'disabled':
      return ref ? { kind, ref } : { kind, target };
    case 'matches':
      return ref ? { kind: 'matches', ref, selector: '.sold-out' } : { kind: 'matches', target, selector: '.sold-out' };
    case 'text':
      return ref ? { kind: 'text', ref, op: 'contains', value: '' } : { kind: 'text', target, op: 'contains', value: '' };
    case 'attr':
      return ref ? { kind: 'attr', ref, name: 'aria-disabled', op: 'equals', value: 'true' } : { kind: 'attr', target, name: 'aria-disabled', op: 'equals', value: 'true' };
    case 'count':
    default:
      return lists[0] ? { kind: 'count', list: lists[0].name, op: 'gt', value: 0 } : { kind: 'count', target, op: 'gt', value: 0 };
  }
}

/** `C3`: Expanded `if` condition editor supporting all 8 predicates, `and`/`or`/`not`, and `else` toggle. */
export function IfEditor({ draft, step, scope, onPatch }: EditorBaseProps) {
  const lists = draft.lists ?? [];
  const { combinator, items } = flattenCondition(step.condition);

  const commit = (nextCombinator: 'and' | 'or', nextItems: DraftCondition[]) => {
    onPatch({ condition: unflattenCondition(nextCombinator, nextItems) });
  };

  const updateItem = (idx: number, nextItem: DraftCondition) => {
    commit(combinator, items.map((c, i) => (i === idx ? nextItem : c)));
  };

  return (
    <div className="ws-cf-editor ws-col" data-ws="if-editor">
      {items.length > 1 && (
        <div className="ws-cf-row">
          <span className="ws-cf-label">match</span>
          <div className="ws-seg" role="group" aria-label="Condition combinator">
            <button type="button" className={`ws-seg-btn ${combinator === 'and' ? 'ws-seg-active' : ''}`} onClick={() => commit('and', items)} data-ws="if-comb-and">
              all (and)
            </button>
            <button type="button" className={`ws-seg-btn ${combinator === 'or' ? 'ws-seg-active' : ''}`} onClick={() => commit('or', items)} data-ws="if-comb-or">
              any (or)
            </button>
          </div>
        </div>
      )}

      {items.map((raw, idx) => {
        const negated = raw.kind === 'not';
        const leaf = negated ? raw.condition : raw;
        if (leaf.kind === 'and' || leaf.kind === 'or' || leaf.kind === 'not') return null;

        const setLeaf = (updated: DraftCondition) => updateItem(idx, negated ? { kind: 'not', condition: updated } : updated);
        const toggleNot = () => updateItem(idx, negated ? leaf : { kind: 'not', condition: leaf });

        const canUseList = leaf.kind === 'exists' || leaf.kind === 'count';
        const canUseRef = leaf.kind !== 'count';
        const subjectMode: 'ref' | 'list' | 'selector' =
          'ref' in leaf && leaf.ref ? 'ref' : 'list' in leaf && leaf.list ? 'list' : 'selector';

        return (
          <div key={idx} className="ws-if-cond-card ws-col" data-ws={`if-cond-${idx}`}>
            <div className="ws-row" style={{ gap: '4px', flexWrap: 'wrap' }}>
              <button
                type="button"
                className={`ws-btn ws-btn-sm ${negated ? 'ws-btn-primary' : 'ws-btn-quiet'}`}
                onClick={toggleNot}
                data-ws={`if-cond-not-${idx}`}
              >
                not
              </button>
              <select
                className="ws-input ws-cf-mini"
                value={leaf.kind}
                onChange={(e) => setLeaf(defaultLeaf(e.target.value as (typeof CONDITION_KINDS)[number], lists, scope))}
                data-ws={`if-cond-kind-${idx}`}
              >
                {CONDITION_KINDS.map((k) => (
                  <option key={k} value={k}>
                    {k}
                  </option>
                ))}
              </select>

              <select
                className="ws-input ws-cf-mini"
                value={subjectMode}
                data-ws={`if-cond-subject-mode-${idx}`}
                onChange={(e) => {
                  const m = e.target.value as 'ref' | 'list' | 'selector';
                  const { target: _t, ...withoutTarget } = leaf as Record<string, unknown>;
                  delete withoutTarget.ref;
                  delete withoutTarget.list;
                  if (m === 'ref' && canUseRef) {
                    setLeaf({ ...withoutTarget, ref: `$${scope.elements[0] ?? 'opt'}` } as DraftCondition);
                  } else if (m === 'list' && canUseList) {
                    setLeaf({ ...withoutTarget, list: lists[0]?.name ?? '' } as DraftCondition);
                  } else {
                    setLeaf({ ...withoutTarget, target: { selectors: [{ strategy: 'css', value: '.target', stability: 'fragile' }] } } as DraftCondition);
                  }
                }}
              >
                {canUseRef && scope.elements.length > 0 && <option value="ref">$var</option>}
                {canUseList && lists.length > 0 && <option value="list">List</option>}
                <option value="selector">Selector</option>
              </select>

              {items.length > 1 && (
                <button
                  type="button"
                  className="ws-icon-btn"
                  aria-label="Remove condition"
                  onClick={() => commit(combinator, items.filter((_, i) => i !== idx))}
                >
                  <Icon name="x" size={11} />
                </button>
              )}
            </div>

            {subjectMode === 'ref' && 'ref' in leaf && (
              <select
                className="ws-input ws-cf-input ws-mono-sm"
                value={leaf.ref ?? ''}
                onChange={(e) => setLeaf({ ...leaf, ref: e.target.value } as DraftCondition)}
                data-ws={`if-cond-ref-${idx}`}
              >
                {scope.elements.map((el) => (
                  <option key={el} value={`$${el}`}>
                    ${el}
                  </option>
                ))}
              </select>
            )}

            {subjectMode === 'list' && 'list' in leaf && (
              <select
                className="ws-input ws-cf-input"
                value={leaf.list ?? ''}
                onChange={(e) => setLeaf({ ...leaf, list: e.target.value } as DraftCondition)}
                data-ws={`if-cond-list-${idx}`}
              >
                {lists.map((l) => (
                  <option key={l.name} value={l.name}>
                    {l.name}
                  </option>
                ))}
              </select>
            )}

            {subjectMode === 'selector' && 'target' in leaf && (
              <input
                type="text"
                className="ws-input ws-cf-input ws-mono-sm"
                value={leaf.target?.selectors[0]?.value ?? ''}
                placeholder="CSS selector"
                data-ws={`if-cond-selector-${idx}`}
                onChange={(e) =>
                  setLeaf({
                    ...leaf,
                    target: {
                      ...(leaf.target ?? {}),
                      selectors: [{ strategy: 'css', value: e.target.value, stability: 'medium' }],
                    },
                  } as DraftCondition)
                }
              />
            )}

            {subjectMode !== 'ref' && scope.elements.length > 0 && (
              <div className="ws-cf-row">
                <span className="ws-cf-label">within</span>
                <select
                  className="ws-input ws-cf-input"
                  value={leaf.within ?? ''}
                  onChange={(e) => {
                    const next = { ...leaf } as Record<string, unknown>;
                    if (e.target.value) next.within = e.target.value;
                    else delete next.within;
                    setLeaf(next as DraftCondition);
                  }}
                >
                  <option value="">page</option>
                  {scope.elements.map((el) => (
                    <option key={el} value={`$${el}`}>
                      ${el}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {leaf.kind === 'matches' && (
              <input
                type="text"
                className="ws-input ws-cf-input ws-mono-sm"
                value={leaf.selector}
                placeholder=".sold-out, [disabled]"
                data-ws={`if-cond-matches-${idx}`}
                onChange={(e) => setLeaf({ ...leaf, selector: e.target.value })}
              />
            )}

            {leaf.kind === 'text' && (
              <div className="ws-row" style={{ gap: '4px' }}>
                <select className="ws-input ws-cf-mini" value={leaf.op} onChange={(e) => setLeaf({ ...leaf, op: e.target.value as (typeof STRING_CONDITION_OPS)[number] })}>
                  {STRING_CONDITION_OPS.map((op) => (
                    <option key={op} value={op}>
                      {op}
                    </option>
                  ))}
                </select>
                <input type="text" className="ws-input ws-cf-input" value={leaf.value} placeholder="text value" onChange={(e) => setLeaf({ ...leaf, value: e.target.value })} />
              </div>
            )}

            {leaf.kind === 'attr' && (
              <div className="ws-col" style={{ gap: '4px' }}>
                <div className="ws-row" style={{ gap: '4px' }}>
                  <input type="text" className="ws-input ws-cf-input ws-mono-sm" value={leaf.name} placeholder="attr name" onChange={(e) => setLeaf({ ...leaf, name: e.target.value })} />
                  <select className="ws-input ws-cf-mini" value={leaf.op} onChange={(e) => setLeaf({ ...leaf, op: e.target.value as (typeof ATTR_CONDITION_OPS)[number] })}>
                    {ATTR_CONDITION_OPS.map((op) => (
                      <option key={op} value={op}>
                        {op}
                      </option>
                    ))}
                  </select>
                </div>
                {leaf.op !== 'exists' && (
                  <input type="text" className="ws-input ws-cf-input" value={leaf.value ?? ''} placeholder="attr value" onChange={(e) => setLeaf({ ...leaf, value: e.target.value })} />
                )}
              </div>
            )}

            {leaf.kind === 'count' && (
              <div className="ws-row" style={{ gap: '4px' }}>
                <select className="ws-input ws-cf-mini" value={leaf.op} onChange={(e) => setLeaf({ ...leaf, op: e.target.value as (typeof COUNT_CONDITION_OPS)[number] })}>
                  {COUNT_CONDITION_OPS.map((op) => (
                    <option key={op} value={op}>
                      {op}
                    </option>
                  ))}
                </select>
                <input
                  type="number"
                  min={0}
                  className="ws-input ws-cf-input"
                  value={leaf.value}
                  onChange={(e) => setLeaf({ ...leaf, value: Math.max(0, Number(e.target.value) || 0) })}
                />
              </div>
            )}
          </div>
        );
      })}

      <div className="ws-row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
        <button
          type="button"
          className="ws-btn ws-btn-sm ws-btn-quiet"
          data-ws="if-add-cond"
          onClick={() => commit(combinator, [...items, defaultLeaf('exists', lists, scope)])}
        >
          <Icon name="plus" size={11} />
          Add condition
        </button>
        <label className="ws-check ws-cf-check">
          <input
            type="checkbox"
            checked={step.else !== undefined}
            onChange={(e) => onPatch({ hasElse: e.target.checked })}
            data-ws="if-else-toggle"
          />
          <span>else branch</span>
        </label>
      </div>
    </div>
  );
}

/** `C4`: Expanded `call` step editor. */
export function CallEditor({ draft, step, onPatch }: EditorBaseProps) {
  const actions = useActions();
  const reusable = draft.flows.filter((f) => !f.trigger);
  const flowIndex = draft.flows.findIndex((f) => f.name === step.flow);

  return (
    <div className="ws-cf-editor ws-col" data-ws="call-editor">
      <div className="ws-cf-row">
        <span className="ws-cf-label">flow</span>
        <select
          className="ws-input ws-cf-input"
          value={step.flow ?? ''}
          onChange={(e) => onPatch({ flow: e.target.value })}
          data-ws="call-flow-select"
        >
          <option value="">Select reusable flow…</option>
          {reusable.map((f) => (
            <option key={f.name} value={f.name}>
              {f.name}
            </option>
          ))}
        </select>
        {flowIndex >= 0 && (
          <button
            type="button"
            className="ws-btn ws-btn-sm ws-btn-quiet"
            onClick={() => void actions.send({ kind: 'draft.selectFlow', index: flowIndex })}
            data-ws="call-open-flow"
          >
            Open
          </button>
        )}
      </div>
    </div>
  );
}

/** `C4`: Expanded `paginate` step editor with `driving` list or table selector and optional scroll/next target. */
export function PaginateEditor({ draft, step, onPatch }: EditorBaseProps) {
  const { host } = useSnapshot();
  const lists = draft.lists ?? [];
  const tables = draft.tables;
  const isScroll = step.mode === 'scroll';

  return (
    <div className="ws-cf-editor ws-col" data-ws="paginate-editor">
      <div className="ws-cf-row">
        <span className="ws-cf-label">mode</span>
        <select
          className="ws-input ws-cf-input"
          value={step.mode ?? 'next'}
          onChange={(e) => onPatch({ mode: e.target.value as (typeof PAGINATE_MODES)[number] })}
          data-ws="paginate-mode-select"
        >
          {PAGINATE_MODES.map((m) => (
            <option key={m} value={m}>
              {m}
            </option>
          ))}
        </select>
      </div>

      {step.mode !== 'url' && (
        <div className="ws-col" style={{ gap: '4px' }} data-ws="paginate-target">
          <TargetEditor
            targetRef={{ kind: 'pagination' }}
            target={step.target}
            edit={host?.targetEdit ?? null}
            testId="paginate-target-edit"
            onClear={isScroll ? () => onPatch({ target: null }) : undefined}
          />
          {isScroll && !step.target && <span className="ws-meta">scrolls window by default</span>}
        </div>
      )}

      <div className="ws-cf-row">
        <span className="ws-cf-label">driving</span>
        <select
          className="ws-input ws-cf-input"
          value={step.driving ?? ''}
          onChange={(e) => onPatch({ driving: e.target.value || null })}
          data-ws="paginate-driving-select"
        >
          <option value="">auto (first extracted table)</option>
          {lists.length > 0 && (
            <optgroup label="Named Lists">
              {lists.map((l) => (
                <option key={`l:${l.name}`} value={l.name}>
                  list: {l.name}
                </option>
              ))}
            </optgroup>
          )}
          <optgroup label="Tables">
            {tables.map((t) => (
              <option key={`t:${t.name}`} value={t.name}>
                table: {t.name}
              </option>
            ))}
          </optgroup>
        </select>
      </div>

      <div className="ws-cf-row ws-cf-row-split">
        <label className="ws-cf-field">
          <span className="ws-cf-label">limit</span>
          <input
            type="text"
            className="ws-input ws-mono-sm"
            value={String(step.limit ?? 5)}
            data-ws="paginate-limit-input"
            onChange={(e) => {
              const v = e.target.value.trim();
              if (v === 'all') onPatch({ limit: 'all' });
              else {
                const n = Number(v);
                if (Number.isInteger(n) && n > 0) onPatch({ limit: n });
              }
            }}
          />
        </label>
        <label className="ws-cf-field">
          <span className="ws-cf-label">delay ms</span>
          <input
            type="number"
            min={0}
            className="ws-input ws-mono-sm"
            value={step.delayMs ?? 0}
            onChange={(e) => onPatch({ delayMs: Math.max(0, Number(e.target.value) || 0) })}
          />
        </label>
      </div>
    </div>
  );
}

/** Inline `extract` step editor. */
export function ExtractEditor({ draft, step, onPatch }: EditorBaseProps) {
  return (
    <div className="ws-cf-editor ws-col" data-ws="extract-editor">
      <div className="ws-cf-row">
        <span className="ws-cf-label">table</span>
        <select
          className="ws-input ws-cf-input"
          value={step.table ?? ''}
          onChange={(e) => onPatch({ table: e.target.value })}
          data-ws="extract-table-select"
        >
          {draft.tables.map((t) => (
            <option key={t.name} value={t.name}>
              {t.name}
            </option>
          ))}
        </select>
      </div>
    </div>
  );
}
