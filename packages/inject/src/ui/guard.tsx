import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import type { GuardContextView } from '@webscoop/core/page';
import { useDrawerHost } from './context';
import { Tooltip } from './tooltip';
import { selectorDisplay } from './selector-chip';

/** The countdown switches to the warning tone below this much time left. */
export const WARN_UNDER_MS = 90_000;

const KIND_LABEL: Record<GuardContextView['kind'], string> = {
  login: 'Login required',
  captcha: 'Bot check',
  'zero-fields': 'Nothing found',
  'await-user': 'Your turn',
  'confirm-submit': 'confirm-submit',
};

const KIND_HINT: Record<GuardContextView['kind'], string> = {
  login: 'Log in in this window; the run resumes by itself.',
  captcha: 'Solve the check in this window; the run resumes by itself.',
  'zero-fields': 'Get past the interstitial in this window; the run resumes by itself.',
  'await-user': 'Do this in the browser; the run continues by itself once it is done.',
  'confirm-submit': 'Allow the agent to submit, or abort the run.',
};

/** The banner's headline: the step's label for an await-user step, else the guard kind. */
const headline = (context: GuardContextView) =>
  context.kind === 'confirm-submit'
    ? 'Allow the agent to submit?'
    : context.kind === 'await-user'
      ? (context.label ?? KIND_LABEL['await-user'])
      : KIND_LABEL[context.kind];

/** The step target as the selector chip writes it, keeping `#` and `.` so ids and classes read as selectors. */
function targetText(target: NonNullable<GuardContextView['target']>): string {
  const d = selectorDisplay({ ...target, stability: 'medium' });
  const main = target.strategy === 'id' ? `#${d.main}` : target.strategy === 'class' ? `.${d.main}` : d.main;
  return `${main}${d.quoted}`;
}

/** `HH:MM` local time. */
export function clockMinutes(ms: number): string {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/** The hint under the headline: an await-user step names its condition, a submit confirmation names the line and URL, else the kind's generic hint. */
export function hint(context: GuardContextView): string {
  if (context.cold) return 'webscoop sends no request to this site meanwhile; clear the check here to warm the recipe up.';
  if (context.kind === 'confirm-submit') {
    const line = context.label ?? context.reason;
    return line ? `${line} · ${context.url}` : context.url;
  }
  if (context.kind === 'await-user' && context.target && context.until) return `Continues when ${targetText(context.target)} ${context.until}.`;
  return KIND_HINT[context.kind];
}

/** `m:ss`, never negative. */
export function formatCountdown(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

/** Time left until `deadline`, re-rendered every second. */
export function Countdown({ deadline, now = Date.now }: { deadline: number; now?: () => number }) {
  const [, tick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(timer);
  }, []);
  const left = deadline - now();
  const warn = left < WARN_UNDER_MS;
  return (
    <Tooltip content="Time left before the run gives up">
      <span className={`ws-pill ws-countdown ${warn ? 'ws-tone-warn' : 'ws-tone-neutral'}`} data-ws="guard-countdown" data-tone={warn ? 'warn' : 'neutral'}>
        {formatCountdown(left)}
      </span>
    </Tooltip>
  );
}

/** Fixed bar across the top of the page, outside the sidebar, while the run waits on a guard. */
export function GuardBanner({
  context,
  onContinue,
  onAbort,
  now,
}: {
  context: GuardContextView;
  onContinue: () => void;
  onAbort: () => void;
  now?: () => number;
}) {
  const host = useDrawerHost();
  const banner = (
    <div id="ws-guard" data-ws="guard-banner" data-kind={context.kind} {...(context.cold ? { 'data-cold': 'true' } : {})} role="alert">
      <span className="ws-badge ws-tone-warn" data-ws="guard-kind">
        {context.kind === 'await-user' ? 'await-user' : context.kind === 'confirm-submit' ? 'confirm-submit' : KIND_LABEL[context.kind]}
      </span>
      <span className="ws-col ws-spacer ws-guard-text">
        <span className="ws-title ws-ellipsis" data-ws="guard-reason">
          {context.cold
            ? `Cold until ${clockMinutes(context.deadline)}`
            : context.kind === 'await-user' || context.kind === 'confirm-submit'
              ? headline(context)
              : `Page ${context.page}: ${context.reason}`}
        </span>
        <Tooltip content={hint(context)}>
          <span className="ws-meta ws-ellipsis" data-ws="guard-hint">
            {hint(context)}
          </span>
        </Tooltip>
      </span>
      <Countdown deadline={context.deadline} {...(now ? { now } : {})} />
      {context.cold ? null : (
        <Tooltip content="Stop the run">
          <button type="button" className="ws-btn ws-btn-ghost" onClick={onAbort} data-ws="guard-abort">
            Abort
          </button>
        </Tooltip>
      )}
      <Tooltip content={context.kind === 'confirm-submit' ? 'Allow the agent to submit' : 'Check again now'}>
        <button
          type="button"
          className="ws-btn ws-btn-primary"
          onClick={onContinue}
          data-ws="guard-continue"
        >
          {context.kind === 'confirm-submit' ? 'Allow' : 'Continue'}
        </button>
      </Tooltip>
    </div>
  );
  return host ? createPortal(banner, host) : banner;
}

/** Sidebar body while the run waits: what it is waiting for. */
export function GuardPanel({ context }: { context: GuardContextView }) {
  return (
    <section className="ws-card ws-col" data-ws="guard-panel">
      <span className="ws-caps">
        {context.cold
          ? `Cold until ${clockMinutes(context.deadline)}`
          : context.kind === 'await-user'
            ? 'Waiting for you'
            : context.kind === 'confirm-submit'
              ? 'Confirm submit'
              : 'Run paused'}
      </span>
      <span className="ws-title">{headline(context)}</span>
      <span className="ws-meta">{hint(context)}</span>
      <Tooltip content={context.url} mono>
        <span className="ws-mono-sm ws-ellipsis">
          {context.url}
        </span>
      </Tooltip>
    </section>
  );
}
