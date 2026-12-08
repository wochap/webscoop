import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Icon } from './icons';
import { useClickOutside } from './use-click-outside';

const DISPLAY_MAP: Record<string, string> = {
  control: 'Ctrl',
  ctrl: 'Ctrl',
  controlormeta: 'Ctrl/⌘',
  escape: 'Esc',
  esc: 'Esc',
  arrowup: '↑',
  arrowdown: '↓',
  arrowleft: '←',
  arrowright: '→',
};

const MOD_ALIASES: Record<string, string> = {
  control: 'Control',
  ctrl: 'Control',
  shift: 'Shift',
  alt: 'Alt',
  opt: 'Alt',
  option: 'Alt',
  meta: 'Meta',
  cmd: 'Meta',
  command: 'Meta',
  controlormeta: 'ControlOrMeta',
  esc: 'Escape',
  escape: 'Escape',
  space: 'Space',
};

const IGNORED_KEYS = new Set([
  'Control',
  'Shift',
  'Alt',
  'Meta',
  'AltGraph',
  'CapsLock',
  'NumLock',
  'ScrollLock',
  'Dead',
  'Process',
  'Unidentified',
]);

function splitComboTokens(raw: string): string[] {
  if (!raw) return [];
  if (raw === '+') return ['+'];
  const tokens: string[] = [];
  let i = 0;
  while (i < raw.length) {
    const plus = raw.indexOf('+', i);
    if (plus === -1) {
      tokens.push(raw.slice(i));
      break;
    }
    if (plus === i) {
      // A '+' at the start of a token position means a literal '+' key (e.g. 'Control++').
      tokens.push('+');
      i = plus + 1;
      if (i < raw.length && raw[i] === '+') i++;
    } else {
      tokens.push(raw.slice(i, plus));
      i = plus + 1;
      if (i === raw.length) {
        // Trailing '+' in e.g. 'Control++' -> literal '+'
        tokens.push('+');
      }
    }
  }
  return tokens.filter((t) => t.length > 0);
}

/** Splits a Playwright key string into display keycap tokens (e.g. `Control+/` -> `['Ctrl', '/']`). */
export function parseKeyCaps(value: string): string[] {
  const trimmed = value.trim();
  if (!trimmed) return [];
  return splitComboTokens(trimmed).map((token) => DISPLAY_MAP[token.toLowerCase()] ?? token);
}

/** Normalizes common user aliases (`ctrl+/`, `esc`, `' '`) into valid Playwright key strings. */
export function normalizePlaywrightKey(raw: string): string {
  if (raw === ' ') return 'Space';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  const tokens = splitComboTokens(trimmed);
  if (tokens.length === 0) return '';
  return tokens
    .map((token) => MOD_ALIASES[token.toLowerCase()] ?? token)
    .join('+');
}

/** Converts a DOM KeyboardEvent into a Playwright key/combo string, or `null` for modifier-only presses. */
export function eventToPlaywrightKey(e: KeyboardEvent): string | null {
  if (IGNORED_KEYS.has(e.key)) return null;
  const key = e.key === ' ' ? 'Space' : e.key === 'Esc' ? 'Escape' : e.key;
  const mods: string[] = [];
  if (e.ctrlKey) mods.push('Control');
  const includeShift =
    e.shiftKey &&
    (e.ctrlKey || e.altKey || e.metaKey || key.length > 1 || /^[a-zA-Z]$/.test(key));
  if (includeShift) mods.push('Shift');
  if (e.altKey) mods.push('Alt');
  if (e.metaKey) mods.push('Meta');
  return [...mods, key].join('+');
}

export const QUICK_KEYS: readonly { label: string; value: string }[] = [
  { label: 'Enter', value: 'Enter' },
  { label: 'Esc', value: 'Escape' },
  { label: 'Tab', value: 'Tab' },
  { label: 'Space', value: 'Space' },
  { label: '↓', value: 'ArrowDown' },
  { label: '↑', value: 'ArrowUp' },
];

export const PRESS_KEY_HINT: ReactNode = (
  <>
    Press a key or combo using <span className="ws-mono-hi">+</span>.
    <br />
    Named keys: <span className="ws-mono-hi">Enter</span>, <span className="ws-mono-hi">Escape</span>,{' '}
    <span className="ws-mono-hi">Tab</span>, <span className="ws-mono-hi">Space</span>,{' '}
    <span className="ws-mono-hi">Backspace</span>, <span className="ws-mono-hi">ArrowUp</span>/
    <span className="ws-mono-hi">Down</span>/<span className="ws-mono-hi">Left</span>/
    <span className="ws-mono-hi">Right</span>, <span className="ws-mono-hi">F1</span>–
    <span className="ws-mono-hi">F12</span>.
    <br />
    Combos: <span className="ws-mono-hi">Control+p</span>, <span className="ws-mono-hi">Control+/</span>,{' '}
    <span className="ws-mono-hi">Shift+Tab</span>, <span className="ws-mono-hi">ControlOrMeta+k</span>.
  </>
);

/** Formatted keycaps for a single key or `+` combo. */
export function KeyCaps({
  value,
  size = 'md',
  strike = false,
}: {
  value: string;
  size?: 'sm' | 'md';
  strike?: boolean;
}) {
  const caps = parseKeyCaps(value);
  if (caps.length === 0) return null;
  return (
    <span className={`ws-keycaps${strike ? ' ws-step-strike' : ''}`} data-ws="press-keycaps">
      {caps.map((cap, i) => (
        <span key={`${cap}-${i}`} className="ws-keycap-part">
          {i > 0 && <span className="ws-keycap-plus">+</span>}
          <span className={`ws-keycap ws-keycap-${size}`}>{cap}</span>
        </span>
      ))}
    </span>
  );
}

/**
 * Key editor for `press` steps: formatted keycaps view, click-to-edit manual text input,
 * live keyboard capture ("Record"), and quick-pick chips.
 */
export function PressKeyField({
  value,
  error = false,
  recording,
  onRecordingChange,
  onChange,
}: {
  value: string;
  error?: boolean;
  recording: boolean;
  onRecordingChange: (on: boolean) => void;
  onChange: (next: string) => void;
}) {
  const [editingText, setEditingText] = useState(false);
  const [draft, setDraft] = useState(value);
  const boxRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!editingText) setDraft(value);
  }, [value, editingText]);

  useEffect(() => {
    if (editingText && !recording) {
      inputRef.current?.focus();
      inputRef.current?.select();
    }
  }, [editingText, recording]);

  useClickOutside(recording, [boxRef], () => onRecordingChange(false), { escape: false });

  useEffect(() => {
    if (!recording) return;
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopImmediatePropagation();
      const captured = eventToPlaywrightKey(e);
      if (captured === null) return;
      onChange(captured);
      onRecordingChange(false);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [recording, onChange, onRecordingChange]);

  const commitText = () => {
    const normalized = normalizePlaywrightKey(draft);
    setDraft(normalized);
    if (normalized !== value) onChange(normalized);
    setEditingText(false);
  };

  const showManualInput = !recording && (editingText || !value);

  return (
    <div className="ws-col ws-spacer">
      {recording ? (
        <>
          <div ref={boxRef} className="ws-key-box ws-key-box-recording" data-ws="press-key-box">
            <div className="ws-key-listening">
              <span className="ws-pulse" />
              <span className="ws-key-listening-text">Press a key or combo…</span>
            </div>
            <button
              type="button"
              className="ws-key-action ws-key-action-cancel"
              title="Stop recording"
              onClick={() => onRecordingChange(false)}
              data-ws="press-key-cancel"
            >
              <Icon name="stop" weight="fill" size={10} />
              <span>Cancel</span>
            </button>
          </div>
          <span className="ws-meta ws-key-rec-hint" data-ws="press-key-recording-hint">
            Click Cancel or outside to stop · <span className="ws-mono-sm">Escape</span> can be recorded
          </span>
        </>
      ) : showManualInput ? (
        <div
          ref={boxRef}
          className={`ws-key-box${editingText ? ' ws-key-box-editing' : ''}${error ? ' ws-key-box-invalid' : ''}`}
          data-ws="press-key-box"
        >
          <input
            ref={inputRef}
            className="ws-key-input"
            value={draft}
            placeholder="Enter, Escape, Control+/"
            aria-label="Key"
            data-ws="step-value"
            onChange={(e) => setDraft(e.target.value)}
            onBlur={commitText}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                e.stopPropagation();
                commitText();
              } else if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                setDraft(value);
                setEditingText(false);
              }
            }}
          />
          <button
            type="button"
            className="ws-key-action"
            title="Record key or combo"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              setEditingText(false);
              onRecordingChange(true);
            }}
            data-ws="press-key-record"
          >
            <Icon name="record" size={12} />
            <span>Record</span>
          </button>
        </div>
      ) : (
        <div
          ref={boxRef}
          className={`ws-key-box${error ? ' ws-key-box-invalid' : ''}`}
          data-ws="press-key-box"
        >
          <div
            role="button"
            tabIndex={0}
            className="ws-key-display"
            title="Click to edit key string manually"
            onClick={() => setEditingText(true)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                e.stopPropagation();
                setEditingText(true);
              }
            }}
            data-ws="press-key-display"
          >
            <KeyCaps value={value} size="md" />
          </div>
          <button
            type="button"
            className="ws-key-action"
            title="Record key or combo"
            onClick={() => onRecordingChange(true)}
            data-ws="press-key-record"
          >
            <Icon name="record" size={12} />
            <span>Record</span>
          </button>
        </div>
      )}
      <div className="ws-key-quick" data-ws="press-key-quick">
        <span className="ws-key-quick-label">Quick:</span>
        {QUICK_KEYS.map((q) => (
          <button
            key={q.value}
            type="button"
            className="ws-key-quick-chip"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              onRecordingChange(false);
              setEditingText(false);
              onChange(q.value);
            }}
            data-ws={`press-quick-${q.value}`}
          >
            {q.label}
          </button>
        ))}
      </div>
    </div>
  );
}
