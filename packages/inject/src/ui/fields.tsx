import { useEffect, useState, type HTMLAttributes, type ReactNode } from 'react';
import { currentTable, defaultAttr, FIELD_TYPES, flowsBefore, type DraftField, type DraftItem, type FieldOptions, type FieldPatch, type FrameTarget } from '@webscoop/core/page';
import { selectorChain } from '../chain';
import { useActions, useSnapshot } from './context';
import { dropIndex, lineClass, rowHeader, useDragList, type DragRowState } from './drag';
import { Dropdown, type DropdownOption } from './dropdown';
import { FrameBadge } from './frame';
import { Icon } from './icons';
import { Toggle } from './items';
import { HoverBadge } from './results';
import { SelectorChip } from './selector-chip';
import { Tooltip } from './tooltip';

type FieldType = DraftField['type'];

/** Each field type's glyph and a short example of what it reads. */
export const FIELD_TYPE_TAGS: Record<FieldType, { glyph: ReactNode; example: string }> = {
  text: { glyph: <Icon name="text-t" weight="bold" size={11} />, example: '"Blue shirt"' },
  number: { glyph: '#', example: '12.99' },
  url: { glyph: '↗', example: 'https://…' },
  image: { glyph: '▣', example: 'img src' },
  date: { glyph: '◷', example: '2026-09-28' },
  html: { glyph: '<>', example: '<b>…</b>' },
  markdown: { glyph: 'M↓', example: '**Blue** shirt' },
};

const TYPE_OPTIONS: DropdownOption<FieldType>[] = FIELD_TYPES.map((t) => ({ value: t, glyph: FIELD_TYPE_TAGS[t].glyph, name: t, hint: FIELD_TYPE_TAGS[t].example }));

export function TypeSelect({ value, onChange, testId = 'field-type' }: { value: FieldType; onChange: (type: FieldType) => void; testId?: string }) {
  return <Dropdown value={value} options={TYPE_OPTIONS} onChange={onChange} label="Field type" testId={testId} />;
}

export function DedupKeyToggle({ on, onChange, testId = 'field-key' }: { on: boolean; onChange: (on: boolean) => void; testId?: string }) {
  return (
    <Tooltip content="Use this field to recognise the same row across pages">
      <span className="ws-row">
        <span className="ws-meta">key</span>
      <Toggle on={on} onChange={onChange} label="Dedup key" testId={testId} />
      </span>
    </Tooltip>
  );
}

export function ZeroMatchWarning({
  onRepick,
  onOptional,
  optional,
  onReplay,
}: {
  onRepick: () => void;
  onOptional: () => void;
  optional: boolean;
  /** Replay, in order, the flows the sequence runs before the table; given when there are any. */
  onReplay?: () => void;
}) {
  return (
    <div className="ws-warning" role="alert" data-ws="field-zero">
      <span className="ws-spacer">
        Matches nothing on this page.{onReplay && ' It may appear only after the flows that run before this table.'}
      </span>
      <div className="ws-warning-actions">
        {onReplay && (
          <Tooltip content="Run the flows before this table on this page, in order">
            <button type="button" className="ws-btn ws-btn-sm" onClick={onReplay} data-ws="field-replay-flows">
              Replay flows
            </button>
          </Tooltip>
        )}
        <button type="button" className="ws-btn ws-btn-sm" onClick={onRepick} data-ws="field-repick">
          Re-pick
        </button>
        {!optional && (
          <button type="button" className="ws-btn ws-btn-sm" onClick={onOptional} data-ws="field-make-optional">
            Mark optional
          </button>
        )}
      </div>
    </div>
  );
}

/** The form's values as a field patch: every option set, an empty attribute cleared. The scope follows the table, so it is not sent. */
export function formPatch(form: FieldOptions): FieldPatch {
  return { name: form.name.trim(), type: form.type, attr: form.attr?.trim() || null, optional: form.optional, key: form.key, hover: form.hover ?? false };
}

/** Why the form's name cannot be saved, or null: empty, or taken by another field. */
export function nameProblem(name: string, taken: readonly string[]): string | null {
  const trimmed = name.trim();
  if (!trimmed) return 'the field needs a name';
  return taken.includes(trimmed) ? `another field is already named ${trimmed}` : null;
}

/** Name, type, attribute, optional, hover, and dedup key of the field the selection becomes; the scope follows the table's mode. */
export function FieldOptionsForm({ value, onChange, nameError }: { value: FieldOptions; onChange: (next: FieldOptions) => void; nameError: string | null }) {
  const set = (patch: Partial<FieldOptions>) => onChange({ ...value, ...patch });
  return (
    <section className="ws-col" data-ws="pick-form">
      <div className="ws-row">
        <input
          className={`ws-input ws-input-sm ws-mono-sm ws-spacer${nameError ? ' ws-invalid' : ''}`}
          value={value.name}
          aria-label="Field name"
          aria-invalid={nameError ? true : undefined}
          data-ws="pick-form-name"
          onChange={(e) => set({ name: e.target.value })}
        />
        <TypeSelect
          value={value.type}
          testId="pick-form-type"
          onChange={(type) => {
            // The attribute follows the type unless the user typed one of their own.
            const followed = value.attr === undefined || value.attr === '' || value.attr === defaultAttr(value.type);
            const attr = defaultAttr(type);
            set(followed ? { type, attr: attr ?? '' } : { type });
          }}
        />
      </div>
      {nameError && (
        <span className="ws-error" data-ws="pick-form-name-error">
          {nameError}
        </span>
      )}
      <div className="ws-row">
        <span className="ws-meta">attr</span>
        <input
          className="ws-input ws-input-sm ws-mono-sm ws-spacer"
          value={value.attr ?? ''}
          placeholder="text content"
          aria-label="Attribute to read"
          data-ws="pick-form-attr"
          onChange={(e) => set({ attr: e.target.value })}
        />
      </div>
      <div className="ws-grid3">
        <span className="ws-row">
          <span className="ws-meta">optional</span>
          <Toggle on={value.optional} onChange={(optional) => set({ optional })} label="Optional" testId="pick-form-optional" />
        </span>
        <Tooltip content="Move the mouse over the element before reading it">
          <span className="ws-row">
            <span className="ws-meta">hover</span>
            <Toggle on={value.hover ?? false} onChange={(hover) => set({ hover })} label="Hover" testId="pick-form-hover" />
          </span>
        </Tooltip>
        <DedupKeyToggle on={value.key} onChange={(key) => set({ key })} testId="pick-form-key" />
      </div>
    </section>
  );
}

function NameField({ field, index }: { field: DraftField; index: number }) {
  const actions = useActions();
  const [value, setValue] = useState(field.name);
  useEffect(() => setValue(field.name), [field.name]);
  const commit = () => {
    if (value !== field.name) void actions.send({ kind: 'draft.updateField', index, patch: { name: value.trim() } });
  };
  return (
    <input
      className={`ws-input ws-input-sm ws-mono-sm${field.error ? ' ws-invalid' : ''}`}
      value={value}
      aria-label="Field name"
      aria-invalid={field.error ? true : undefined}
      data-ws="field-name"
      onChange={(e) => setValue(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => e.key === 'Enter' && commit()}
    />
  );
}

export function FieldRow({
  field,
  index,
  item = null,
  frame = null,
  focused,
  repicking,
  editing,
  editLocked = false,
  onFocus,
  onEdit,
  drag,
}: {
  field: DraftField;
  index: number;
  /** The table's item block, whose primaries head an item scoped field's chain. */
  item?: DraftItem | null;
  /** The iframe the table reads from, shown as a badge. */
  frame?: FrameTarget | null;
  focused: boolean;
  repicking: boolean;
  /** The field is open in the selection panel. */
  editing: boolean;
  /** Field edits are unavailable, such as while the item container is being edited. */
  editLocked?: boolean;
  onFocus: () => void;
  onEdit: () => void;
  drag: { props: Omit<HTMLAttributes<HTMLDivElement>, 'className'>; state: DragRowState };
}) {
  const actions = useActions();
  const draft = useSnapshot().host?.draft;
  const before = draft ? flowsBefore(draft.sequence.blocks, currentTable(draft).name) : [];
  const update = (patch: FieldPatch) => void actions.send({ kind: 'draft.updateField', index, patch });
  const primary = field.selectors[0]!;
  const chain = field.scope === 'item' && item ? selectorChain([item.within?.[0], item.selectors[0], primary]) : selectorChain([primary]);
  const coverage = field.scope === 'item' ? field.coverage : null;
  const replay = () => void actions.send({ kind: 'draft.replayFlowsBefore', table: draft!.activeTable });
  return (
    <div
      {...drag.props}
      className={`ws-field${focused || editing ? ' ws-field-focused' : ''}${drag.state.dragging ? ' ws-field-dragging' : ''}${lineClass(drag.state)}`}
      data-ws="field"
      data-name={field.name}
      data-editing={editing || undefined}
      tabIndex={-1}
      draggable
      onFocus={onFocus}
      onClick={onFocus}
    >
      <div className="ws-row ws-field-line1">
        <Tooltip content="Drag to reorder" kbd="Alt+Up / Alt+Down">
          <span className="ws-handle" aria-hidden="true">
            <Icon name="dots-six-vertical" size={12} />
          </span>
        </Tooltip>
        <NameField field={field} index={index} />
        <TypeSelect value={field.type} onChange={(type) => update({ type })} />
        <Tooltip content={editLocked ? undefined : 'Edit this field'}>
          <span
            className={`ws-row ws-spacer ws-field-chip-wrap${editLocked ? '' : ' ws-clickable'}`}
            data-ws="field-summary"
            data-chain={chain}
            onClick={editLocked ? undefined : onEdit}
          >
            <SelectorChip candidate={primary} level={field.scope === 'item' ? 'field' : 'page'} />
          </span>
        </Tooltip>
        {coverage ? (
          <Tooltip content={`Items holding a match: ${coverage.matched} of ${coverage.total}`}>
            <span
              className="ws-coverage"
              data-partial={coverage.matched < coverage.total}
              data-ws="field-coverage"
            >
              {coverage.matched}/{coverage.total}
            </span>
          </Tooltip>
        ) : (
          <Tooltip content="Matches of the primary selector on this page">
            <span className={`ws-num${field.count === 0 ? ' ws-num-zero' : ''}`} data-ws="field-count">
              {field.count ?? '…'}
            </span>
          </Tooltip>
        )}
        <Tooltip content={editLocked ? 'Finish editing the items first' : 'Open in the selection panel to change its selectors and options'}>
          <button
            type="button"
            className="ws-icon-btn"
            aria-label={`Edit field ${field.name}`}
            aria-pressed={editing}
            disabled={editLocked}
            onClick={(e) => {
              e.stopPropagation();
              onEdit();
            }}
            data-ws="field-edit"
          >
            <Icon name="pencil-simple" size={11} />
          </button>
        </Tooltip>
        <button type="button" className="ws-icon-btn ws-field-remove" aria-label={`Remove field ${field.name}`} onClick={() => void actions.send({ kind: 'draft.removeField', index })} data-ws="field-remove">
          <Icon name="x" size={11} />
        </button>
      </div>
      {field.error && (
        <span className="ws-error" data-ws="field-error">
          {field.error}
        </span>
      )}
      {item && field.scope === 'page' && (
        <div className="ws-warning" role="alert" data-ws="field-misplaced">
          <Icon name="warning" weight="bold" size={12} />
          <span className="ws-spacer">Read once from the page, repeated on every row.</span>
          <button type="button" className="ws-btn ws-btn-sm" onClick={() => void actions.send({ kind: 'draft.moveFieldToPage', index })} data-ws="field-move-to-page">
            Move to page table
          </button>
        </div>
      )}
      <div className="ws-row ws-field-line2">
        {frame && <FrameBadge frame={frame} />}
        <Tooltip content={field.sample ?? ''}>
          <span className="ws-meta ws-ellipsis ws-spacer" data-ws="field-sample">
            {field.sample ?? ''}
          </span>
        </Tooltip>
        {field.hover && <HoverBadge />}
        <span className="ws-row ws-field-toggles">
          <span className="ws-row">
            <span className="ws-meta">opt</span>
            <Toggle on={field.optional} onChange={(optional) => update({ optional })} label="Optional" testId="field-optional" />
          </span>
          <Tooltip content="In rows where the primary selector matches nothing, try the other candidates in order">
            <span className="ws-row">
              <span className="ws-meta">fb</span>
              <Toggle on={field.fallback ?? false} onChange={(fallback) => update({ fallback })} label="Fallback" testId="field-fallback" />
            </span>
          </Tooltip>
          <Tooltip content="Move the mouse over the element before reading it">
            <span className="ws-row">
              <span className="ws-meta">hov</span>
              <Toggle on={field.hover ?? false} onChange={(hover) => update({ hover })} label="Hover" testId="field-hover" />
            </span>
          </Tooltip>
          <DedupKeyToggle on={field.key} onChange={(key) => update({ key })} />
        </span>
      </div>
      {repicking && <span className="ws-meta">Pick the element for this field on the page.</span>}
      {field.count === 0 && !repicking && (
        <ZeroMatchWarning
          optional={field.optional}
          onRepick={() => {
            void actions.send({ kind: 'draft.repickTarget', target: 'field', index });
            actions.startPicking();
          }}
          onOptional={() => update({ optional: true })}
          {...(before.length > 0 ? { onReplay: replay } : {})}
        />
      )}
    </div>
  );
}

/** Fields in recipe order; drag or Alt+Up and Alt+Down reorder. */
export function FieldList({
  fields,
  item = null,
  frame = null,
  focused,
  repick,
  editing = null,
  editLocked = false,
  onFocus,
  onEdit = () => {},
}: {
  fields: DraftField[];
  /** The table's item block, for the item scoped fields' chains. */
  item?: DraftItem | null;
  /** The iframe the table reads from. */
  frame?: FrameTarget | null;
  focused: number | null;
  repick: number | null;
  /** Index of the field open in the selection panel. */
  editing?: number | null;
  /** Disable every field's Edit action. */
  editLocked?: boolean;
  onFocus: (index: number | null) => void;
  onEdit?: (index: number) => void;
}) {
  const actions = useActions();
  const table = useSnapshot().host?.draft.activeTable ?? 0;
  const drag = useDragList({
    list: `fields:${table}`,
    axis: 'y',
    getImage: rowHeader,
    onMove: (from, slot) => {
      const to = dropIndex(from.index, slot.index);
      void actions.send({ kind: 'draft.moveField', from: from.index, to });
      onFocus(to);
    },
  });
  if (fields.length === 0) return <span className="ws-meta">No fields yet. Pick an element and add it as a field.</span>;
  return (
    <div className="ws-col" {...drag.containerProps}>
      {fields.map((field, index) => (
        <FieldRow
          key={`${index}-${field.name}`}
          field={field}
          index={index}
          item={item}
          frame={frame}
          focused={focused === index}
          repicking={repick === index}
          editing={editing === index}
          editLocked={editLocked}
          onFocus={() => onFocus(index)}
          onEdit={() => onEdit(index)}
          drag={drag.row(index)}
        />
      ))}
    </div>
  );
}
