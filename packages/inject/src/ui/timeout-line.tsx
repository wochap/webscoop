import { useEffect, useRef, useState } from 'react';

/** Compact human-readable duration for timeout badges (e.g. `3s`, `1.5s`, `500ms`). */
export function formatTimeout(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  const s = ms / 1000;
  return `${Number.isInteger(s) ? s : Number(s.toFixed(1))}s`;
}

export interface TimeoutLineProps {
  /** Current custom timeout in ms, or undefined when inheriting the default. */
  value: number | undefined;
  /** Source label shown when unset (e.g. `run timeout` or `guard budget`). */
  defaultLabel: string;
  /** Default duration shown inline when unset (e.g. `30s` or `10m`). */
  defaultDuration: string;
  /** Initial seconds value seeded when clicking Override (e.g. `5` or `300`). */
  defaultOverride?: string;
  /** Called with positive ms on commit, or null on Reset / empty commit. */
  onChange: (timeoutMs: number | null) => void;
  /** Prefix for `data-ws` attributes (`step-timeout` or `paginate-timeout`). */
  testIdPrefix?: string;
}

/** Shared timeout row for Flow step editors and Paginate settings (X4, Z1–Z2). */
export function TimeoutLine({
  value,
  defaultLabel,
  defaultDuration,
  defaultOverride = '5',
  onChange,
  testIdPrefix = 'step-timeout',
}: TimeoutLineProps) {
  const [text, setText] = useState(value !== undefined ? String(value / 1000) : '');
  const inputRef = useRef<HTMLInputElement>(null);
  const focusAfterOverride = useRef(false);

  useEffect(() => setText(value !== undefined ? String(value / 1000) : ''), [value]);

  useEffect(() => {
    if (!focusAfterOverride.current) return;
    focusAfterOverride.current = false;
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [text]);

  if (value === undefined && text === '') {
    return (
      <div className="ws-edit-line">
        <span className="ws-edit-label">timeout</span>
        <div className="ws-row ws-timeout-row">
          <span className="ws-timeout-default" data-ws={`${testIdPrefix}-budget`}>
            <span className="ws-meta">{defaultLabel}</span>
            <span className="ws-timeout-sep" aria-hidden="true"> · </span>
            <span className="ws-mono-sm ws-timeout-duration">{defaultDuration}</span>
          </span>
          <button
            type="button"
            className="ws-btn ws-btn-ghost ws-btn-sm ws-timeout-override-btn"
            onClick={() => {
              focusAfterOverride.current = true;
              setText(defaultOverride);
              const seconds = Number(defaultOverride);
              if (Number.isFinite(seconds) && seconds > 0) onChange(Math.round(seconds * 1000));
            }}
            data-ws={`${testIdPrefix}-override`}
          >
            Override
          </button>
        </div>
      </div>
    );
  }

  const commit = () => {
    const seconds = Number(text);
    if (text.trim() === '') {
      if (value !== undefined) onChange(null);
    } else if (Number.isFinite(seconds) && seconds > 0) {
      const ms = Math.round(seconds * 1000);
      if (ms !== value) onChange(ms);
    }
  };

  return (
    <div className="ws-edit-line">
      <span className="ws-edit-label">timeout</span>
      <div className="ws-row ws-timeout-row">
        <input
          ref={inputRef}
          className="ws-input ws-input-sm ws-mono-sm ws-timeout-input"
          inputMode="numeric"
          aria-label="Timeout in seconds"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => e.key === 'Enter' && commit()}
          data-ws={testIdPrefix}
        />
        <span className="ws-meta">s</span>
        <button
          type="button"
          className="ws-btn ws-btn-ghost ws-btn-sm"
          onClick={() => {
            setText('');
            onChange(null);
          }}
          data-ws={`${testIdPrefix}-clear`}
        >
          Reset
        </button>
      </div>
    </div>
  );
}
