import { useEffect, useState, type HTMLAttributes, type ReactNode } from 'react';
import { currentTable, defaultAttr, FIELD_TYPES, flowsBefore, tableEnclosingScope, tableMode, type AvailableRecipe, type DraftField, type DraftItem, type FieldOptions, type FieldPatch, type FrameTarget } from '@webscoop/core/page';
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
  recipe: { glyph: <Icon name="flow-arrow" size={11} />, example: '{ details }' },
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

/** The form's values as a field patch: every option set, an empty attribute cleared. */
export function formPatch(form: FieldOptions): FieldPatch {
  const isLoopScope = form.scope !== 'item' && form.scope !== 'page';
  return {
    name: form.name.trim(),
    type: form.type,
    ...(isLoopScope ? { scope: form.scope } : {}),
    ...(form.self ? { self: true } : {}),
    ...(form.value !== undefined ? { value: form.value } : {}),
    attr: form.attr?.trim() || null,
    optional: form.optional,
    key: form.key,
    hover: form.hover ?? false,
  };
}

/** Why the form's name cannot be saved, or null: empty, or taken by another field. */
export function nameProblem(name: string, taken: readonly string[]): string | null {
  const trimmed = name.trim();
  if (!trimmed) return 'the field needs a name';
  return taken.includes(trimmed) ? `another field is already named ${trimmed}` : null;
}

/** Name, type, source (`Selector | Value / {var}`), scope (`page | item | $loopVar`), read (`Child | Self`), attr, optional, hover, and key (`J7`). */
export function FieldOptionsForm({ value, onChange, nameError }: { value: FieldOptions; onChange: (next: FieldOptions) => void; nameError: string | null }) {
  const { host } = useSnapshot();
  const draft = host?.draft;
  const active = draft ? currentTable(draft) : null;
  const isListTable = active ? tableMode(active) === 'list' : false;
  const loopScope = draft && active ? tableEnclosingScope(draft, active.name) : { elements: [], indices: [], inconsistent: false };
  const isValueSource = value.value !== undefined;
  const isLoopScope = value.scope !== 'item' && value.scope !== 'page';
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
      <div className="ws-cf-row">
        <span className="ws-meta">source</span>
        <div className="ws-seg" role="group" aria-label="Field source">
          <button
            type="button"
            className={`ws-seg-btn ${!isValueSource ? 'ws-seg-active' : ''}`}
            data-ws="field-source-selector"
            onClick={() => set({ value: undefined })}
          >
            Selector
          </button>
          <button
            type="button"
            className={`ws-seg-btn ${isValueSource ? 'ws-seg-active' : ''}`}
            data-ws="field-source-value"
            onClick={() => set({ value: value.value ?? (loopScope.indices[0] ? `{${loopScope.indices[0]}}` : ''), self: false })}
          >
            {'Value / {var}'}
          </button>
        </div>
      </div>
      {isValueSource ? (
        <div className="ws-col" style={{ gap: '4px' }}>
          <input
            className="ws-input ws-input-sm ws-mono-sm"
            value={value.value ?? ''}
            placeholder="{ci} or {var}"
            aria-label="Field value template"
            data-ws="pick-form-value"
            onChange={(e) => set({ value: e.target.value })}
          />
          {(loopScope.indices.length > 0 || (draft?.vars.length ?? 0) > 0) && (
            <div className="ws-row ws-wrap" style={{ gap: '4px' }}>
              <span className="ws-meta">Insert:</span>
              {loopScope.indices.map((idx) => (
                <button
                  key={idx}
                  type="button"
                  className="ws-pill ws-pill-idx"
                  data-ws={`field-insert-index-${idx}`}
                  onClick={() => set({ value: `${value.value ?? ''}{${idx}}` })}
                >
                  {`{${idx}}`}
                </button>
              ))}
              {(draft?.vars ?? []).map((v) => (
                <button
                  key={v.name}
                  type="button"
                  className="ws-pill ws-pill-var"
                  onClick={() => set({ value: `${value.value ?? ''}{${v.name}}` })}
                >
                  {`{${v.name}}`}
                </button>
              ))}
            </div>
          )}
        </div>
      ) : (
        <>
          {(isListTable || loopScope.elements.length > 0) && (
            <div className="ws-cf-row">
              <span className="ws-meta">scope</span>
              <div className="ws-row ws-wrap" style={{ gap: '4px' }} data-ws="field-scope-pills">
                <button
                  type="button"
                  className={`ws-pill ${value.scope === 'page' ? 'ws-pill-active' : 'ws-pill-muted'}`}
                  data-ws="field-scope-page"
                  onClick={() => set({ scope: 'page', self: false })}
                >
                  page
                </button>
                {isListTable && (
                  <button
                    type="button"
                    className={`ws-pill ${value.scope === 'item' ? 'ws-pill-active' : 'ws-pill-muted'}`}
                    data-ws="field-scope-item"
                    onClick={() => set({ scope: 'item', self: false })}
                  >
                    item
                  </button>
                )}
                {loopScope.elements.map((el) => (
                  <button
                    key={el}
                    type="button"
                    className={`ws-pill ${value.scope === el ? 'ws-pill-active' : 'ws-pill-var'}`}
                    data-ws={`field-scope-${el}`}
                    onClick={() => set({ scope: el })}
                  >
                    ${el}
                  </button>
                ))}
              </div>
            </div>
          )}
          {isLoopScope && (
            <div className="ws-cf-row">
              <span className="ws-meta">read</span>
              <div className="ws-seg" role="group" aria-label="Loop field read mode">
                <button
                  type="button"
                  className={`ws-seg-btn ${!value.self ? 'ws-seg-active' : ''}`}
                  data-ws="field-read-child"
                  onClick={() => set({ self: false })}
                >
                  Child selector
                </button>
                <button
                  type="button"
                  className={`ws-seg-btn ${value.self ? 'ws-seg-active' : ''}`}
                  data-ws="field-read-self"
                  onClick={() => set({ self: true })}
                >
                  Self (${value.scope})
                </button>
              </div>
            </div>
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
        </>
      )}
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

export const SHAPE_BADGE: Record<AvailableRecipe['shape'], string> = {
  object: '{ object }',
  list: '[ list ]',
  tables: '{ tables }',
};

type VarBinding = NonNullable<DraftField['vars']>[string];

function SubRecipeFieldRow({
  field,
  index,
  focused,
  repicking,
  editLocked = false,
  onFocus,
  drag,
}: {
  field: DraftField;
  index: number;
  focused: boolean;
  repicking: boolean;
  editLocked?: boolean;
  onFocus: () => void;
  drag: { props: Omit<HTMLAttributes<HTMLDivElement>, 'className'>; state: DragRowState };
}) {
  const actions = useActions();
  const host = useSnapshot().host;
  const draft = host?.draft;
  const available = host?.availableRecipes ?? [];
  const table = draft ? currentTable(draft) : null;
  const siblingFields = (table?.fields ?? []).filter((f) => f.type !== 'recipe' && f.name !== field.name);
  const urlSiblings = [...siblingFields.filter((f) => f.type === 'url'), ...siblingFields.filter((f) => f.type !== 'url')];
  const parentVars = draft?.vars ?? [];

  const [expanded, setExpanded] = useState(!field.recipe);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [search, setSearch] = useState('');

  // Local editor state synced when opening
  const [name, setName] = useState(field.name);
  const [recipeName, setRecipeName] = useState(field.recipe ?? '');
  const [overrideOn, setOverrideOn] = useState(field.overrideUrl !== undefined);
  const [overrideKind, setOverrideKind] = useState<'field' | 'element'>(field.overrideUrl === 'element' ? 'element' : 'field');
  const [overrideField, setOverrideField] = useState(
    field.overrideUrl && typeof field.overrideUrl === 'object' ? field.overrideUrl.field : (urlSiblings[0]?.name ?? ''),
  );
  const [varsMap, setVarsMap] = useState<Record<string, VarBinding>>(field.vars ?? {});
  const [optional, setOptional] = useState(field.optional);
  const [delayMs, setDelayMs] = useState(field.delayMs ? String(field.delayMs) : '');
  const [timeoutMs, setTimeoutMs] = useState(field.timeoutMs ? String(field.timeoutMs) : '');

  useEffect(() => {
    setName(field.name);
    setRecipeName(field.recipe ?? '');
    setOverrideOn(field.overrideUrl !== undefined);
    setOverrideKind(field.overrideUrl === 'element' ? 'element' : 'field');
    setOverrideField(field.overrideUrl && typeof field.overrideUrl === 'object' ? field.overrideUrl.field : (urlSiblings[0]?.name ?? ''));
    setVarsMap(field.vars ?? {});
    setOptional(field.optional);
    setDelayMs(field.delayMs ? String(field.delayMs) : '');
    setTimeoutMs(field.timeoutMs ? String(field.timeoutMs) : '');
  }, [field.name, field.recipe, field.overrideUrl, field.vars, field.optional, field.delayMs, field.timeoutMs]);

  const targetMeta = available.find((r) => r.name === (expanded ? recipeName : field.recipe));
  const missingVars = (targetMeta?.vars ?? []).filter((v) => {
    if ((expanded ? overrideOn : field.overrideUrl !== undefined) && v.urlOnly) return false;
    const bound = (expanded ? varsMap : (field.vars ?? {}))[v.name];
    if (bound !== undefined && bound !== '') return false;
    return v.default === undefined;
  });

  const commit = () => {
    const cleanedVars: Record<string, VarBinding> = {};
    for (const [k, v] of Object.entries(varsMap)) {
      if (typeof v === 'string' && v === '') continue;
      if (typeof v === 'object' && 'field' in v && !v.field) continue;
      if (typeof v === 'object' && 'var' in v && !v.var) continue;
      cleanedVars[k] = v;
    }
    const parsedDelay = delayMs.trim() ? Math.max(0, Number.parseInt(delayMs, 10) || 0) : 0;
    const parsedTimeout = timeoutMs.trim() ? Math.max(1, Number.parseInt(timeoutMs, 10) || 0) : null;
    const nextOverride = overrideOn
      ? overrideKind === 'element'
        ? ('element' as const)
        : overrideField
          ? { field: overrideField }
          : null
      : null;

    void actions.send({
      kind: 'draft.updateField',
      index,
      patch: {
        name: name.trim() || field.name,
        recipe: recipeName || null,
        overrideUrl: nextOverride,
        vars: Object.keys(cleanedVars).length > 0 ? cleanedVars : null,
        optional,
        delayMs: parsedDelay,
        timeoutMs: parsedTimeout,
      },
    });
    setExpanded(false);
    setPickerOpen(false);
  };

  const boundCount = Object.keys(field.vars ?? {}).length;
  const overrideBadge =
    field.overrideUrl === 'element'
      ? 'URL ← picked href'
      : field.overrideUrl && typeof field.overrideUrl === 'object'
        ? `URL ← field: ${field.overrideUrl.field}`
        : null;
  const filteredRecipes = available.filter((r) => r.name.toLowerCase().includes(search.trim().toLowerCase()));
  const selectedSibling = siblingFields.find((f) => f.name === overrideField);
  const coverage = field.scope === 'item' ? field.coverage : null;

  if (!expanded) {
    return (
      <div
        {...drag.props}
        className={`ws-field ws-field-subrecipe${focused ? ' ws-field-focused' : ''}${missingVars.length > 0 ? ' ws-field-subrecipe-err' : ''}${drag.state.dragging ? ' ws-field-dragging' : ''}${lineClass(drag.state)}`}
        data-ws="field"
        data-type="recipe"
        data-name={field.name}
        tabIndex={-1}
        draggable
        onFocus={onFocus}
        onClick={onFocus}
      >
        <div className="ws-row ws-field-line1">
          <span className="ws-handle" aria-hidden="true">
            <Icon name="dots-six-vertical" size={12} />
          </span>
          <span className="ws-mono-sm ws-ellipsis" style={{ width: '66px', flex: 'none' }}>
            {field.name}
          </span>
          <span className="ws-badge ws-badge-recipe" data-ws="field-type-badge">
            <Icon name="flow-arrow" size={10} />
            recipe
          </span>
          <span className="ws-subrecipe-name ws-spacer ws-ellipsis" onClick={() => !editLocked && setExpanded(true)} data-ws="field-subrecipe-target">
            {field.recipe || 'Select recipe…'}
          </span>
          <button
            type="button"
            className="ws-icon-btn"
            aria-label={`Edit sub-recipe ${field.name}`}
            disabled={editLocked}
            onClick={(e) => {
              e.stopPropagation();
              setExpanded(true);
            }}
            data-ws="field-edit"
          >
            <Icon name="pencil-simple" size={11} />
          </button>
          <button
            type="button"
            className="ws-icon-btn ws-field-remove"
            aria-label={`Remove field ${field.name}`}
            onClick={() => void actions.send({ kind: 'draft.removeField', index })}
            data-ws="field-remove"
          >
            <Icon name="x" size={11} />
          </button>
        </div>
        <div className="ws-row ws-wrap ws-field-line2">
          {overrideBadge ? (
            <span className="ws-badge ws-badge-amber" data-ws="field-subrecipe-url-badge">
              <Icon name="link-simple" size={10} />
              {overrideBadge}
            </span>
          ) : (
            <span className="ws-badge" data-ws="field-subrecipe-url-badge">
              URL: child template
            </span>
          )}
          {field.overrideUrl === 'element' && field.selectors[0] && (
            <SelectorChip candidate={field.selectors[0]} level={field.scope === 'item' ? 'field' : 'page'} />
          )}
          {field.overrideUrl === 'element' && coverage && (
            <span className="ws-coverage" data-partial={coverage.matched < coverage.total}>
              {coverage.matched}/{coverage.total}
            </span>
          )}
          {boundCount > 0 && <span className="ws-badge">{boundCount} var{boundCount === 1 ? '' : 's'}</span>}
          {missingVars.length > 0 && (
            <span className="ws-badge ws-fragile" data-ws="field-subrecipe-missing-vars">
              {missingVars.length} var{missingVars.length === 1 ? '' : 's'} missing
            </span>
          )}
          <span className="ws-spacer" />
          {field.optional && <span className="ws-badge ws-badge-recipe">opt</span>}
        </div>
      </div>
    );
  }

  return (
    <div className="ws-col ws-subrecipe-editor" data-ws="field-subrecipe-editor" data-name={field.name}>
      <div className="ws-row">
        <input
          className="ws-input ws-input-sm ws-mono-sm ws-spacer"
          value={name}
          aria-label="Field name"
          onChange={(e) => setName(e.target.value)}
          data-ws="field-subrecipe-name"
        />
        <span className="ws-badge ws-badge-recipe">
          <Icon name="flow-arrow" size={10} />
          recipe
        </span>
      </div>

      {/* Target recipe picker */}
      <div className="ws-col">
        <div className="ws-row">
          <span className="ws-meta" style={{ width: '52px' }}>recipe</span>
          <button
            type="button"
            className="ws-btn ws-btn-sm ws-spacer ws-row ws-row-between"
            onClick={() => setPickerOpen((o) => !o)}
            data-ws="field-subrecipe-picker-btn"
          >
            <span className="ws-mono-sm ws-ellipsis">{recipeName || 'Select recipe…'}</span>
            {targetMeta && <span className="ws-meta ws-mono-sm">{SHAPE_BADGE[targetMeta.shape]}</span>}
          </button>
        </div>
        {pickerOpen && (
          <div className="ws-col ws-subrecipe-dropdown" data-ws="field-subrecipe-dropdown">
            <input
              className="ws-input ws-input-sm"
              placeholder="Search recipes…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              data-ws="field-subrecipe-search"
            />
            {filteredRecipes.length === 0 && <span className="ws-meta">No stored recipes found.</span>}
            {filteredRecipes.map((r) => (
              <button
                key={r.name}
                type="button"
                className={`ws-row ws-row-between ws-subrecipe-option${r.name === recipeName ? ' ws-selected' : ''}`}
                disabled={r.createsCycle}
                title={r.createsCycle ? `${r.cyclePath ?? r.name} creates a cycle and cannot be selected.` : r.url}
                onClick={() => {
                  setRecipeName(r.name);
                  setPickerOpen(false);
                }}
                data-ws="field-subrecipe-option"
                data-recipe={r.name}
                data-cycle={r.createsCycle || undefined}
              >
                <span className="ws-mono-sm">{r.name}</span>
                {r.createsCycle ? (
                  <span className="ws-badge ws-fragile">Creates cycle</span>
                ) : (
                  <span className="ws-meta ws-mono-sm">{SHAPE_BADGE[r.shape]}</span>
                )}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Explicit URL Override card */}
      <div className={`ws-col ${overrideOn ? 'ws-amber-card' : 'ws-neutral-card'}`} data-ws="field-subrecipe-override-card" data-active={overrideOn || undefined}>
        <div className="ws-row ws-row-between">
          <span className="ws-row">
            <Toggle on={overrideOn} onChange={setOverrideOn} label="Override child URL" testId="field-subrecipe-override-toggle" />
            <span className="ws-title-sm">Override child URL</span>
          </span>
          <span className={`ws-mono-sm ${overrideOn ? 'ws-amber-text' : 'ws-meta'}`}>
            {overrideOn ? 'ACTIVE' : 'USING CHILD TEMPLATE'}
          </span>
        </div>

        {targetMeta && (
          <div className="ws-col ws-subrecipe-url-preview">
            {overrideOn && <span className="ws-amber-text">Child URL template overridden</span>}
            <span className={`ws-mono-sm ws-ellipsis${overrideOn ? ' ws-strike' : ''}`}>{targetMeta.url}</span>
          </div>
        )}

        {overrideOn && (
          <>
            <div className="ws-row">
              <span className="ws-meta" style={{ width: '48px' }}>source</span>
              <div className="ws-seg">
                <button
                  type="button"
                  aria-pressed={overrideKind === 'field'}
                  onClick={() => setOverrideKind('field')}
                  data-ws="field-subrecipe-source-field"
                >
                  Sibling field
                </button>
                <button
                  type="button"
                  aria-pressed={overrideKind === 'element'}
                  onClick={() => setOverrideKind('element')}
                  data-ws="field-subrecipe-source-element"
                >
                  Picked element
                </button>
              </div>
            </div>

            {overrideKind === 'field' ? (
              <div className="ws-col">
                <div className="ws-row">
                  <span className="ws-meta" style={{ width: '48px' }}>field</span>
                  <select
                    className="ws-input ws-input-sm ws-mono-sm ws-spacer"
                    value={overrideField}
                    onChange={(e) => setOverrideField(e.target.value)}
                    data-ws="field-subrecipe-override-field"
                  >
                    <option value="">Select field…</option>
                    {urlSiblings.map((f) => (
                      <option key={f.name} value={f.name}>
                        {f.name} ({f.type})
                      </option>
                    ))}
                  </select>
                </div>
                {selectedSibling?.sample && (
                  <span className="ws-meta ws-mono-sm ws-ellipsis">Row 1 → {selectedSibling.sample}</span>
                )}
              </div>
            ) : (
              <div className="ws-col">
                <div className="ws-row ws-row-between">
                  {field.selectors[0] ? (
                    <SelectorChip candidate={field.selectors[0]} level={field.scope === 'item' ? 'field' : 'page'} />
                  ) : (
                    <span className="ws-meta">No element picked yet</span>
                  )}
                  <button
                    type="button"
                    className="ws-btn ws-btn-sm"
                    onClick={() => {
                      void actions.send({ kind: 'draft.repickTarget', target: 'field', index });
                      actions.startPicking();
                    }}
                    data-ws="field-subrecipe-pick-element"
                  >
                    <Icon name="crosshair-simple" size={11} />
                    {repicking ? 'Picking…' : 'Pick element'}
                  </button>
                </div>
                {coverage && (
                  <span className="ws-meta ws-mono-sm">
                    {coverage.matched}/{coverage.total} rows have href{field.sample ? ` · ${field.sample}` : ''}
                  </span>
                )}
              </div>
            )}
          </>
        )}
      </div>

      {/* Variables mapping table */}
      {targetMeta && targetMeta.vars.length > 0 && (
        <div className="ws-col" data-ws="field-subrecipe-vars">
          <span className="ws-meta">Variables</span>
          <div className="ws-col ws-subrecipe-vars-box">
            {targetMeta.vars.map((v) => {
              if (overrideOn && v.urlOnly) {
                return (
                  <div key={v.name} className="ws-row ws-subrecipe-var-skipped">
                    <span className="ws-mono-sm" style={{ width: '64px' }}>{v.name}</span>
                    <span className="ws-meta">skipped · URL overridden</span>
                  </div>
                );
              }
              const binding = varsMap[v.name];
              const sourceKind: 'field' | 'var' | 'static' =
                binding && typeof binding === 'object' ? ('field' in binding ? 'field' : 'var') : 'static';
              const isMissing = missingVars.some((m) => m.name === v.name);
              return (
                <div key={v.name} className="ws-row" data-ws="field-subrecipe-var-row" data-var={v.name}>
                  <span className={`ws-mono-sm${isMissing ? ' ws-error' : ''}`} style={{ width: '64px' }}>
                    {v.name}
                    {isMissing ? ' *' : ''}
                  </span>
                  <select
                    className="ws-input ws-input-sm"
                    style={{ width: '64px' }}
                    value={sourceKind}
                    onChange={(e) => {
                      const k = e.target.value as 'field' | 'var' | 'static';
                      setVarsMap((prev) => ({
                        ...prev,
                        [v.name]: k === 'field' ? { field: siblingFields[0]?.name ?? '' } : k === 'var' ? { var: parentVars[0]?.name ?? '' } : '',
                      }));
                    }}
                  >
                    <option value="field">Field</option>
                    <option value="var">Var</option>
                    <option value="static">Static</option>
                  </select>
                  {sourceKind === 'field' ? (
                    <select
                      className={`ws-input ws-input-sm ws-mono-sm ws-spacer${isMissing ? ' ws-invalid' : ''}`}
                      value={binding && typeof binding === 'object' && 'field' in binding ? binding.field : ''}
                      onChange={(e) => setVarsMap((prev) => ({ ...prev, [v.name]: { field: e.target.value } }))}
                    >
                      <option value="">Select field…</option>
                      {siblingFields.map((f) => (
                        <option key={f.name} value={f.name}>
                          {f.name}
                        </option>
                      ))}
                    </select>
                  ) : sourceKind === 'var' ? (
                    <select
                      className={`ws-input ws-input-sm ws-mono-sm ws-spacer${isMissing ? ' ws-invalid' : ''}`}
                      value={binding && typeof binding === 'object' && 'var' in binding ? binding.var : ''}
                      onChange={(e) => setVarsMap((prev) => ({ ...prev, [v.name]: { var: e.target.value } }))}
                    >
                      <option value="">Select var…</option>
                      {parentVars.map((pv) => (
                        <option key={pv.name} value={pv.name}>
                          {`{${pv.name}}`}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <input
                      className={`ws-input ws-input-sm ws-mono-sm ws-spacer${isMissing ? ' ws-invalid' : ''}`}
                      value={typeof binding === 'string' ? binding : ''}
                      placeholder={v.default !== undefined ? `default: ${v.default}` : 'value'}
                      onChange={(e) => setVarsMap((prev) => ({ ...prev, [v.name]: e.target.value }))}
                    />
                  )}
                </div>
              );
            })}
            {!overrideOn && missingVars.length > 0 && (
              <span className="ws-error">Required by child recipe unless Override URL is enabled.</span>
            )}
          </div>
        </div>
      )}

      {/* Options */}
      <div className="ws-row ws-wrap">
        <span className="ws-row">
          <Toggle on={optional} onChange={setOptional} label="Optional" testId="field-subrecipe-optional" />
          <span className="ws-meta">optional</span>
        </span>
        <span className="ws-meta">delay</span>
        <input
          className="ws-input ws-input-sm ws-mono-sm"
          style={{ width: '54px' }}
          value={delayMs}
          placeholder="0"
          aria-label="Delay in milliseconds"
          onChange={(e) => setDelayMs(e.target.value)}
          data-ws="field-subrecipe-delay"
        />
        <span className="ws-meta">timeout</span>
        <input
          className="ws-input ws-input-sm ws-mono-sm"
          style={{ width: '58px' }}
          value={timeoutMs}
          placeholder="auto"
          aria-label="Timeout in milliseconds"
          onChange={(e) => setTimeoutMs(e.target.value)}
          data-ws="field-subrecipe-timeout"
        />
      </div>

      <div className="ws-row">
        <span className="ws-spacer" />
        <button type="button" className="ws-btn ws-btn-ghost ws-btn-sm" onClick={() => setExpanded(false)} data-ws="field-subrecipe-cancel">
          Cancel
        </button>
        <button type="button" className="ws-btn ws-btn-outline ws-btn-sm" onClick={commit} data-ws="field-subrecipe-done">
          Done
        </button>
      </div>
    </div>
  );
}

function FieldRow({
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
      {fields.map((field, index) =>
        field.type === 'recipe' ? (
          <SubRecipeFieldRow
            key={`${index}-${field.name}`}
            field={field}
            index={index}
            focused={focused === index}
            repicking={repick === index}
            editLocked={editLocked}
            onFocus={() => onFocus(index)}
            drag={drag.row(index)}
          />
        ) : (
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
        ),
      )}
    </div>
  );
}
