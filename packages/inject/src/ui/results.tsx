import { useState } from 'react';
import { createPortal } from 'react-dom';
import type { TestCapture, TestResults, TestTable } from '@webscoop/core/page';
import { Icon } from './icons';
import { useDrawerHost } from './context';

export function TestRunSummary({ results, durationMs }: { results: TestTable; durationMs: number }) {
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
      <span className="ws-meta">in {durationMs} ms · page 1 only</span>
    </span>
  );
}

/** Marks a field whose preview value is read as it is, while runs hover its element first. */
export function HoverBadge() {
  return (
    <span className="ws-badge" title="Resolved on hover at run time" data-ws="field-hover-badge">
      on hover
    </span>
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
              <td key={c} title={cell(row[c])}>
                {cell(row[c])}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** One tab per table, then one per capture, with its row count; shown only when the run has more than one. */
export function ResultTabs({ tables, captures = [], shown, onShow }: { tables: TestTable[]; captures?: TestCapture[]; shown: string; onShow: (name: string) => void }) {
  if (tables.length + captures.length < 2) return null;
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

/**
 * Bottom drawer in the page area, left of the panel, with one tab per table,
 * opened on the active table. Renders into its own host so the panel's
 * containment does not trap it.
 */
export function ResultsDrawer({
  results,
  active,
  view,
  onView,
  onClose,
}: {
  results: TestResults;
  /** Name of the active table: the tab shown first. */
  active?: string | undefined;
  view: 'table' | 'json';
  onView: (view: 'table' | 'json') => void;
  onClose: () => void;
}) {
  const host = useDrawerHost();
  const [picked, setPicked] = useState<string | null>(null);
  const captures = results.captures ?? [];
  const capture = captures.find((c) => c.name === picked) ?? (results.tables.length === 0 ? captures[0] : undefined);
  const table = capture ? undefined : (results.tables.find((t) => t.name === (picked ?? active)) ?? results.tables[0]);
  const rows = capture?.rows ?? table?.rows ?? [];
  const drawer = (
    <div id="ws-drawer" data-ws="results" role="region" aria-label="Test run results">
      <div className="ws-drawer-head">
        <ResultTabs tables={results.tables} captures={captures} shown={capture?.name ?? table?.name ?? ''} onShow={setPicked} />
        {capture ? (
          <CaptureSummary capture={capture} durationMs={results.durationMs} />
        ) : table ? (
          <>
            <TestRunSummary results={table} durationMs={results.durationMs} />
            <FieldStatusList fields={table.fields} />
          </>
        ) : (
          <span className="ws-meta">in {results.durationMs} ms · page 1 only</span>
        )}
        <span className="ws-spacer" />
        <div className="ws-seg" role="group" aria-label="Results view">
          <button type="button" aria-pressed={view === 'table'} onClick={() => onView('table')} data-ws="results-view-table">
            Table
          </button>
          <button type="button" aria-pressed={view === 'json'} onClick={() => onView('json')} data-ws="results-view-json">
            JSON
          </button>
        </div>
        <button type="button" className="ws-icon-btn" onClick={onClose} aria-label="Close results" data-ws="results-close">
          <Icon name="x" size={13} />
        </button>
      </div>
      <RunLog results={results} table={table} />
      <div className="ws-drawer-body">
        {view === 'table' ? <ResultsTable rows={rows} hover={table?.fields.filter((f) => f.hover).map((f) => f.name) ?? []} /> : <pre className="ws-json" data-ws="results-json">{JSON.stringify(rows, null, 2)}</pre>}
      </div>
    </div>
  );
  return host ? createPortal(drawer, host) : drawer;
}
