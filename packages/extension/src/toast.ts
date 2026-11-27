import { formatCountdown, maskToken } from './dom-helpers';
import { createIcon } from './icons';

const DEFAULT_TOAST_DURATION_MS = 4_000;

/**
 * Post-copy top-right confirmation toast (`C4a`) rendered inside `<webscoop-ext-toast>`.
 * Auto-dismisses after 4 seconds while offering an `Open` button to re-open the sidebar.
 */
export class ExtensionToast {
  private dismissTimer: ReturnType<typeof setTimeout> | null = null;
  private tickTimer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly doc: Document,
    private readonly root: HTMLElement,
  ) {}

  showCopied(opts: {
    token: string;
    claimExpiresAt: number;
    onOpen: () => void;
    durationMs?: number;
  }): void {
    this.hide();
    const durationMs = opts.durationMs ?? DEFAULT_TOAST_DURATION_MS;
    const shownAt = Date.now();

    const card = this.doc.createElement('div');
    card.className = 'ws-toast-card';
    card.dataset.ws = 'copied-toast';

    const body = this.doc.createElement('div');
    body.className = 'ws-toast-body';

    const icon = createIcon(this.doc, 'check-circle', 16, '#9fdcbc');

    const textCol = this.doc.createElement('div');
    textCol.style.flex = '1';
    textCol.style.minWidth = '0';
    textCol.style.display = 'flex';
    textCol.style.flexDirection = 'column';
    textCol.style.gap = '1px';

    const title = this.doc.createElement('span');
    title.className = 'ws-toast-title';
    title.append(this.doc.createTextNode('Token '));
    const tokSpan = this.doc.createElement('span');
    tokSpan.className = 'ws-mono';
    tokSpan.style.color = '#d2cefd';
    tokSpan.textContent = maskToken(opts.token);
    title.append(tokSpan, this.doc.createTextNode(' copied'));

    const sub = this.doc.createElement('span');
    sub.className = 'ws-toast-sub';
    sub.textContent = `Waiting for agent · ${formatCountdown(opts.claimExpiresAt - Date.now())}`;

    textCol.append(title, sub);

    const openBtn = this.doc.createElement('button');
    openBtn.type = 'button';
    openBtn.className = 'ws-toast-open';
    openBtn.dataset.ws = 'toast-open';
    openBtn.textContent = 'Open';
    openBtn.addEventListener('click', () => {
      this.hide();
      opts.onOpen();
    });

    body.append(icon, textCol, openBtn);

    const bar = this.doc.createElement('div');
    bar.className = 'ws-toast-bar';
    const fill = this.doc.createElement('div');
    fill.className = 'ws-toast-bar-fill';
    fill.style.width = '100%';
    bar.appendChild(fill);

    card.append(body, bar);
    this.root.replaceChildren(card);

    this.tickTimer = setInterval(() => {
      sub.textContent = `Waiting for agent · ${formatCountdown(opts.claimExpiresAt - Date.now())}`;
      const pct = Math.max(0, 100 - ((Date.now() - shownAt) / durationMs) * 100);
      fill.style.width = `${pct.toFixed(1)}%`;
    }, 200);

    this.dismissTimer = setTimeout(() => {
      this.hide();
    }, durationMs);
  }

  hide(): void {
    if (this.dismissTimer !== null) {
      clearTimeout(this.dismissTimer);
      this.dismissTimer = null;
    }
    if (this.tickTimer !== null) {
      clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
    this.root.replaceChildren();
  }

  dispose(): void {
    this.hide();
  }
}
