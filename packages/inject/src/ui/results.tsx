import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { RunAgentTurn, RunLogEntry, RunProgress, TestCapture, TestResults, TestTable } from '@webscoop/core/page';
import { Icon, Spinner } from './icons';
import { useDrawerHost } from './context';
import { Tooltip } from './tooltip';

const LOG_TAB = '__log__';

export function TestRunSummary({ results, durationMs, subRecipeSampled }: { results: TestTable; durationMs: number; subRecipeSampled?: number | undefined }) {
  return (
    <span className="ws-row" data-ws="results-summary">
      <span className="ws-title" data-ws="results-rows">
        {results.rowCount} row{results.rowCount === 1 ? '' : 's'}
      </span>
      {results.dropped.count > 0 && (
        <span className="ws-badge ws-medium" data-ws="results-dropped">
          {results.dropped.count} row{results.dropped.count === 1 ? '' : 's'} dropped: {results.dropped.fields.join(', ')}
        </span>
      )}
      {subRecipeSampled !== undefined && subRecipeSampled > 0 && (
        <span className="ws-badge ws-subrecipe-sampled" data-ws="results-subrecipe-sampled">
          Sub-recipes sampled on first {subRecipeSampled} row{subRecipeSampled === 1 ? '' : 's'}
        </span>
      )}
      <span className="ws-meta">in {durationMs} ms · page 1 only</span>
    </span>
  );
}

/** Marks a field whose preview value is read as it is, while runs hover its element first. */
export function HoverBadge() {
  return (
    <Tooltip content="Resolved on hover at run time">
      <span className="ws-badge" data-ws="field-hover-badge">
        on hover
      </span>
    </Tooltip>
  );
}

const STATUS_TONE = { ok: 'ws-stable', healed: 'ws-stable', partial: 'ws-medium', missing: 'ws-fragile' } as const;

export function FieldStatusList({ fields }: { fields: TestTable['fields'] }) {
  return (
    <span className="ws-row ws-wrap" data-ws="results-field-status">
      {fields.map((f) => (
        <span key={f.name} className="ws-status" data-ws="results-field-status-item" data-field={f.name} data-status={f.status}>
          <span className="ws-mono-sm">{f.name}</span>
          <span className={`ws-badge ${STATUS_TONE[f.status]}`}>{f.status}</span>
        </span>
      ))}
    </span>
  );
}

/** The run's error, the shown table's error, then the warnings. */
export function RunLog({ results, table }: { results: TestResults; table?: TestTable | undefined }) {
  const errors = [...(results.error ? [results.error] : []), ...(table?.error ? [table.error] : [])];
  const lines = [...errors, ...results.warnings];
  if (lines.length === 0) return null;
  return (
    <div className="ws-col" data-ws="results-log" style={{ padding: '6px 12px' }}>
      {lines.map((line, i) => (
        <span key={i} className={i < errors.length ? 'ws-error' : 'ws-meta'} style={{ whiteSpace: 'pre-wrap' }}>
          {line}
        </span>
      ))}
    </div>
  );
}

function cell(value: unknown): string {
  if (value === null || value === undefined) return '—';
  return typeof value === 'string' ? value : JSON.stringify(value);
}

export function ResultsTable({ rows, hover = [] }: { rows: TestTable['rows']; hover?: readonly string[] }) {
  const columns = [...new Set(rows.flatMap((r) => Object.keys(r)))].filter((c) => c !== '_page');
  return (
    <table className="ws-table" data-ws="results-table">
      <thead>
        <tr>
          {columns.map((c) => (
            <th key={c}>
              {c === '_index' ? '#' : c}
              {hover.includes(c) && <> <HoverBadge /></>}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((row, i) => (
          <tr key={i} data-ws="results-row">
            {columns.map((c) => (
              <Tooltip key={c} content={cell(row[c])}>
                <td>{cell(row[c])}</td>
              </Tooltip>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** One tab per table, then one per capture, plus an optional Log tab after a Full test run. */
export function ResultTabs({
  tables,
  captures = [],
  logCount = 0,
  shown,
  onShow,
}: {
  tables: TestTable[];
  captures?: TestCapture[];
  logCount?: number;
  shown: string;
  onShow: (name: string) => void;
}) {
  if (tables.length + captures.length + (logCount > 0 ? 1 : 0) < 2) return null;
  return (
    <div className="ws-seg" role="tablist" aria-label="Result tables" data-ws="results-tabs">
      {tables.map((t) => (
        <button key={t.name} type="button" role="tab" aria-selected={t.name === shown} aria-pressed={t.name === shown} onClick={() => onShow(t.name)} data-ws="results-tab" data-table={t.name}>
          {t.name} · {t.rowCount}
        </button>
      ))}
      {captures.map((c) => (
        <button key={c.name} type="button" role="tab" aria-selected={c.name === shown} aria-pressed={c.name === shown} onClick={() => onShow(c.name)} data-ws="results-tab" data-table={c.name} data-capture="true">
          {c.name} · {c.rowCount}
        </button>
      ))}
      {logCount > 0 && (
        <button key={LOG_TAB} type="button" role="tab" aria-selected={shown === LOG_TAB} aria-pressed={shown === LOG_TAB} onClick={() => onShow(LOG_TAB)} data-ws="results-tab-log">
          <Icon name="list-bullets" size={11} /> Log · {logCount}
        </button>
      )}
    </div>
  );
}

/** A capture's summary in the drawer: its URL count and status. */
function CaptureSummary({ capture, durationMs }: { capture: TestCapture; durationMs: number }) {
  return (
    <span className="ws-row" data-ws="results-summary" data-capture={capture.name}>
      <span className="ws-title" data-ws="results-rows">
        {capture.rowCount} URL{capture.rowCount === 1 ? '' : 's'}
      </span>
      <span className={`ws-badge ${STATUS_TONE[capture.status]}`} data-ws="results-capture-status">
        {capture.status}
      </span>
      <span className="ws-meta">
        waits for {capture.count} · {capture.optional ? 'optional' : 'required'} · in {durationMs} ms
      </span>
    </span>
  );
}

function formatSeconds(ms: number): string {
  return `${(Math.max(0, ms) / 1000).toFixed(1)}s`;
}

function useElapsedMs(startedAt: number | undefined, running: boolean, fixedMs?: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running || startedAt === undefined) return;
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 100);
    return () => clearInterval(id);
  }, [running, startedAt]);
  if (fixedMs !== undefined && !running) return fixedMs;
  if (startedAt === undefined) return fixedMs ?? 0;
  return Math.max(0, now - startedAt);
}

function TurnRow({ turn }: { turn: RunAgentTurn }) {
  const pill = turn.submit === 'asked' ? 'asked · allowed' : turn.submit === 'stopped' ? 'stopped' : turn.action === 'invalid' ? 'error' : 'ok';
  const tone = turn.submit === 'asked' || turn.submit === 'stopped' ? 'warn' : turn.action === 'invalid' ? 'danger' : 'ok';
  return (
    <div className="ws-log-turn" data-ws="results-log-turn">
      <span className="ws-log-turn-num">#{turn.turn}</span>
      <span className={`ws-log-action${turn.action === 'done' ? ' ws-log-action-done' : ''}`}>{turn.action}</span>
      {turn.target && <span className="ws-log-target">{turn.target}</span>}
      <span className="ws-log-reason">{turn.reason || turn.result}</span>
      <span className={`ws-log-pill ws-log-pill-${tone}`}>{pill}</span>
    </div>
  );
}

function EntryStatusPill({ status }: { status: 'running' | 'ok' | 'healed' | 'skipped' | 'failed' | 'stopped' }) {
  const tone =
    status === 'ok' || status === 'healed'
      ? 'ok'
      : status === 'failed'
        ? 'danger'
        : status === 'stopped'
          ? 'warn'
          : status === 'skipped'
            ? 'muted'
            : 'accent';
  return (
    <span className={`ws-log-pill ws-log-pill-${tone}`} data-ws={`results-log-pill-${status}`}>
      {status === 'running' && <span className="ws-pulse ws-log-pill-dot" aria-hidden="true" />}
      {status}
    </span>
  );
}

function EntryDuration({ startedAt, running, durationMs }: { startedAt?: number; running: boolean; durationMs?: number }) {
  const elapsed = useElapsedMs(startedAt, running, durationMs);
  const show = durationMs !== undefined || (running && startedAt !== undefined);
  return <span className="ws-log-dur">{show ? formatSeconds(elapsed) : ''}</span>;
}

function LogEntryView({ entry, kind, running }: { entry: RunLogEntry; kind: RunProgress['kind']; running: boolean }) {
  if (entry.kind === 'navigate') {
    const isRunning = entry.status === 'running' && running;
    return (
      <div className={`ws-log-row${isRunning ? ' ws-log-row-running' : ''}`} data-ws="results-log-entry-navigate">
        <span className="ws-log-kind">navigate</span>
        <span className="ws-log-mono ws-ellipsis">{entry.url}</span>
        <EntryStatusPill status={entry.status} />
        <EntryDuration startedAt={entry.startedAt} running={isRunning} durationMs={entry.durationMs} />
      </div>
    );
  }
  if (entry.kind === 'page') {
    const isRunning = entry.status === 'running' && running;
    const parts = [`page ${entry.page}`];
    if (entry.paginationKind && entry.paginationKind !== 'none') parts.push(entry.paginationKind);
    if (entry.rows !== undefined) parts.push(`${entry.rows} row${entry.rows === 1 ? '' : 's'}`);
    return (
      <div className={`ws-log-row${isRunning ? ' ws-log-row-running' : ''}`} data-ws="results-log-entry-page">
        <span className="ws-log-kind">page</span>
        <span className="ws-log-mono ws-ellipsis">{parts.join(' · ')}</span>
        <EntryStatusPill status={entry.status} />
        <EntryDuration startedAt={entry.startedAt} running={isRunning} durationMs={entry.durationMs} />
      </div>
    );
  }
  if (entry.kind === 'flow-step') {
    const isRunning = entry.status === 'running' && running;
    return (
      <div className={`ws-log-row${isRunning ? ' ws-log-row-running' : ''}`} data-ws="results-log-entry-flow">
        <span className="ws-log-kind">flow</span>
        <span className="ws-log-flow">{entry.flow}</span>
        <span className="ws-log-sep">·</span>
        <span className="ws-log-mono ws-ellipsis">{entry.summary || entry.stepKind}</span>
        <EntryStatusPill status={entry.status} />
        <EntryDuration startedAt={entry.startedAt} running={isRunning} durationMs={entry.durationMs} />
      </div>
    );
  }
  const turnsEl = (
    <>
      {entry.turns.map((t) => (
        <TurnRow key={t.turn} turn={t} />
      ))}
      {entry.active && running && (
        <div className="ws-log-thinking" data-ws="results-log-thinking">
          <Spinner size={11} />
          <span>Thinking…</span>
        </div>
      )}
    </>
  );
  if (kind === 'agent') {
    return <div className="ws-col" style={{ gap: 4 }}>{turnsEl}</div>;
  }
  return (
    <div className="ws-log-agent-card" data-ws="results-log-entry-agent">
      <div className="ws-log-agent-head">
        <span className="ws-log-agent-badge">
          <Icon name="sparkle" size={10} />
          agent
        </span>
        <span className="ws-log-agent-goal ws-ellipsis">{entry.goal || entry.label || `${entry.flow}:${entry.index}`}</span>
        <span className="ws-log-agent-turns">
          Turn {entry.turns.length}/{entry.maxTurns}
        </span>
      </div>
      <div className="ws-log-agent-turns-list">{turnsEl}</div>
    </div>
  );
}

function LiveLogBody({ progress }: { progress: RunProgress }) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const running = progress.status === 'running';
  const lastTurns = progress.entries.reduce((n, e) => n + (e.kind === 'agent-step' ? e.turns.length : 0), 0);
  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [progress.entries.length, lastTurns, progress.status]);

  return (
    <div ref={scrollRef} className="ws-drawer-log" data-ws="results-live-log">
      {progress.entries.map((entry, i) => (
        <LogEntryView key={i} entry={entry} kind={progress.kind} running={running} />
      ))}
      {progress.status === 'done' && progress.summary && (
        <div className="ws-log-banner ws-log-banner-ok" data-ws="results-log-banner-done">
          <Icon name="check-circle" size={14} />
          <span>{progress.summary}</span>
        </div>
      )}
      {progress.status === 'stopped' && (
        <div className="ws-log-banner ws-log-banner-warn" data-ws="results-log-banner-stopped">
          <Icon name="hand" size={13} />
          <span>{progress.summary || 'Stopped by user'}</span>
        </div>
      )}
      {progress.status === 'failed' && (
        <div className="ws-log-banner ws-log-banner-danger" data-ws="results-log-banner-failed">
          <Icon name="warning-circle" size={13} />
          <span>Failed: {progress.error || progress.summary || 'unknown error'}</span>
        </div>
      )}
    </div>
  );
}

function QuickLoadingBody() {
  return (
    <div className="ws-drawer-skeleton" data-ws="results-loading">
      <div className="ws-skeleton-row ws-skeleton-head">
        <div className="ws-shimmer" style={{ height: 10, width: 64 }} />
        <div className="ws-shimmer" style={{ height: 10, width: 52 }} />
        <div className="ws-shimmer" style={{ height: 10, width: 88 }} />
        <div className="ws-shimmer" style={{ height: 10, width: 48 }} />
      </div>
      {[92, 78, 104, 84].map((w, i) => (
        <div key={i} className="ws-skeleton-row">
          <div className="ws-shimmer" style={{ height: 12, width: w }} />
          <div className="ws-shimmer" style={{ height: 12, width: 64 }} />
          <div className="ws-shimmer" style={{ height: 12, width: '82%' }} />
          <div className="ws-shimmer" style={{ height: 12, width: 56 }} />
        </div>
      ))}
    </div>
  );
}

function progressMeta(progress: RunProgress): string {
  const activeAgent = [...progress.entries].reverse().find((e): e is Extract<RunLogEntry, { kind: 'agent-step' }> => e.kind === 'agent-step');
  if (progress.kind === 'agent' && activeAgent) {
    return `Turn ${activeAgent.turns.length}/${activeAgent.maxTurns}`;
  }
  const parts: string[] = [];
  if (progress.stepIndex !== undefined && progress.stepTotal !== undefined) {
    parts.push(`Step ${progress.stepIndex}/${progress.stepTotal}`);
  }
  if (activeAgent && activeAgent.active) {
    parts.push(`Turn ${activeAgent.turns.length}/${activeAgent.maxTurns}`);
  }
  return parts.join(' · ');
}

function StatusBadge({ status }: { status: RunProgress['status'] }) {
  const label = status === 'running' ? 'Running' : status === 'done' ? 'Done' : status === 'stopped' ? 'Stopped' : 'Failed';
  return (
    <span className={`ws-drawer-status ws-drawer-status-${status}`} data-ws="results-status">
      {status === 'running' && <span className="ws-pulse" aria-hidden="true" />}
      {label}
    </span>
  );
}

/**
 * Bottom drawer in the page area, left of the panel, supporting Quick extract
 * loading skeletons (P1), live streaming logs + Stop (P2/P3), and completed
 * result tables/captures + Log tab (P4).
 */
export function ResultsDrawer({
  results,
  loading = false,
  progress = null,
  active,
  view,
  onView,
  onStop,
  onClose,
}: {
  results?: TestResults | null;
  loading?: boolean;
  progress?: RunProgress | null;
  /** Name of the active table: the tab shown first. */
  active?: string | undefined;
  view: 'table' | 'json';
  onView: (view: 'table' | 'json') => void;
  onStop?: () => void;
  onClose: () => void;
}) {
  const host = useDrawerHost();
  const [picked, setPicked] = useState<string | null>(null);
  const elapsedMs = useElapsedMs(progress?.startedAt, progress?.status === 'running', progress?.durationMs);

  // Quick extract shimmer loading state (P1)
  if (loading && (!progress || progress.kind === 'quick')) {
    const drawer = (
      <div id="ws-drawer" data-ws="results" role="region" aria-label="Test run results">
        <div className="ws-drawer-head">
          <Spinner size={13} />
          <span className="ws-title">Extracting…</span>
          <span className="ws-tag">Quick extract · current page</span>
          <span className="ws-spacer" />
          <button type="button" className="ws-icon-btn" onClick={onClose} aria-label="Close results" data-ws="results-close">
            <Icon name="x" size={13} />
          </button>
        </div>
        <QuickLoadingBody />
      </div>
    );
    return host ? createPortal(drawer, host) : drawer;
  }

  const showLiveOnly =
    Boolean(progress) &&
    (progress!.status === 'running' ||
      progress!.kind === 'agent' ||
      progress!.status === 'stopped' ||
      (progress!.status === 'failed' && (!results || results.tables.length === 0)));

  if (showLiveOnly && progress) {
    const meta = progressMeta(progress);
    const drawer = (
      <div id="ws-drawer" data-ws="results" role="region" aria-label="Test run log">
        <div className="ws-drawer-head">
          <StatusBadge status={progress.status} />
          {meta && <span className="ws-mono-sm">{meta}</span>}
          <span className="ws-meta ws-mono-sm">{formatSeconds(elapsedMs)}</span>
          <span className="ws-spacer" />
          {progress.status === 'running' && (
            <button type="button" className="ws-drawer-stop" onClick={onStop} data-ws="results-stop">
              <Icon name="stop" weight="fill" size={10} />
              Stop
            </button>
          )}
          <button type="button" className="ws-icon-btn" onClick={onClose} aria-label="Close results" data-ws="results-close">
            <Icon name="x" size={13} />
          </button>
        </div>
        <LiveLogBody progress={progress} />
      </div>
    );
    return host ? createPortal(drawer, host) : drawer;
  }

  if (!results) return null;

  const captures = results.captures ?? [];
  const logCount = progress?.entries.length ?? 0;
  const showingLog = picked === LOG_TAB && progress !== null;
  const capture = showingLog ? undefined : (captures.find((c) => c.name === picked) ?? (results.tables.length === 0 ? captures[0] : undefined));
  const table = showingLog || capture ? undefined : (results.tables.find((t) => t.name === (picked ?? active)) ?? results.tables[0]);
  const rows = capture?.rows ?? table?.rows ?? [];
  const shownTab = showingLog ? LOG_TAB : (capture?.name ?? table?.name ?? '');

  const drawer = (
    <div id="ws-drawer" data-ws="results" role="region" aria-label="Test run results">
      <div className="ws-drawer-head">
        {progress && <StatusBadge status={progress.status} />}
        <ResultTabs tables={results.tables} captures={captures} logCount={logCount} shown={shownTab} onShow={setPicked} />
        {showingLog ? (
          <span className="ws-meta ws-mono-sm">{formatSeconds(results.durationMs)}</span>
        ) : capture ? (
          <CaptureSummary capture={capture} durationMs={results.durationMs} />
        ) : table ? (
          <>
            <TestRunSummary results={table} durationMs={results.durationMs} subRecipeSampled={results.subRecipeSampled} />
            <FieldStatusList fields={table.fields} />
          </>
        ) : (
          <span className="ws-meta">in {results.durationMs} ms · page 1 only</span>
        )}
        <span className="ws-spacer" />
        {!showingLog && (
          <div className="ws-seg" role="group" aria-label="Results view">
            <button type="button" aria-pressed={view === 'table'} onClick={() => onView('table')} data-ws="results-view-table">
              Table
            </button>
            <button type="button" aria-pressed={view === 'json'} onClick={() => onView('json')} data-ws="results-view-json">
              JSON
            </button>
          </div>
        )}
        <button type="button" className="ws-icon-btn" onClick={onClose} aria-label="Close results" data-ws="results-close">
          <Icon name="x" size={13} />
        </button>
      </div>
      {showingLog && progress ? (
        <LiveLogBody progress={progress} />
      ) : (
        <>
          <RunLog results={results} table={table} />
          <div className="ws-drawer-body">
            {view === 'table' ? <ResultsTable rows={rows} hover={table?.fields.filter((f) => f.hover).map((f) => f.name) ?? []} /> : <pre className="ws-json" data-ws="results-json">{JSON.stringify(rows, null, 2)}</pre>}
          </div>
        </>
      )}
    </div>
  );
  return host ? createPortal(drawer, host) : drawer;
}
