import { useState, type HTMLAttributes, type ReactNode } from 'react';
import { STOP_RULES, type BlockPath, type Draft, type DraftBlock, type DraftInnerBlock, type DraftPagination, type PaginationPatch, type SequenceError } from '@webscoop/core/page';
import { useActions, useSnapshot } from './context';
import { dropIndex, lineClass, rowHeader, useDragList, type DragRowState } from './drag';
import { Dropdown, type DropdownOption } from './dropdown';
import { Segmented } from './flows';
import { CaptureWaitLine } from './captures';
import { Icon } from './icons';
import { Toggle } from './items';
import { Section } from './section';
import { TargetEditor } from './target-editor';
import { TimeoutLine, formatTimeout } from './timeout-line';
import { Tooltip } from './tooltip';

const STOP_LABELS: Record<(typeof STOP_RULES)[number], string> = {
  'no-new-items': 'no new items',
  'first-item-repeats': 'first item repeats',
  'target-missing': 'target disabled or missing',
};

const samePath = (a: readonly number[] | null | undefined, b: readonly number[]) => !!a && a.length === b.length && a.every((v, i) => b[i] === v);

/** A block as short text: `flow name`, `extract table`, or `paginate kind`. */
export function blockText(block: DraftBlock | DraftInnerBlock, pagination: DraftPagination | null): string {
  if ('flow' in block) return `flow: ${block.flow}`;
  if ('extract' in block) return `extract: ${block.extract}`;
  return `paginate: ${pagination?.kind ?? '…'}`;
}

/** The collapsed Sequence summary: the blocks in short form, then the wait for captures when the draft has any. */
export function sequenceSummary(draft: Pick<Draft, 'sequence' | 'pagination'> & { captures?: readonly unknown[] }): string {
  const blocks = draft.sequence.blocks;
  const waits = (draft.captures?.length ?? 0) > 0;
  if (blocks.length === 0) return waits ? 'open URL · wait for captures' : 'empty';
  const text = blocks.map((b) => ('paginate' in b ? `paginate ${draft.pagination?.kind ?? ''} [${b.paginate.do.map((d) => blockText(d, null)).join(', ')}]` : blockText(b, null))).join(' → ');
  return waits ? `${text} → wait for captures` : text;
}

/** "Fix N sequence errors to save", or null without errors. */
export function sequenceBlocker(draft: Pick<Draft, 'sequenceErrors'>): string | null {
  const n = draft.sequenceErrors.length;
  return n === 0 ? null : `Fix ${n} sequence error${n === 1 ? '' : 's'} to save`;
}

/** The paginate block's settings: kind, target, limit, stop rules, and the driving table. */
function PaginateSettings({ draft, pagination }: { draft: Draft; pagination: DraftPagination }) {
  const actions = useActions();
  const snap = useSnapshot();
  const update = (patch: PaginationPatch) => void actions.send({ kind: 'paginate.update', patch });
  const [pages, setPages] = useState(typeof pagination.limit === 'number' && pagination.limit > 1 ? pagination.limit : 3);
  const limit = pagination.limit === 'all' ? 'all' : pagination.limit === 1 ? 'one' : 'n';
  const itemTables = draft.tables.filter((t) => t.item !== null).map((t) => t.name);
  return (
    <div className="ws-col ws-paginate-settings" data-ws="paginate-settings">
      <div className="ws-edit-line">
        <span className="ws-edit-label">kind</span>
        <Segmented
          label="Pagination kind"
          testId="paginate-kind"
          value={pagination.kind}
          onChange={(kind) => update({ kind })}
          options={[
            { value: 'url', label: 'url' },
            { value: 'next', label: 'next' },
            { value: 'more', label: 'more' },
            { value: 'scroll', label: 'scroll' },
          ]}
        />
      </div>
      <div className="ws-edit-line">
        <span className="ws-edit-label">target</span>
        <span className="ws-col ws-spacer" data-ws="paginate-target">
          <TargetEditor
            targetRef={{ kind: 'pagination' }}
            target={pagination.target}
            edit={snap.host?.targetEdit ?? null}
            onClear={pagination.kind === 'scroll' ? () => update({ target: null }) : undefined}
            testId="paginate-target-edit"
          />
          {!pagination.target && (
            <span className="ws-meta">
              {pagination.kind === 'scroll' ? 'scrolls window by default' : 'pick a next link or load more button'}
            </span>
          )}
        </span>
      </div>
      {pagination.kind === 'url' && pagination.param && (
        <div className="ws-edit-line">
          <span className="ws-edit-label">param</span>
          <span className="ws-meta" data-ws="paginate-param">
            <span className="ws-mono-sm">{pagination.param.name}</span> from {pagination.param.start}, step {pagination.param.step}
          </span>
        </div>
      )}
      <div className="ws-edit-line">
        <span className="ws-edit-label">limit</span>
        <Segmented
          label="Page limit"
          testId="paginate-limit"
          value={limit}
          onChange={(value) => update({ limit: value === 'one' ? 1 : value === 'all' ? 'all' : pages })}
          options={[
            { value: 'one', label: '1 page' },
            { value: 'n', label: 'first N' },
            { value: 'all', label: 'all' },
          ]}
        />
        {limit === 'n' && (
          <input
            className="ws-input ws-input-sm ws-mono-sm ws-input-num"
            inputMode="numeric"
            aria-label="Pages"
            value={pages}
            onChange={(e) => {
              const n = Math.round(Number(e.target.value));
              if (Number.isFinite(n) && n >= 2) {
                setPages(n);
                update({ limit: n });
              }
            }}
            data-ws="paginate-pages"
          />
        )}
      </div>
      <div className="ws-edit-line">
        <span className="ws-edit-label">stop</span>
        <div className="ws-col ws-spacer">
          {STOP_RULES.map((rule) => {
            const on = pagination.stopRules.includes(rule);
            return (
              <span key={rule} className="ws-row">
                <Toggle on={on} label={STOP_LABELS[rule]} testId={`paginate-stop-${rule}`} onChange={(next) => update({ stopRules: next ? [...pagination.stopRules, rule] : pagination.stopRules.filter((r) => r !== rule) })} />
                <span className="ws-meta">{STOP_LABELS[rule]}</span>
              </span>
            );
          })}
        </div>
      </div>
      <TimeoutLine
        value={pagination.timeoutMs}
        defaultLabel="run timeout"
        defaultDuration="30s"
        defaultOverride="5"
        onChange={(timeoutMs) => update({ timeoutMs })}
        testIdPrefix="paginate-timeout"
      />
      <div className="ws-edit-line">
        <span className="ws-edit-label">drives</span>
        <Dropdown
          value={pagination.table ?? ''}
          options={[
            { value: '', glyph: <Icon name="rows" size={12} />, name: 'first item table' },
            ...itemTables.map((name): DropdownOption<string> => ({ value: name, glyph: <Icon name="rows" size={12} />, name })),
          ]}
          onChange={(v) => update({ table: v === '' ? null : v })}
          label="Driving table"
          testId="paginate-table"
          width={190}
        />
      </div>
      <div className="ws-row">
        <span className="ws-spacer" />
        <button type="button" className="ws-btn ws-btn-ghost ws-btn-sm" onClick={() => void actions.send({ kind: 'draft.clearPagination' })} data-ws="paginate-remove">
          Remove pagination
        </button>
      </div>
    </div>
  );
}

/** What a block shows after its kind: a flow's step count, a table's mode. */
function blockDetail(draft: Draft, block: DraftBlock | DraftInnerBlock): string | null {
  if ('flow' in block) {
    const flow = draft.flows.find((f) => f.name === block.flow);
    if (!flow) return null;
    return `${flow.steps.length} step${flow.steps.length === 1 ? '' : 's'}`;
  }
  if ('extract' in block) {
    const table = draft.tables.find((t) => t.name === block.extract);
    if (!table) return null;
    if (table.item) return table.item.count !== null ? `${table.item.count} rows / page` : 'list';
    return '1 row';
  }
  const pagination = draft.pagination;
  if (!pagination) return null;
  const { limit } = pagination;
  return `${pagination.kind} · ${limit === 'all' ? 'all pages' : `${limit} page${limit === 1 ? '' : 's'}`}`;
}

function BlockRow({
  draft,
  block,
  path,
  number,
  errors,
  focused,
  children,
  drag,
}: {
  draft: Draft;
  block: DraftBlock | DraftInnerBlock;
  path: BlockPath;
  number: string;
  errors: SequenceError[];
  focused: boolean;
  children?: ReactNode;
  drag: { props: HTMLAttributes<HTMLDivElement>; state: DragRowState };
}) {
  const snap = useSnapshot();
  const actions = useActions();
  const kind = 'flow' in block ? 'flow' : 'extract' in block ? 'extract' : 'paginate';
  const name = 'flow' in block ? block.flow : 'extract' in block ? block.extract : '';
  const own = errors.filter((e) => samePath(e.path, path));
  const detail = blockDetail(draft, block);
  const open = snap.ui.paginateOpen;
  const tableMode = 'extract' in block ? draft.tables.find((t) => t.name === block.extract) : null;
  return (
    <div
      {...drag.props}
      className={`ws-block${own.length > 0 ? ' ws-block-error' : ''}${kind === 'paginate' ? ' ws-block-paginate' : ''}${focused ? ' ws-field-focused' : ''}${drag.state.dragging ? ' ws-block-dragging' : ''}${lineClass(drag.state)}`}
      data-ws="block"
      data-kind={kind}
      data-path={path.join('.')}
      tabIndex={-1}
      draggable
      onFocus={(e) => {
        if (e.target === e.currentTarget) actions.setUi({ focusedBlock: path, focusedStep: null, focusedField: null, focusedTab: null });
      }}
      onClick={(e) => {
        e.stopPropagation();
        actions.setUi({ focusedBlock: path, focusedStep: null, focusedField: null, focusedTab: null });
      }}
    >
      <div className="ws-row">
        <Tooltip content="Drag to reorder" kbd="Alt+Up / Alt+Down">
          <span className="ws-handle" aria-hidden="true">
            <Icon name="dots-six-vertical" size={12} />
          </span>
        </Tooltip>
        <span className="ws-num" aria-hidden="true">
          {number}
        </span>
        <span className={`ws-block-icon ws-block-icon-${kind}`}>
          <Icon name={kind === 'flow' ? 'flow-arrow' : kind === 'extract' ? (tableMode?.item ? 'rows' : 'rectangle') : 'arrow-line-right'} size={12} />
        </span>
        <span className="ws-meta">{kind}</span>
        {name && (
          <span className="ws-mono ws-ellipsis" data-ws="block-name">
            {name}
          </span>
        )}
        {detail && (
          <span className="ws-meta ws-ellipsis" data-ws="block-detail">
            {detail}
          </span>
        )}
        {own.length > 0 && (
          <Tooltip content={own.map((e) => e.message).join('\n')} tone="danger">
            <span className="ws-error ws-ellipsis" data-ws="block-error">
              {own[0]!.message}
            </span>
          </Tooltip>
        )}
        <span className="ws-spacer" />
        {kind === 'paginate' && draft.pagination?.timeoutMs !== undefined && (
          <Tooltip content={`Per-page timeout: ${formatTimeout(draft.pagination.timeoutMs)}`}>
            <span className="ws-timeout-badge" data-ws="paginate-timeout-badge">
              <Icon name="timer" size={10} />
              {formatTimeout(draft.pagination.timeoutMs)}
            </span>
          </Tooltip>
        )}
        {kind === 'paginate' && (
          <button type="button" className="ws-btn ws-btn-ghost ws-btn-sm" aria-label={open ? 'Hide pagination settings' : 'Show pagination settings'} aria-expanded={open} onClick={() => actions.setUi({ paginateOpen: !open })} data-ws="paginate-toggle">
            <Icon name={open ? 'caret-down' : 'pencil-simple'} size={11} />
          </button>
        )}
      </div>
      {children}
    </div>
  );
}

/** The Sequence section: numbered blocks, the paginate block with its settings and nested blocks, errors, and reset. */
export function SequenceSection({ draft, collapsed, onCollapse }: { draft: Draft; collapsed: boolean; onCollapse: (collapsed: boolean) => void }) {
  const snap = useSnapshot();
  const actions = useActions();
  const { blocks, custom } = draft.sequence;
  const errors = draft.sequenceErrors;
  const p = blocks.findIndex((b) => 'paginate' in b);
  const blockPath = (container: string, index: number): BlockPath => (container === 'do' ? [p, index] : [index]);
  const drag = useDragList({
    list: 'sequence',
    axis: 'y',
    getImage: rowHeader,
    // The paginate block cannot move into itself.
    accepts: (from, slot) => !(slot.container === 'do' && from.container === 'top' && from.index === p),
    onMove: (from, slot) => {
      const to = from.container === slot.container ? dropIndex(from.index, slot.index) : slot.index;
      void actions.send({ kind: 'sequence.move', from: blockPath(from.container, from.index), to: blockPath(slot.container, to) });
    },
  });
  const focused = snap.ui.focusedBlock;
  const headActions = (
    <>
      {errors.length > 0 && (
        <span className="ws-error ws-row" data-ws="sequence-error-count">
          <Icon name="warning-circle" size={12} />
          {errors.length} error{errors.length === 1 ? '' : 's'}
        </span>
      )}
      {custom ? (
        <button type="button" className="ws-btn ws-btn-ghost ws-btn-sm" onClick={() => void actions.send({ kind: 'sequence.reset' })} data-ws="sequence-reset">
          Reset to default
        </button>
      ) : (
        <Tooltip content="Follows the flows and tables until you edit it">
          <span className="ws-tag" data-ws="sequence-default">
            default
          </span>
        </Tooltip>
      )}
    </>
  );
  return (
    <Section
      id="sequence"
      title="Sequence"
      count={blocks.length > 0 ? blocks.length : null}
      actions={headActions}
      collapsible
      collapsed={collapsed}
      onCollapse={onCollapse}
      summary={
        <span data-ws="sequence-summary" data-error={errors.length > 0 || undefined}>
          {errors.length > 0 && <Icon name="warning" size={10} />} {sequenceSummary(draft)}
        </span>
      }
    >
      <div className="ws-col" data-ws="sequence" {...drag.containerProps}>
        {blocks.length === 0 &&
          (draft.captures.length > 0 ? (
            <span className="ws-meta" data-ws="sequence-open-url">
              open URL
            </span>
          ) : (
            <span className="ws-meta">Nothing runs yet. Add a table or record a flow.</span>
          ))}
        {blocks.map((block, i) => {
          const path: BlockPath = [i];
          if (!('paginate' in block)) {
            return <BlockRow key={i} draft={draft} block={block} path={path} number={String(i + 1)} errors={errors} focused={samePath(focused, path)} drag={drag.row(i, 'top')} />;
          }
          const empty = drag.slot(0, 'do');
          return (
            <BlockRow key={i} draft={draft} block={block} path={path} number={String(i + 1)} errors={errors} focused={samePath(focused, path)} drag={drag.row(i, 'top')}>
              {snap.ui.paginateOpen && draft.pagination && <PaginateSettings draft={draft} pagination={draft.pagination} />}
              <div
                className="ws-col ws-paginate-do"
                data-ws="paginate-do"
              >
                {block.paginate.do.map((inner, j) => {
                  const innerPath: BlockPath = [i, j];
                  return <BlockRow key={j} draft={draft} block={inner} path={innerPath} number={`${i + 1}.${j + 1}`} errors={errors} focused={samePath(focused, innerPath)} drag={drag.row(j, 'do')} />;
                })}
                {block.paginate.do.length === 0 && <div {...empty.props} className={`ws-paginate-empty${empty.line ? ' ws-drop-before' : ''}`} data-ws="paginate-empty" />}
                <span className="ws-meta">repeats on every page</span>
              </div>
            </BlockRow>
          );
        })}
        {draft.captures.length > 0 && <CaptureWaitLine />}
        {errors.length > 0 && (
          <div className="ws-col ws-error-list" data-ws="sequence-errors">
            {errors.map((e, i) => (
              <span key={i} className="ws-error ws-row">
                <Icon name="x-circle" size={12} />
                <span>
                  {e.path ? `${e.path.map((n) => n + 1).join('.')}: ` : ''}
                  {e.message}
                </span>
              </span>
            ))}
          </div>
        )}
      </div>
    </Section>
  );
}
