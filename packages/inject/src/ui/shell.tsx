import { useEffect, useRef, type ReactNode } from 'react';
import type { TestRunMode } from '@webscoop/core/page';
import type { Mode, Toast as ToastData } from '../store';
import { useActions } from './context';
import { Icon, Spinner } from './icons';
import { Tooltip } from './tooltip';

export const MODE_LABEL: Record<Mode, string> = {
  idle: 'Idle',
  picking: 'Picking',
  browsing: 'Browsing · recording',
  repick: 'Re-pick',
  guard: 'Paused',
  selected: 'Selected',
  items: 'Items found',
  editing: 'Editing',
  test: 'Test run',
};

export const MODE_TONE: Record<Mode, 'neutral' | 'accent' | 'ok' | 'warn'> = {
  idle: 'neutral',
  picking: 'accent',
  browsing: 'accent',
  repick: 'warn',
  guard: 'warn',
  selected: 'accent',
  items: 'ok',
  editing: 'accent',
  test: 'ok',
};

export function ModePill({ mode }: { mode: Mode }) {
  return (
    <span className={`ws-pill ws-tone-${MODE_TONE[mode]}`} data-ws="panel-mode" data-mode={mode}>
      {mode === 'selected' ? (
        <Icon name="check" weight="bold" size={10} />
      ) : mode === 'items' ? (
        <Icon name="rows" size={11} />
      ) : mode === 'editing' ? (
        <Icon name="pencil-simple" size={11} />
      ) : (
        <span className="ws-pill-dot" aria-hidden="true" />
      )}
      {MODE_LABEL[mode]}
    </span>
  );
}

export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="ws-kbd">{children}</kbd>;
}

export function PanelHeader({ mode, onEnd }: { mode: Mode; onEnd: () => void }) {
  return (
    <header className="ws-header">
      <span className="ws-logo">
        web<b>scoop</b>
      </span>
      <ModePill mode={mode} />
      <span className="ws-spacer" />
      <Tooltip content="End the recording session">
        <button type="button" className="ws-btn ws-btn-ghost" onClick={onEnd} data-ws="panel-end">
          <Icon name="sign-out" size={13} />
          End session
        </button>
      </Tooltip>
    </header>
  );
}

export function PanelShell({ header, footer, bar, children }: { header: ReactNode; footer: ReactNode; /** Fixed actions above the footer, such as the list setup's. */ bar?: ReactNode; children: ReactNode }) {
  return (
    <>
      {header}
      <div className="ws-body" data-ws="panel-body">
        {children}
      </div>
      {bar}
      {footer}
    </>
  );
}

export function PanelFooter({
  dirty,
  tableCount = 0,
  fieldCount = 0,
  flowCount = 0,
  stepCount = 0,
  captureCount = 0,
  unmatched = 0,
  canTest,
  blocker = null,
  testMode = 'quick',
  testMenuOpen = false,
  running = false,
  onTest,
  onToggleTestMenu,
  onSelectTestMode,
  onCloseTestMenu,
  onStop,
  onSave,
  onShowBlocker,
  savedName,
}: {
  dirty: boolean;
  tableCount?: number;
  fieldCount?: number;
  flowCount?: number;
  stepCount?: number;
  /** Captures of the draft; with any, the counts leave out zeros and name the captures. */
  captureCount?: number;
  /** Required captures nothing in the request log matches yet. */
  unmatched?: number;
  canTest: boolean;
  /** Why Save and Test run are disabled, such as sequence errors; null when they are not. */
  blocker?: string | null;
  testMode?: TestRunMode;
  testMenuOpen?: boolean;
  running?: boolean;
  onTest: (mode: TestRunMode) => void;
  onToggleTestMenu?: () => void;
  onSelectTestMode?: (mode: TestRunMode) => void;
  onCloseTestMenu?: () => void;
  onStop?: () => void;
  onSave: () => void;
  onShowBlocker?: () => void;
  savedName: string | null;
}) {
  const splitRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!testMenuOpen) return;
    const el = splitRef.current;
    if (!el) return;
    const root = el.getRootNode() as Document | ShadowRoot;
    const doc = el.ownerDocument;
    const win = doc.defaultView ?? window;
    const host = root instanceof ShadowRoot ? root.host : null;
    const targets: EventTarget[] = root === doc ? [win] : [root, win];
    const onPointerDown = (e: Event) => {
      const path = typeof e.composedPath === 'function' ? e.composedPath() : [];
      if (host && e.currentTarget !== root && path.includes(host)) return;
      if (path.includes(el) || (e.target instanceof Node && el.contains(e.target))) return;
      onCloseTestMenu?.();
    };
    const onKeyDown = (e: Event) => {
      if ((e as KeyboardEvent).key === 'Escape') {
        e.stopPropagation();
        onCloseTestMenu?.();
      }
    };
    for (const target of targets) {
      target.addEventListener('pointerdown', onPointerDown, true);
      target.addEventListener('keydown', onKeyDown, true);
    }
    return () => {
      for (const target of targets) {
        target.removeEventListener('pointerdown', onPointerDown, true);
        target.removeEventListener('keydown', onKeyDown, true);
      }
    };
  }, [testMenuOpen, onCloseTestMenu]);

  const counts =
    captureCount > 0
      ? [plural(tableCount, 'table'), ...[plural(fieldCount, 'field'), plural(flowCount, 'flow'), plural(stepCount, 'step')].filter((c) => !c.startsWith('0 ')), plural(captureCount, 'capture')].join(' · ')
      : [tableCount === 0 ? 'No tables' : plural(tableCount, 'table'), plural(fieldCount, 'field'), plural(flowCount, 'flow'), plural(stepCount, 'step')].join(' · ');
  const testDisabled = !canTest || blocker !== null;
  return (
    <>
      {blocker && (
        <div className="ws-footer-blocker" role="alert">
          <Icon name="warning-circle" size={13} />
          <span className="ws-spacer" data-ws="footer-blocker">
            {blocker}
          </span>
          {onShowBlocker && (
            <button type="button" className="ws-btn ws-btn-ghost ws-btn-sm ws-footer-show" onClick={onShowBlocker} data-ws="footer-show">
              Show
            </button>
          )}
        </div>
      )}
      <footer className="ws-footer">
        <div ref={splitRef} className="ws-split-wrap">
          {testMenuOpen && !running && (
            <div className="ws-test-menu" role="menu" aria-label="Test run modes" data-ws="footer-test-menu">
              <button
                type="button"
                role="menuitemradio"
                aria-checked={testMode === 'quick'}
                className={`ws-test-menu-item${testMode === 'quick' ? ' ws-test-menu-item-active' : ''}`}
                onClick={() => onSelectTestMode?.('quick')}
                data-ws="footer-test-mode-quick"
              >
                <Icon name="lightning" size={14} className="ws-test-menu-icon" />
                <span className="ws-test-menu-body">
                  <span className="ws-test-menu-head">
                    <span className="ws-test-menu-title">Quick extract</span>
                    <span className="ws-test-menu-badge ws-test-menu-badge-accent">Current page</span>
                    <span className="ws-spacer" />
                    {testMode === 'quick' && <Icon name="check" size={12} className="ws-test-menu-check" />}
                  </span>
                  <span className="ws-test-menu-desc">Extracts tables &amp; checks captures on the current page as-is. Skips flows and agent steps.</span>
                </span>
              </button>
              <button
                type="button"
                role="menuitemradio"
                aria-checked={testMode === 'full'}
                className={`ws-test-menu-item${testMode === 'full' ? ' ws-test-menu-item-active' : ''}`}
                onClick={() => onSelectTestMode?.('full')}
                data-ws="footer-test-mode-full"
              >
                <Icon name="play-circle" size={14} className="ws-test-menu-icon" />
                <span className="ws-test-menu-body">
                  <span className="ws-test-menu-head">
                    <span className="ws-test-menu-title">Full test run</span>
                    <span className="ws-test-menu-badge">Page 1</span>
                    <span className="ws-spacer" />
                    {testMode === 'full' && <Icon name="check" size={12} className="ws-test-menu-check" />}
                  </span>
                  <span className="ws-test-menu-desc">Navigates back to the start URL, runs all flows &amp; agent steps (page 1), then extracts results.</span>
                </span>
              </button>
            </div>
          )}
          {running ? (
            <div className="ws-split-btn ws-split-btn-running" data-ws="footer-running">
              <span className="ws-split-running-label">
                <Spinner size={12} />
                Running…
              </span>
              <button
                type="button"
                className="ws-split-stop"
                aria-label="Stop test run"
                onClick={onStop}
                data-ws="footer-stop"
              >
                <Icon name="stop" weight="fill" size={11} />
              </button>
            </div>
          ) : (
            <div className={`ws-split-btn${testMenuOpen ? ' ws-split-btn-open' : ''}${testDisabled ? ' ws-split-btn-disabled' : ''}`}>
              <Tooltip content={blocker ?? (testMode === 'quick' ? 'Quick extract — current page as-is' : 'Full test run — start URL, flows & page 1')} tone={blocker ? 'danger' : 'default'}>
                <button
                  type="button"
                  className="ws-split-main"
                  onClick={() => onTest(testMode)}
                  disabled={testDisabled}
                  data-ws="footer-test"
                >
                  <Icon name="play" size={11.5} className="ws-split-play-icon" />
                  Test
                </button>
              </Tooltip>
              <button
                type="button"
                className="ws-split-caret"
                aria-label="Choose test run mode"
                aria-haspopup="menu"
                aria-expanded={testMenuOpen}
                disabled={testDisabled}
                onClick={onToggleTestMenu}
                data-ws="footer-test-caret"
              >
                <Icon name={testMenuOpen ? 'caret-up' : 'caret-down'} size={10} />
              </button>
            </div>
          )}
        </div>
        <Tooltip content={counts}>
          <span className="ws-meta ws-ellipsis" data-ws="footer-count">
            {counts}
          </span>
        </Tooltip>
        {unmatched > 0 && (
          <Tooltip content="Required captures no request matched yet">
            <span className="ws-meta ws-tone-warn-text" data-ws="footer-unmatched">
              · {unmatched} unmatched
            </span>
          </Tooltip>
        )}
        <span className="ws-spacer" />
        <span className="ws-row" style={{ gap: 5, flex: '0 1 auto', minWidth: 0 }}>
          {dirty && <span className="ws-dirty-dot" aria-hidden="true" />}
          <Tooltip content={!dirty && savedName ? `Saved ${savedName}` : undefined}>
            <span className="ws-meta ws-ellipsis" data-ws="footer-status">
              {dirty ? 'Unsaved' : savedName ? `Saved ${savedName}` : ''}
            </span>
          </Tooltip>
        </span>
        <Tooltip content={blocker ?? undefined} tone={blocker ? 'danger' : 'default'}>
          <button type="button" className="ws-btn ws-btn-primary" style={{ flex: 'none' }} onClick={onSave} disabled={blocker !== null} data-ws="footer-save">
            Save <Kbd>Ctrl S</Kbd>
          </button>
        </Tooltip>
      </footer>
    </>
  );
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

export function Toast({ toast }: { toast: ToastData }) {
  const actions = useActions();
  return (
    <div className={`ws-toast ws-toast-${toast.tone}`} role="status" data-ws="panel-toast" data-tone={toast.tone}>
      <span style={{ flex: 1, whiteSpace: 'pre-wrap' }}>{toast.text}</span>
      <button type="button" className="ws-btn ws-btn-ghost ws-btn-sm" onClick={() => actions.dismissToast(toast.id)} aria-label="Dismiss">
        <Icon name="x" size={11} />
      </button>
    </div>
  );
}

export function ToastStack({ toasts }: { toasts: ToastData[] }) {
  if (toasts.length === 0) return null;
  return (
    <div className="ws-toasts">
      {toasts.map((t) => (
        <Toast key={t.id} toast={t} />
      ))}
    </div>
  );
}
