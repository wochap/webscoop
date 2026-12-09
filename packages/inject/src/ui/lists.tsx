import { useState } from 'react';
import { frameLabel, listUsageCount, type Draft, type DraftList } from '@webscoop/core/page';
import { useActions } from './context';
import { Icon } from './icons';
import { Section } from './section';

function ListCard({ draft, list, index }: { draft: Draft; list: DraftList; index: number }) {
  const actions = useActions();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState(list.name);
  const [parentSel, setParentSel] = useState(list.within?.[0]?.value ?? '');
  const [itemSel, setItemSel] = useState(list.selectors[0]?.value ?? '');
  const [excludeText, setExcludeText] = useState(list.exclude.map((c) => c.value).join(', '));

  const isRelative = !list.within || list.within.length === 0;
  const usage = listUsageCount(draft, list.name);

  const commitName = () => {
    const trimmed = name.trim();
    if (trimmed && trimmed !== list.name) {
      void actions.send({ kind: 'list.update', index, patch: { name: trimmed } });
    }
  };

  const commitSelectors = () => {
    const trimmed = itemSel.trim();
    if (!trimmed) return;
    void actions.send({
      kind: 'list.update',
      index,
      patch: { selectors: [{ strategy: 'css', value: trimmed, stability: 'medium' }] },
    });
  };

  const commitParent = () => {
    const trimmed = parentSel.trim();
    void actions.send({
      kind: 'list.update',
      index,
      patch: { within: trimmed ? [{ strategy: 'css', value: trimmed, stability: 'medium' }] : null },
    });
  };

  const commitExclude = () => {
    const parts = excludeText
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    void actions.send({
      kind: 'list.update',
      index,
      patch: { exclude: parts.map((value) => ({ strategy: 'css', value, stability: 'medium' })) },
    });
  };

  return (
    <div className={`ws-list-card ${list.error ? 'ws-step-has-error' : ''}`} data-ws={`list-card-${list.name}`}>
      <div className="ws-list-card-head">
        <button type="button" className="ws-list-card-toggle" onClick={() => setOpen((v) => !v)} data-ws={`list-toggle-${list.name}`}>
          <Icon name={open ? 'caret-down' : 'caret-right'} size={10} />
          <span className="ws-mono-sm">{list.name}</span>
          {isRelative && (
            <span className="ws-pill ws-pill-muted" data-ws={`list-relative-${list.name}`}>
              relative
            </span>
          )}
        </button>
        <div className="ws-row" style={{ gap: '4px', alignItems: 'center' }}>
          <span className="ws-badge" data-ws={`list-count-${list.name}`}>
            {list.count !== null ? list.count : '—'}
          </span>
          <span className="ws-meta" data-ws={`list-usage-${list.name}`}>
            used in {usage}
          </span>
          <button
            type="button"
            className="ws-icon-btn"
            aria-label={`Remove list ${list.name}`}
            data-ws={`list-remove-${list.name}`}
            onClick={() => void actions.send({ kind: 'list.remove', index })}
          >
            <Icon name="trash" size={11} />
          </button>
        </div>
      </div>

      {list.error && (
        <div className="ws-step-error">
          <Icon name="warning" size={11} />
          <span>{list.error}</span>
        </div>
      )}

      {open && (
        <div className="ws-cf-editor ws-col" data-ws={`list-editor-${list.name}`}>
          <div className="ws-cf-row">
            <span className="ws-cf-label">name</span>
            <input
              type="text"
              className="ws-input ws-cf-input ws-mono-sm"
              value={name}
              data-ws={`list-name-input-${list.name}`}
              onChange={(e) => setName(e.target.value)}
              onBlur={commitName}
            />
          </div>

          <div className="ws-cf-row">
            <span className="ws-cf-label">parent</span>
            <input
              type="text"
              className="ws-input ws-cf-input ws-mono-sm"
              value={parentSel}
              placeholder="(optional — empty = relative)"
              data-ws={`list-parent-input-${list.name}`}
              onChange={(e) => setParentSel(e.target.value)}
              onBlur={commitParent}
            />
          </div>

          <div className="ws-cf-row">
            <span className="ws-cf-label">item</span>
            <input
              type="text"
              className="ws-input ws-cf-input ws-mono-sm"
              value={itemSel}
              placeholder=".card, .option"
              data-ws={`list-item-input-${list.name}`}
              onChange={(e) => setItemSel(e.target.value)}
              onBlur={commitSelectors}
            />
            <button
              type="button"
              className="ws-btn ws-btn-sm ws-btn-quiet"
              data-ws={`list-open-picker-${list.name}`}
              onClick={() => void actions.send({ kind: 'list.editPicker', index })}
            >
              Picker
            </button>
          </div>

          <div className="ws-cf-row">
            <span className="ws-cf-label">exclude</span>
            <input
              type="text"
              className="ws-input ws-cf-input ws-mono-sm"
              value={excludeText}
              placeholder=".ad, .archived"
              data-ws={`list-exclude-input-${list.name}`}
              onChange={(e) => setExcludeText(e.target.value)}
              onBlur={commitExclude}
            />
          </div>

          {list.frame && (
            <div className="ws-cf-row">
              <span className="ws-cf-label">frame</span>
              <span className="ws-mono-sm">{frameLabel(list.frame)}</span>
              <button
                type="button"
                className="ws-icon-btn"
                aria-label="Clear frame"
                onClick={() => void actions.send({ kind: 'list.update', index, patch: { frame: null } })}
              >
                <Icon name="x" size={11} />
              </button>
            </div>
          )}

          <span className="ws-meta">Scope inside a loop via each / if within $var.</span>
        </div>
      )}
    </div>
  );
}

/** Top-level collapsible `Lists` section (`K0a` / `K0b`). */
export function ListsSection({
  draft,
  collapsed,
  onCollapse,
}: {
  draft: Draft;
  collapsed: boolean;
  onCollapse: (collapsed: boolean) => void;
}) {
  const actions = useActions();
  const lists = draft.lists ?? [];

  const summary =
    lists.length === 0 ? (
      <span className="ws-meta">Reusable element lists</span>
    ) : (
      <span className="ws-meta">
        {lists.map((l) => `${l.name}${l.count !== null ? ` (${l.count})` : ''}`).join(', ')}
      </span>
    );

  return (
    <Section
      id="lists"
      title="Lists"
      count={lists.length}
      collapsible
      collapsed={collapsed}
      onCollapse={onCollapse}
      summary={summary}
      actions={
        <button
          type="button"
          className="ws-btn ws-btn-sm ws-btn-outline"
          data-ws="lists-add-btn"
          onClick={() => void actions.send({ kind: 'list.add' })}
        >
          <Icon name="plus" size={11} />
          Add list
        </button>
      }
    >
      <div className="ws-col" style={{ gap: '6px' }} data-ws="lists-section-body">
        {lists.length === 0 ? (
          <span className="ws-meta">No named lists yet — add one or promote an inline list.</span>
        ) : (
          lists.map((list, i) => <ListCard key={`${list.name}-${i}`} draft={draft} list={list} index={i} />)
        )}
      </div>
    </Section>
  );
}
