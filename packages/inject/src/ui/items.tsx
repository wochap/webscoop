import { useState, type ReactNode } from 'react';
import type { DraftItem, LevelKind, LevelView, Path, ProposalView, ProtocolCandidate } from '@webscoop/core/page';
import { SelectorRow } from './candidates';
import { useActions, usePending } from './context';
import { Icon, Spinner } from './icons';
import { MAX_HIGHLIGHT_BOXES } from '../levels';
import { SelectorChip } from './selector-chip';
import { SelectorInput } from './selector-input';
import { SelectorStack, StackBadge, stackLevels } from './selector-stack';
import { Kbd } from './shell';
import { Tooltip } from './tooltip';

const selectorText = (c: ProtocolCandidate | undefined) => (c ? `${c.strategy}=${c.value}` : '');

/**
 * One proposal field (list parent or item container): the primary selector,
 * editable by typing or by picking on the page, and its ranked candidates.
 */
export function LevelField({
  level,
  label,
  view,
  error,
  onClear,
  bare = false,
  counting = false,
}: {
  level: LevelKind;
  label: string;
  view: LevelView | null;
  error: string | null;
  onClear?: () => void;
  /** Leave out the label row, when the caller shows its own. */
  bare?: boolean;
  /** True while the host is resolving this level in the background. */
  counting?: boolean;
}) {
  const actions = useActions();
  const [open, setOpen] = useState(false);
  const primary = view?.selectors[view.primary];
  const value = selectorText(primary);
  return (
    <div className="ws-col" data-ws={`list-level-${level}`}>
      {!bare && (
        <div className="ws-row ws-row-between">
          <span className="ws-caps">{label}</span>
          {view && <span className="ws-meta ws-mono-sm ws-ellipsis">{view.label}</span>}
        </div>
      )}
      <SelectorInput
        label={level === 'within' ? 'List parent selector' : 'Item selector'}
        testId={`list-input-${level}`}
        errorTestId={`list-error-${level}`}
        value={value}
        count={view?.count ?? null}
        error={error}
        placeholder={level === 'within' ? 'none: containers anywhere on the page' : 'listitem, or paste strategy=value'}
        onSubmit={(selector) => {
          if (selector !== value) void actions.send({ kind: 'draft.setLevel', level, by: 'selector', selector });
        }}
        onPick={() => void actions.send({ kind: 'draft.pickLevel', level })}
        pickTestId={`list-pick-${level}`}
        pendingGroup="list-setup"
        pendingId={`list-${level}`}
        counting={counting}
        {...(view && view.selectors.length > 1 ? { candidates: view.selectors.length, candidatesOpen: open, onCandidates: () => setOpen(!open), candidatesTestId: `list-more-${level}` } : {})}
        extra={
          onClear && view ? (
            <button type="button" className="ws-btn ws-btn-ghost ws-btn-sm" aria-label={`Clear ${label.toLowerCase()}`} onClick={onClear} data-ws={`list-clear-${level}`}>
              <Icon name="x" size={11} />
            </button>
          ) : undefined
        }
      />
      {open && view && (
        <div className="ws-list" role="listbox" aria-label={`${label} candidates`} data-ws={`list-candidates-${level}`}>
          {view.selectors.map((c, i) => (
            <SelectorRow
              key={`${c.strategy}=${c.value}`}
              candidate={c}
              primary={i === view.primary}
              level={level === 'within' ? 'list' : 'item'}
              onChoose={() => void actions.send({ kind: 'draft.setPrimary', level, index: i })}
            />
          ))}
        </div>
      )}
    </div>
  );
}

export function Toggle({ on, onChange, label, testId }: { on: boolean; onChange: (on: boolean) => void; label: string; testId?: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      className={`ws-toggle${on ? ' ws-toggle-on' : ''}`}
      onClick={() => onChange(!on)}
      data-ws={testId}
    />
  );
}

/** Exclusion rows with their counts; with `onRemove`, each row has a remove button. */
export function ExclusionList({ exclude, onRemove }: { exclude: ProtocolCandidate[]; onRemove?: (index: number) => void }) {
  return (
    <>
      {exclude.map((c, i) => (
        <div key={`${c.value}-${i}`} className="ws-row" data-ws="list-exclusion">
          <span className="ws-spacer ws-row">
            <SelectorChip candidate={c} level="item" />
          </span>
          <span className="ws-num">{c.count ?? '…'}</span>
          {onRemove && (
            <button type="button" className="ws-btn ws-btn-ghost ws-btn-sm" aria-label={`Remove exclusion ${c.value}`} onClick={() => onRemove(i)}>
              <Icon name="x" size={11} />
            </button>
          )}
        </div>
      ))}
    </>
  );
}

export function ExclusionInput({ exclude, title = 'Exclude' }: { exclude: ProtocolCandidate[]; title?: string }) {
  const actions = useActions();
  return (
    <div className="ws-col">
      <span className="ws-caps">{title}</span>
      <ExclusionList exclude={exclude} onRemove={(index) => void actions.send({ kind: 'draft.removeExclusion', index })} />
      <SelectorInput
        label="Exclusion selector"
        testId="list-exclude-input"
        placeholder="sponsored, or paste strategy=value"
        clearOnSubmit
        submitLabel="Exclude"
        pendingGroup="list-setup"
        onSubmit={(selector) => void actions.send({ kind: 'draft.addExclusion', selector })}
      />
    </div>
  );
}

/** How the host joins the text parts of one item in a sample. */
export const SAMPLE_PARTS = ' · ';

/** Item samples, numbered, with the text parts of each item separated, and how many more there are. */
export function NumberedSamples({
  samples,
  more,
  extra,
  plain = false,
  dimmed = false,
  loadingLabel,
}: {
  samples: string[];
  more: number;
  extra?: ReactNode;
  plain?: boolean;
  dimmed?: boolean;
  loadingLabel?: string;
}) {
  if (samples.length === 0 && !loadingLabel) return null;
  return (
    <div className={`ws-samples${plain ? ' ws-samples-plain' : ''}${dimmed ? ' ws-dimmed' : ''}`} data-ws="list-samples" data-dimmed={dimmed || undefined}>
      {samples.map((text, i) => (
        <Tooltip key={i} content={text}>
          <span className="ws-sample ws-row">
            <span className="ws-sample-n">{i + 1}</span>
            <span className="ws-ellipsis ws-spacer">
              {(text || '(no text)').split(SAMPLE_PARTS).map((part, j) => (
                <span key={j} className={j === 0 ? 'ws-sample-lead' : 'ws-sample-part'}>
                  {part}
                </span>
              ))}
            </span>
          </span>
        </Tooltip>
      ))}
      {loadingLabel ? (
        <span className="ws-row ws-meta ws-loading-note" data-ws="list-samples-loading">
          <Spinner size={11} />
          {loadingLabel}
        </span>
      ) : (
        (more > 0 || extra) && (
          <span className="ws-meta" data-ws="list-samples-more">
            {more > 0 && `+ ${more} more`}
            {extra}
          </span>
        )
      )}
    </div>
  );
}

/** Why the list setup has no items, naming the level that matches nothing. */
export function invalidReason(proposal: ProposalView): string | null {
  if ((proposal.proposed.count ?? 0) > 0) return null;
  if (proposal.error) return proposal.error.message;
  if (proposal.within && (proposal.within.count ?? 0) === 0) return 'list parent matches nothing';
  if (proposal.proposed.selectors.length === 0) return 'pick or type the item';
  return 'item matches nothing';
}

/** A collapsed control of the list setup: a header with a one-line summary that opens its body. */
function Collapsible({ title, summary, open, onToggle, testId, children }: { title: string; summary: ReactNode; open: boolean; onToggle: () => void; testId: string; children: ReactNode }) {
  return (
    <div className="ws-col ws-collapsible" data-ws={testId} data-open={open || undefined}>
      <button type="button" className="ws-collapse-head" aria-expanded={open} onClick={onToggle} data-ws={`${testId}-toggle`}>
        <Icon name={open ? 'caret-down' : 'caret-right'} size={10} />
        <span className="ws-spacer">{title}</span>
        <span className="ws-meta ws-mono-sm ws-ellipsis">{summary}</span>
      </button>
      {open && children}
    </div>
  );
}

/** Rows of "Adjust item level": distance, chip, matches in the list parent, the likely item, and folded rows. */
function ItemLadder({ proposal, onPreview }: { proposal: ProposalView; onPreview: (path: Path | null) => void }) {
  const actions = useActions();
  const rows = proposal.itemLadder;
  if (!rows) return <span className="ws-meta">Counting levels…</span>;
  const current = proposal.proposed.path.join('.');
  const fromPick = proposal.origin === 'pick';
  return (
    <div className="ws-col ws-ladder-list" data-ws="list-item-ladder">
      {rows.map((row) => {
        if (row.sameAs !== null) {
          return (
            <span key={row.distance} className="ws-meta ws-ladder-folded" data-ws="list-ladder-folded" data-distance={row.distance}>
              <Icon name="eye" size={11} />↑{row.distance} hidden · same elements as ↑{row.sameAs}
            </span>
          );
        }
        const pick = fromPick && row.distance === 0;
        return (
          <button
            key={row.distance}
            type="button"
            className="ws-ladder-row"
            aria-pressed={row.path.join('.') === current}
            disabled={row.count === 0}
            onMouseEnter={() => onPreview(row.path)}
            onMouseLeave={() => onPreview(null)}
            onClick={() => void actions.send({ kind: 'draft.setLevel', level: 'item', by: 'path', path: row.path })}
            data-ws="list-ladder-row"
            data-distance={row.distance}
            data-likely={row.likely || undefined}
          >
            <span className="ws-ladder-d">{pick ? '0' : `↑${row.distance}`}</span>
            {row.selector ? <SelectorChip candidate={row.selector} level={pick ? 'field' : 'item'} /> : <span className="ws-meta">no selector</span>}
            <span className="ws-spacer ws-meta">{pick ? 'your pick' : `${row.count} in list`}</span>
            {row.likely && <span className="ws-badge ws-tone-accent">likely item</span>}
            {row.path.join('.') === current && <Icon name="check" size={11} />}
          </button>
        );
      })}
      {proposal.within && (
        <span className="ws-meta" data-ws="list-ladder-parent">
          <Icon name="arrow-left" size={11} />↑{(rows.at(-1)?.distance ?? 0) + 1} is the list parent {proposal.within.label}
        </span>
      )}
    </div>
  );
}

/** Rows of "Adjust list parent": the item container's ancestors with the children like the item. */
function ParentLadder({ proposal, onPreview }: { proposal: ProposalView; onPreview: (path: Path | null) => void }) {
  const actions = useActions();
  const rows = proposal.parentLadder;
  if (!rows) return <span className="ws-meta">Counting levels…</span>;
  if (rows.length === 0) return <span className="ws-meta">Set the item first.</span>;
  const current = proposal.within?.path.join('.');
  return (
    <div className="ws-col ws-ladder-list" data-ws="list-parent-ladder">
      {rows.map((row) => (
        <button
          key={row.distance}
          type="button"
          className="ws-ladder-row"
          aria-pressed={row.path.join('.') === current}
          onMouseEnter={() => onPreview(row.path)}
          onMouseLeave={() => onPreview(null)}
          onClick={() => void actions.send({ kind: 'draft.setLevel', level: 'within', by: 'path', path: row.path })}
          data-ws="list-parent-row"
          data-distance={row.distance}
          data-likely={row.likely || undefined}
        >
          <span className="ws-ladder-d">↑{row.distance}</span>
          {row.selector ? <SelectorChip candidate={row.selector} level="list" /> : <span className="ws-meta">no selector</span>}
          <span className="ws-spacer ws-meta">{row.children} like the item</span>
          {row.likely && <span className="ws-badge ws-tone-accent">likely list parent</span>}
        </button>
      ))}
    </div>
  );
}

/** A stack row of the list setup: the level's chip and count; a click turns it into the selector input. */
function StackRow({
  level,
  view,
  error,
  open,
  onOpen,
  onClose,
  inferred = false,
  manual = false,
  resolving = false,
}: {
  level: LevelKind;
  view: LevelView | null;
  error: string | null;
  open: boolean;
  onOpen: () => void;
  onClose: () => void;
  /** The list parent was derived by the recorder. */
  inferred?: boolean;
  /** The item selector was entered manually or differs from the auto-generated primary. */
  manual?: boolean;
  /** True while the host is recounting this level in the background. */
  resolving?: boolean;
}) {
  const actions = useActions();
  const pending = usePending();
  const primary = view?.selectors[view.primary];
  if (open || !primary) {
    return (
      <div className="ws-col ws-stack-edit" data-ws={`list-row-${level}`} data-editing>
        <div className="ws-row">
          <span className={`ws-stack-label ws-spacer ws-label-${level === 'within' ? 'list' : 'item'}`}>{LEVEL_LABEL[level]}</span>
          {primary && (
            <button type="button" className="ws-btn ws-btn-ghost ws-btn-sm" onClick={() => pending.applyPendingId(`list-${level}`) && onClose()} data-ws={`list-row-done-${level}`}>
              Done <Kbd>Enter</Kbd>
            </button>
          )}
        </div>
        <LevelField
          level={level}
          label={level === 'within' ? 'List parent' : 'Item'}
          view={view}
          error={error}
          bare
          counting={resolving}
          {...(level === 'within' ? { onClear: () => void actions.send({ kind: 'draft.setLevel', level: 'within', by: 'clear' }) } : {})}
        />
      </div>
    );
  }
  return (
    <Tooltip content="Click to type a selector by hand">
      <button type="button" className="ws-stack-row ws-stack-click" style={level === 'item' ? { paddingLeft: 14 } : undefined} onClick={onOpen} data-ws={`list-row-${level}`}>
      <span className={`ws-stack-label ws-label-${level === 'within' ? 'list' : 'item'}`}>{LEVEL_LABEL[level]}</span>
      <SelectorChip candidate={primary} level={level === 'within' ? 'list' : 'item'} />
      {inferred && <StackBadge text="inferred" testId="rows-parent-inferred" />}
      {manual && <StackBadge text="manual" testId="list-item-manual" />}
      <span className="ws-spacer" />
      <span className="ws-stack-count" data-ws="list-stack-count" data-counting={resolving || undefined}>
        {resolving ? <Spinner size={12} title="Counting matches…" /> : (view?.count ?? '…')}
      </span>
      <Icon name="pencil-simple" size={11} />
      </button>
    </Tooltip>
  );
}

/** A stack row label in its level color. */
const LEVEL_LABEL = { within: 'list parent', item: 'item' } as const;

/**
 * The list setup, over the active table's content: the list parent, the
 * item, and the pick as a stack whose rows turn into selector inputs, three
 * samples, the exclusions, and the two ladders. Accept and Cancel sit in
 * `ListSetupActions`, fixed above the footer. Opened from a pick, manually,
 * or from Rows > Edit (the edit variant).
 */
/** Optimistic Edit list proposal seeded from the saved `DraftItem` while `draft.editItem` resolves on the host. */
export function optimisticEditProposal(item: DraftItem): ProposalView {
  const within = item.within?.length
    ? {
        tag: item.withinFingerprint?.tag ?? '',
        label: item.within[0]!.value,
        path: [],
        selectors: item.within,
        primary: 0,
        count: item.withinCount ?? null,
        total: item.withinCount ?? null,
        paths: [],
        samples: [],
      }
    : null;
  return {
    within,
    withinInferred: Boolean(item.withinInferred && within),
    proposed: {
      tag: item.fingerprint?.tag ?? '',
      label: item.selectors[0]!.value,
      path: [],
      selectors: item.selectors,
      primary: 0,
      count: item.count,
      total: item.total,
      paths: [],
      samples: [],
    },
    itemManual: false,
    skipped: 0,
    includeAll: false,
    error: null,
    exclude: item.exclude,
    origin: 'edit',
    previousCount: item.count,
    pick: null,
    itemLadder: null,
    parentLadder: null,
    fieldPreview: [],
  };
}

function NestedWarning({ count, testId }: { count: number; testId: string }) {
  if (count <= 0) return null;
  return (
    <span className="ws-warning" data-ws={testId}>
      <Icon name="warning" weight="bold" size={12} />
      <span>
        {count} matched item{count === 1 ? ' is' : 's are'} nested inside another matched item — narrow the selector if rows look duplicated.
      </span>
    </span>
  );
}

export function ListSetup({
  proposal,
  table,
  pick = null,
  resolving = null,
  nestedItems = 0,
  onPreview,
}: {
  proposal: ProposalView;
  table: string;
  /** Path of the pick the setup came from. */
  pick?: Path | null;
  /** Non-null while a proposal edit/recount is in flight on the host. */
  resolving?: { level?: LevelKind; selector?: string; openingEdit?: boolean } | null;
  /** Number of matched item containers nested inside another matched item container. */
  nestedItems?: number;
  onPreview: (path: Path | null) => void;
}) {
  const actions = useActions();
  const [rows, setRows] = useState<Record<LevelKind, boolean>>({ within: false, item: false });
  const openRow = (level: LevelKind, on: boolean) => setRows({ ...rows, [level]: on });
  const [itemOpen, setItemOpen] = useState(false);
  const [parentOpen, setParentOpen] = useState(false);
  const chosen = proposal.proposed;
  const count = chosen.count ?? 0;
  const edit = proposal.origin === 'edit';
  const isResolving = resolving !== null;
  const resolvingLevel = resolving?.level ?? null;
  const invalid = invalidReason(proposal);
  const error = (kind: LevelKind) => (proposal.error?.level === kind ? proposal.error.message : null);
  const likely = proposal.itemLadder?.find((r) => r.path.join('.') === chosen.path.join('.'));
  const up = likely?.distance ?? (pick && chosen.path.length > 0 && chosen.path.every((v, i) => pick[i] === v) ? pick.length - chosen.path.length : null);
  const itemSummary = proposal.itemManual
    ? 'manual selector'
    : up !== null && proposal.origin === 'pick'
      ? `↑${up} from pick`
      : chosen.label || 'not set';
  const toggleItem = () => {
    if (!itemOpen && !proposal.itemLadder) void actions.send({ kind: 'list.ladder', which: 'item' });
    setItemOpen(!itemOpen);
  };
  const toggleParent = () => {
    if (!parentOpen && !proposal.parentLadder) void actions.send({ kind: 'list.ladder', which: 'parent' });
    setParentOpen(!parentOpen);
  };
  const broken = proposal.fieldPreview.filter((f) => f.matched === 0).length;
  const origin = proposal.origin === 'pick' ? 'from your pick' : proposal.origin === 'manual' ? 'set up by hand' : null;
  const highlightNote = count > MAX_HIGHLIGHT_BOXES ? ' · highlighting items in view' : ' · all highlighted on the page';
  return (
    <section className="ws-col ws-setup" data-ws="list-setup" data-origin={proposal.origin} data-resolving={isResolving || undefined}>
      <div className="ws-row ws-setup-head">
        <button type="button" className="ws-btn ws-btn-ghost ws-btn-sm" aria-label="Back" onClick={() => void actions.send({ kind: 'draft.cancelItems' })} data-ws="list-back">
          <Icon name="arrow-left" size={13} />
        </button>
        <span className="ws-title ws-spacer">
          {edit ? 'Edit list' : 'Set up list'} <span className="ws-meta">· {table}</span>
        </span>
        <Kbd>Esc</Kbd>
      </div>
      <div className="ws-row ws-setup-count">
        {isResolving ? (
          <>
            <span className="ws-count ws-count-loading" data-ws="list-count-loading">
              <Spinner size={18} title="Counting matches…" />
            </span>
            <span className="ws-spacer ws-meta" data-ws="list-counting-label">
              Counting…
            </span>
          </>
        ) : (
          <>
            <span className={`ws-count${invalid ? ' ws-count-zero' : ''}`} data-ws="list-count">
              {chosen.count ?? '…'}
            </span>
            <span className="ws-spacer">items on this page</span>
          </>
        )}
        {!isResolving && invalid ? (
          <span className="ws-meta ws-invalid-text" data-ws="list-invalid">
            {invalid}
          </span>
        ) : edit && proposal.previousCount !== null ? (
          <span className="ws-meta" data-ws="list-was">
            was {proposal.previousCount}
          </span>
        ) : (
          <span className="ws-meta">{origin}</span>
        )}
      </div>
      <span className="ws-meta">
        {chosen.total !== null && chosen.total !== chosen.count ? `${chosen.total} before exclusions · ` : ''}
        <span data-ws="list-skipped">{proposal.skipped} skipped as dissimilar</span>
      </span>
      <div className="ws-stack ws-setup-stack" data-ws="list-stack">
        <StackRow
          level="within"
          view={proposal.within}
          error={error('within')}
          open={rows.within}
          onOpen={() => openRow('within', true)}
          onClose={() => openRow('within', false)}
          inferred={proposal.withinInferred && proposal.within !== null}
          resolving={isResolving && (resolvingLevel === 'within' || resolvingLevel === null)}
        />
        <StackRow
          level="item"
          view={chosen.selectors.length > 0 ? chosen : null}
          error={error('item')}
          open={rows.item}
          onOpen={() => openRow('item', true)}
          onClose={() => openRow('item', false)}
          manual={proposal.itemManual}
          resolving={isResolving && (resolvingLevel === 'item' || resolvingLevel === null)}
        />
        {proposal.pick && proposal.pick.selector && (
          <div className="ws-stack-row ws-stack-pick" style={{ paddingLeft: 28 }} data-ws="list-your-pick">
            <span className="ws-stack-label ws-label-field">your pick</span>
            <SelectorChip candidate={proposal.pick.selector} level="field" />
            <span className="ws-spacer" />
            <span className="ws-stack-count">
              {proposal.pick.matched}/{proposal.pick.total}
            </span>
          </div>
        )}
      </div>
      <span className="ws-meta">Click a row to type a selector by hand.</span>
      {!isResolving && <NestedWarning count={nestedItems} testId="list-nested-warning" />}
      <NumberedSamples
        samples={chosen.samples}
        more={Math.max(0, count - chosen.samples.length)}
        extra={count > 0 ? highlightNote : undefined}
        dimmed={isResolving}
        loadingLabel={isResolving ? 'Updating samples…' : undefined}
      />
      {edit && proposal.fieldPreview.length > 0 && (
        <div className={`ws-col ws-danger-box${isResolving ? ' ws-dimmed' : ''}`} data-ws="list-field-preview" data-dimmed={isResolving || undefined}>
          {broken > 0 && (
            <span className="ws-row ws-title" data-ws="list-field-preview-broken">
              <Icon name="warning" weight="bold" size={13} />
              {broken} field{broken > 1 ? 's' : ''} would read nothing
            </span>
          )}
          {proposal.fieldPreview.map((f) => (
            <span key={f.name} className="ws-row" data-ws="list-field-preview-row" data-name={f.name}>
              <span className="ws-mono-sm ws-spacer">{f.name}</span>
              <span className="ws-coverage" data-partial data-zero={f.matched === 0 || undefined}>
                {f.matched}/{f.total}
              </span>
            </span>
          ))}
          {isResolving ? (
            <span className="ws-row ws-meta ws-loading-note" data-ws="list-field-preview-loading">
              <Spinner size={12} />
              Updating field counts…
            </span>
          ) : (
            <span className="ws-meta">Fields keep their selectors; they run inside the new items.</span>
          )}
        </div>
      )}
      {edit && proposal.fieldPreview.length === 0 && isResolving && (
        <span className="ws-row ws-meta ws-loading-note" data-ws="list-field-preview-loading">
          <Spinner size={12} />
          Updating field counts…
        </span>
      )}
      <ExclusionInput exclude={proposal.exclude} title="Exclude" />
      <div className="ws-col ws-adjust">
        <Collapsible title="Adjust item level" summary={itemSummary} open={itemOpen} onToggle={toggleItem} testId="list-adjust-item">
          <ItemLadder proposal={proposal} onPreview={onPreview} />
          <div className="ws-row">
            <span className="ws-meta ws-spacer">Include all siblings</span>
            <Toggle on={proposal.includeAll} onChange={() => void actions.send({ kind: 'draft.toggleIncludeAll' })} label="Include all siblings" testId="list-include-all" />
          </div>
        </Collapsible>
        <Collapsible title="Adjust list parent" summary={proposal.within ? `${proposal.within.label}${proposal.withinInferred ? ' · inferred' : ''}` : 'none'} open={parentOpen} onToggle={toggleParent} testId="list-adjust-parent">
          <ParentLadder proposal={proposal} onPreview={onPreview} />
        </Collapsible>
      </div>
    </section>
  );
}

/** Accept (Enter) and Cancel (Esc) of the list setup, fixed above the footer. */
export function ListSetupActions({ proposal }: { proposal: ProposalView }) {
  const actions = useActions();
  const pending = usePending();
  const count = proposal.proposed.count ?? 0;
  return (
    <div className="ws-setup-bar" data-ws="list-actions">
      <button type="button" className="ws-btn ws-btn-outline ws-btn-lg ws-spacer" disabled={count === 0} onClick={() => pending.applyPending('list-setup') && void actions.send({ kind: 'draft.confirmItems' })} data-ws="list-accept">
        <Icon name="check" weight="bold" size={12} />
        {proposal.origin === 'edit' ? 'Update list' : `Accept ${count} items`} <Kbd>Enter</Kbd>
      </button>
      <button type="button" className="ws-btn ws-btn-lg" onClick={() => void actions.send({ kind: 'draft.cancelItems' })} data-ws="list-cancel">
        Cancel <Kbd>Esc</Kbd>
      </button>
    </div>
  );
}

/** The Rows section's content: the confirmed item container as a stack under its list parent, with its exclusions. */
export function ItemSummary({ item, nestedItems = 0 }: { item: DraftItem; nestedItems?: number }) {
  const primary = item.selectors[0]!;
  return (
    <div className="ws-col" data-ws="rows">
      <SelectorStack
        levels={stackLevels(item.within?.[0], primary, { within: item.withinCount ?? null, item: item.count ?? '…' }).map((l) =>
          l.level === 'list' && item.withinInferred ? { ...l, badge: { text: 'inferred', testId: 'rows-parent-inferred' } } : l,
        )}
        testId="rows-stack"
      />
      <div className="ws-row">
        <span className="ws-meta" data-ws="rows-count" data-count={item.count ?? undefined}>
          {item.count ?? '…'} rows
        </span>
        {item.total !== null && item.total !== item.count && <span className="ws-meta">· {item.total} before exclusions</span>}
      </div>
      {item.count === 0 && (
        <span className="ws-error" data-ws="rows-zero">
          The item container matches nothing on this page.
        </span>
      )}
      <NestedWarning count={nestedItems} testId="rows-nested" />
      {item.exclude.length > 0 && (
        <div className="ws-col" data-ws="rows-exclusions">
          <span className="ws-caps">Excluded</span>
          <ExclusionList exclude={item.exclude} />
        </div>
      )}
    </div>
  );
}

/** Edit, and Remove while the table has no fields, for the confirmed item container, in the Rows section header. */
export function ItemActions({ item, locked }: { item: DraftItem; locked: boolean }) {
  const actions = useActions();
  return (
    <>
      {item.count !== null && item.count > 0 && (
        <button type="button" className="ws-btn ws-btn-ghost ws-btn-sm" onClick={() => void actions.send({ kind: 'draft.editItem' })} data-ws="rows-edit">
          <Icon name="pencil-simple" size={12} />
          Edit
        </button>
      )}
      {!locked && (
        <button type="button" className="ws-btn ws-btn-ghost ws-btn-sm" onClick={() => void actions.send({ kind: 'draft.clearItem' })} data-ws="rows-remove">
          <Icon name="trash" size={12} />
          Remove
        </button>
      )}
    </>
  );
}
