import type { ReactNode } from 'react';
import type { Mode, Toast as ToastData } from '../store';
import { useActions } from './context';
import { Icon } from './icons';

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
      <button type="button" className="ws-btn ws-btn-ghost" onClick={onEnd} title="End the recording session" data-ws="panel-end">
        <Icon name="sign-out" size={13} />
        End session
      </button>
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
  onTest,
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
  onTest: () => void;
  onSave: () => void;
  onShowBlocker?: () => void;
  savedName: string | null;
}) {
  const counts =
    captureCount > 0
      ? [plural(tableCount, 'table'), ...[plural(fieldCount, 'field'), plural(flowCount, 'flow'), plural(stepCount, 'step')].filter((c) => !c.startsWith('0 ')), plural(captureCount, 'capture')].join(' · ')
      : [tableCount === 0 ? 'No tables' : plural(tableCount, 'table'), plural(fieldCount, 'field'), plural(flowCount, 'flow'), plural(stepCount, 'step')].join(' · ');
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
        <button type="button" className="ws-btn" onClick={onTest} disabled={!canTest || blocker !== null} title={blocker ?? undefined} data-ws="footer-test">
          <Icon name="play" size={12} />
          Test run
        </button>
        <span className="ws-meta ws-ellipsis" title={counts} data-ws="footer-count">
          {counts}
        </span>
        {unmatched > 0 && (
          <span className="ws-meta ws-tone-warn-text" title="Required captures no request matched yet" data-ws="footer-unmatched">
            · {unmatched} unmatched
          </span>
        )}
        <span className="ws-spacer" />
        <span className="ws-row" style={{ gap: 5, flex: 'none' }}>
          {dirty && <span className="ws-dirty-dot" aria-hidden="true" />}
          <span className="ws-meta" data-ws="footer-status">
            {dirty ? 'Unsaved' : savedName ? `Saved ${savedName}` : ''}
          </span>
        </span>
        <button type="button" className="ws-btn ws-btn-primary" onClick={onSave} disabled={blocker !== null} title={blocker ?? undefined} data-ws="footer-save">
          Save <Kbd>Ctrl S</Kbd>
        </button>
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
