import type { WebExtApi } from './webext';

export type ToolbarVisualState =
  | 'idle'
  | 'configuring'
  | 'pending'
  | 'active-ro'
  | 'active-rw'
  | 'expired';

export interface ToolbarStateSpec {
  badgeText: string;
  badgeColor: string;
  badgeTextColor: string;
  iconPrefix: string;
  title: string;
}

/** Exact per-tab toolbar icon & badge specification matching `Webscoop Extension.dc.html` D1. */
export const TOOLBAR_STATE_SPECS: Record<ToolbarVisualState, ToolbarStateSpec> = {
  idle: {
    badgeText: '',
    badgeColor: '#3f424d',
    badgeTextColor: '#161826',
    iconPrefix: 'idle',
    title: 'webscoop — Click to share this tab (Alt+Shift+W)',
  },
  configuring: {
    badgeText: '',
    badgeColor: '#9184d9',
    badgeTextColor: '#161826',
    iconPrefix: 'configuring',
    title: 'webscoop — Configuring tab share',
  },
  pending: {
    badgeText: 'WAIT',
    badgeColor: '#e6c98f',
    badgeTextColor: '#161826',
    iconPrefix: 'pending',
    title: 'webscoop — Waiting for agent to claim token',
  },
  'active-ro': {
    badgeText: 'RO',
    badgeColor: '#85cad4',
    badgeTextColor: '#161826',
    iconPrefix: 'ro',
    title: 'webscoop — Active session (Read-only)',
  },
  'active-rw': {
    badgeText: 'RW',
    badgeColor: '#9fdcbc',
    badgeTextColor: '#161826',
    iconPrefix: 'rw',
    title: 'webscoop — Active session (Interactive)',
  },
  expired: {
    badgeText: 'EXP',
    badgeColor: '#f0a9a9',
    badgeTextColor: '#161826',
    iconPrefix: 'expired',
    title: 'webscoop — Token expired unused (rules saved)',
  },
};

export const RESTRICTED_POPUP_PATH = 'restricted/restricted.html';

/** True iff `rawUrl` is an `http:` or `https:` page where content scripts can be injected. */
export function isHttpUrl(rawUrl: string | undefined): boolean {
  if (!rawUrl) return false;
  try {
    const parsed = new URL(rawUrl);
    return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && parsed.origin !== 'null';
  } catch {
    return false;
  }
}

/**
 * Synchronize a tab's toolbar popup, icon, badge text/colors, and tooltip.
 * Non-`http(s)` tabs receive the `320px` restricted-page fallback popup (`B5c`);
 * `http(s)` tabs keep `popup: ""` so clicking toggles the in-page Shadow DOM sidebar.
 */
export async function syncTabAction(
  ext: WebExtApi | undefined,
  tabId: number,
  url: string | undefined,
  state: ToolbarVisualState,
): Promise<void> {
  if (!ext?.action) return;
  const restricted = !isHttpUrl(url);
  const spec = TOOLBAR_STATE_SPECS[restricted ? 'idle' : state];

  const tasks: Promise<unknown>[] = [];
  if (ext.action.setPopup) {
    tasks.push(
      Promise.resolve(
        ext.action.setPopup({
          tabId,
          popup: restricted ? RESTRICTED_POPUP_PATH : '',
        }),
      ).catch(() => {}),
    );
  }
  if (ext.action.setIcon) {
    tasks.push(
      Promise.resolve(
        ext.action.setIcon({
          tabId,
          path: {
            16: `icons/icon-${spec.iconPrefix}-16.png`,
            32: `icons/icon-${spec.iconPrefix}-32.png`,
          },
        }),
      ).catch(() => {}),
    );
  }
  if (ext.action.setBadgeText) {
    tasks.push(
      Promise.resolve(
        ext.action.setBadgeText({
          tabId,
          text: restricted ? '' : spec.badgeText,
        }),
      ).catch(() => {}),
    );
  }
  if (!restricted && spec.badgeText && ext.action.setBadgeBackgroundColor) {
    tasks.push(
      Promise.resolve(
        ext.action.setBadgeBackgroundColor({
          tabId,
          color: spec.badgeColor,
        }),
      ).catch(() => {}),
    );
  }
  if (!restricted && spec.badgeText && ext.action.setBadgeTextColor) {
    tasks.push(
      Promise.resolve(
        ext.action.setBadgeTextColor({
          tabId,
          color: spec.badgeTextColor,
        }),
      ).catch(() => {}),
    );
  }
  if (ext.action.setTitle) {
    tasks.push(
      Promise.resolve(
        ext.action.setTitle({
          tabId,
          title: restricted ? 'webscoop — Restricted browser page' : spec.title,
        }),
      ).catch(() => {}),
    );
  }
  await Promise.all(tasks);
}
