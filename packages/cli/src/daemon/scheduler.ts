import type { CooldownSettings, DaemonConcurrency } from '../config';
import type { SharedBrowserHandle } from '../context';
import type { ColdGuard, CooldownEntry, CooldownStore } from '../cooldown';
import { ColdTab, type ColdTabSource } from './cold-tab';
import type { BrowserStatus, TabSummary } from './protocol';
import type { InteractiveSession, Outline } from '@webscoop/core';

export interface InteractiveTab {
  tabId: string;
  label?: string;
  profile: string;
  profileDir: string;
  session: InteractiveSession;
  visual: boolean;
  isPopup: boolean;
  openerTabId?: string;
  lastOutline: Outline | null;
  outlineUrl: string | null;
  history: string[];
  lastActiveAt: number;
  lock: Promise<unknown>;
  title?: string;
}

export function runWithTabLock<T>(tab: InteractiveTab, fn: () => Promise<T>): Promise<T> {
  const previous = tab.lock;
  let release: () => void;
  tab.lock = new Promise<void>((resolve) => {
    release = resolve;
  });
  return previous
    .catch(() => {})
    .then(async () => {
      tab.lastActiveAt = Date.now();
      return await fn();
    })
    .finally(() => {
      release();
    });
}

/** Cold state a job's recipe is checked against; unset when cooldowns are off. */
export interface JobCooldown {
  store: CooldownStore;
  settings: CooldownSettings;
  /** `--ignore-cooldown`: run even while the recipe is cold. */
  ignore: boolean;
}

/** A job's end that makes its recipe cold: the wall, and the tab it left open. */
export interface ColdTrigger {
  guard: ColdGuard;
  tab: ColdTabSource | null;
}

/** A browser the daemon launched for a profile, holding the profile lock. */
export interface LaunchedBrowser {
  handle: SharedBrowserHandle;
  /** Main process id, when found. */
  pid: number | null;
  /** Release the profile lock. */
  release(): void;
}

/** What the scheduler needs from a job. */
export interface Job {
  readonly runId: string;
  readonly recipe: string;
  /** Target hostname for `daemon.concurrency.hosts` caps, when known. */
  readonly host?: string;
  readonly profile: string;
  readonly profileDir: string;
  /** Canonical launch settings; a job runs only in a browser launched with the same key. */
  readonly key: string;
  /** `daemon.concurrency` and `daemon.idleMs` of the job's config, used when it launches the browser. */
  readonly concurrency: DaemonConcurrency;
  readonly idleMs: number;
  /** Give up when the job has not started within this many milliseconds. */
  readonly queueTimeoutMs?: number;
  /** Launch the profile's browser; waits for the profile lock until the signal aborts. */
  launch(signal: AbortSignal): Promise<LaunchedBrowser>;
  /** Run in the browser; resolves with the exit code. */
  execute(ctx: { browser: SharedBrowserHandle; attention: AttentionGate }): Promise<number>;
  /** The job waits behind `ahead` jobs. */
  queued(ahead: number): void;
  /** The job left the queue and has its browser. */
  started(): void;
  /** The job ended; `message` explains an end the job did not report itself. */
  finish(code: number, message?: string): void;
  /** Stop a running job. */
  interrupt(message?: string): void;
  /** The browser this job ran in last closed. */
  browserClosed(pid: number | null): Promise<void>;
  /** Cold state of the job's recipe; unset when cooldowns are off. */
  readonly cooldown?: JobCooldown;
  /** End the job unstarted: its recipe is cold. `first` for the first refusal of the cold period. */
  refuseCold?(entry: CooldownEntry, first: boolean): void;
  /** After `execute`: the wall that makes the recipe cold, or null. */
  coldTrigger?(): ColdTrigger | null;
  /** After `execute`: whether the job ended because its recipe went cold. */
  endedCold?(): boolean;
  /** The recipe went cold while the job runs: end its wait for attention, and a later guard, with `cold`. */
  goneCold?(entry: CooldownEntry): void;
  /** After `execute` and any cold fan-out: release attention the job held back. */
  afterRun?(): void;
}

type JobState = 'queued' | 'launching' | 'running';

interface Entry {
  job: Job;
  state: JobState;
  timer?: NodeJS.Timeout;
  /** Set when the job was cancelled before it started. */
  cancelled?: string;
}

/** The user's attention in one browser: one run at a time, in request order. */
export class AttentionGate {
  private current: string | null = null;
  private readonly waiters: { runId: string; grant: () => void }[] = [];

  /** Run id holding attention. */
  get holder(): string | null {
    return this.current;
  }

  /** Wait for attention; `waited` is true when another run held it first. Rejects when the signal aborts. */
  acquire(runId: string, signal?: AbortSignal): Promise<{ waited: boolean; release: () => void }> {
    let released = false;
    const lease = (waited: boolean) => ({
      waited,
      release: () => {
        if (released) return;
        released = true;
        if (this.current !== runId) return;
        const next = this.waiters.shift();
        this.current = next?.runId ?? null;
        next?.grant();
      },
    });
    if (this.current === null) {
      this.current = runId;
      return Promise.resolve(lease(false));
    }
    return new Promise((resolve, reject) => {
      if (signal?.aborted) return reject(new Error('aborted'));
      const waiter = {
        runId,
        grant: () => {
          signal?.removeEventListener('abort', onAbort);
          resolve(lease(true));
        },
      };
      const onAbort = () => {
        const at = this.waiters.indexOf(waiter);
        if (at !== -1) this.waiters.splice(at, 1);
        reject(new Error('aborted'));
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      this.waiters.push(waiter);
    });
  }
}

/** One profile: its browser, its running and queued jobs, and its attention. */
class Slot {
  browser: LaunchedBrowser | null = null;
  launching: Promise<LaunchedBrowser> | null = null;
  launchAbort: AbortController | null = null;
  closing: Promise<void> | null = null;
  key: string | null = null;
  concurrency: DaemonConcurrency = { total: 1, recipes: {}, hosts: {} };
  idleMs = 0;
  readonly running = new Map<string, Entry>();
  readonly queue: Entry[] = [];
  idleTimer: NodeJS.Timeout | undefined;
  pauseTimer: NodeJS.Timeout | undefined;
  pausedUntil = 0;
  lastJob: Job | null = null;
  readonly attention = new AttentionGate();
  /** Walled tabs of cold recipes, by recipe; they keep the browser open but take no job slot. */
  readonly coldTabs = new Map<string, ColdTab>();
  /** Interactive tabs controlled by external agents. */
  readonly interactiveTabs = new Map<string, InteractiveTab>();

  constructor(
    readonly profile: string,
    readonly profileDir: string,
  ) {}

  get busy(): boolean {
    return this.running.size > 0 || this.queue.length > 0;
  }

  /** Busy, or holding a cold tab or interactive tab: the browser must stay open. */
  get held(): boolean {
    return this.busy || this.coldTabs.size > 0 || this.interactiveTabs.size > 0;
  }

  get open(): boolean {
    return this.browser !== null || this.launching !== null || this.closing !== null;
  }
}

export interface SchedulerOptions {
  /** Called when no browser is open and no job is left. */
  onEmpty?: () => void;
  /** Clock, injectable for tests. */
  now?: () => number;
  /** How long new launches on a profile wait after an exclusive command took its browser. Default 5000. */
  releasePauseMs?: number;
  /** Replaces every job's `daemon.idleMs`. */
  idleMs?: number;
  /** Interval between re-checks of a cold tab. Default 1000. */
  coldPollMs?: number;
  /** Idle tab timeout in ms. Default 1800000 (30 min). */
  idleTabTimeoutMs?: number;
}

/**
 * Per-profile browsers and queues: each browser runs at most its total
 * of jobs and its cap per recipe, starting the oldest job under its recipe's
 * cap; a job with other launch settings waits until the browser is idle,
 * which is then relaunched, and holds every later job back.
 */
export class Scheduler {
  private readonly slots = new Map<string, Slot>();
  private readonly now: () => number;
  private nextTabNumber = 0;
  readonly idleTabTimeoutMs: number;
  private reaperTimer: NodeJS.Timeout | undefined;

  constructor(private readonly opts: SchedulerOptions = {}) {
    this.now = opts.now ?? Date.now;
    this.idleTabTimeoutMs = opts.idleTabTimeoutMs ?? 1_800_000;
    this.reaperTimer = setInterval(() => void this.reapIdleTabs(), Math.min(this.idleTabTimeoutMs, 60_000));
    this.reaperTimer.unref?.();
  }

  /** No browser open and no job. */
  get empty(): boolean {
    return [...this.slots.values()].every((s) => !s.open && !s.held);
  }

  submit(job: Job): void {
    if (this.refuseIfCold(job)) return;
    let slot = this.slots.get(job.profileDir);
    if (!slot) {
      slot = new Slot(job.profile, job.profileDir);
      this.slots.set(job.profileDir, slot);
    }
    const entry: Entry = { job, state: 'queued' };
    slot.queue.push(entry);
    if (job.queueTimeoutMs !== undefined) {
      const target = slot;
      entry.timer = setTimeout(() => this.timeOut(target, entry), job.queueTimeoutMs);
      entry.timer.unref?.();
    }
    this.pump(slot);
    if (entry.state === 'queued') job.queued(slot.running.size + slot.queue.indexOf(entry));
  }

  /** Cancel a job, queued or running. False when no such job. */
  cancel(runId: string, message?: string): boolean {
    for (const slot of this.slots.values()) {
      const at = slot.queue.findIndex((e) => e.job.runId === runId);
      if (at !== -1) {
        const [entry] = slot.queue.splice(at, 1);
        this.drop(slot, entry!, message ?? 'cancelled while waiting in the queue');
        return true;
      }
      const entry = slot.running.get(runId);
      if (entry) {
        if (entry.state === 'launching') this.dropLaunching(slot, entry, message ?? 'cancelled while waiting for the browser');
        else entry.job.interrupt(message);
        return true;
      }
    }
    return false;
  }

  /** Whether a job is known. */
  has(runId: string): boolean {
    return [...this.slots.values()].some((s) => s.running.has(runId) || s.queue.some((e) => e.job.runId === runId));
  }

  /** Run ids holding attention, with their recipes. */
  attentionHolders(): { runId: string; recipe: string }[] {
    const out: { runId: string; recipe: string }[] = [];
    for (const slot of this.slots.values()) {
      const holder = slot.attention.holder;
      if (holder) out.push({ runId: holder, recipe: slot.running.get(holder)?.job.recipe ?? '' });
    }
    return out;
  }

  status(): BrowserStatus[] {
    return [...this.slots.values()]
      .filter((s) => s.open || s.busy || s.interactiveTabs.size > 0)
      .map((s) => ({
        profile: s.profile,
        profileDir: s.profileDir,
        pid: s.browser?.pid ?? null,
        running: [...s.running.values()].filter((e) => e.state === 'running').map((e) => ({ runId: e.job.runId, recipe: e.job.recipe })),
        queued: [...[...s.running.values()].filter((e) => e.state !== 'running'), ...s.queue].map((e) => ({ runId: e.job.runId, recipe: e.job.recipe })),
        attention: s.attention.holder,
        tabs: [...s.interactiveTabs.values()].map((t) => ({
          tabId: t.tabId,
          profile: t.profile,
          url: t.outlineUrl ?? '',
          title: t.title ?? '',
          isPopup: t.isPopup,
          openerTabId: t.openerTabId,
        })),
      }));
  }

  /** Jobs on a profile's browser: running and queued, and whether a browser is open. */
  usage(profileDir: string): { profile: string | null; running: number; queued: number; open: boolean; tabs?: number } {
    const slot = this.slots.get(profileDir);
    if (!slot) return { profile: null, running: 0, queued: 0, open: false };
    const running = [...slot.running.values()].filter((e) => e.state === 'running').length;
    return {
      profile: slot.profile,
      running,
      queued: slot.running.size - running + slot.queue.length,
      open: slot.open || slot.busy,
      ...(slot.interactiveTabs.size > 0 ? { tabs: slot.interactiveTabs.size } : {}),
    };
  }

  getOrCreateSlot(profileDir: string, profile = 'default'): Slot {
    let slot = this.slots.get(profileDir);
    if (!slot) {
      slot = new Slot(profile, profileDir);
      this.slots.set(profileDir, slot);
    }
    return slot;
  }

  /**
   * Give a profile to an exclusive command: cancel its jobs with the message,
   * close its browser, and hold new launches back for a moment, so the
   * command takes the profile lock first.
   */
  async release(profileDir: string, message: string): Promise<void> {
    const slot = this.slots.get(profileDir);
    if (!slot) return;
    slot.pausedUntil = this.now() + (this.opts.releasePauseMs ?? 5000);
    for (const entry of slot.queue.splice(0)) this.drop(slot, entry, message);
    for (const entry of [...slot.running.values()]) {
      if (entry.state === 'launching') this.dropLaunching(slot, entry, message);
      else entry.job.interrupt(message);
    }
    for (const tab of [...slot.interactiveTabs.values()]) {
      await tab.session.close().catch(() => {});
    }
    slot.interactiveTabs.clear();
    await this.settled(slot);
    await this.closeBrowser(slot);
    this.schedulePump(slot);
  }

  /** Stop: cancel every job (with `force`) or let them finish, then close every browser. */
  async stop(force: boolean, message = 'stopped by `webscoop daemon stop --force`'): Promise<void> {
    clearInterval(this.reaperTimer);
    if (force) {
      for (const slot of this.slots.values()) {
        for (const entry of slot.queue.splice(0)) this.drop(slot, entry, message);
        for (const entry of [...slot.running.values()]) {
          if (entry.state === 'launching') this.dropLaunching(slot, entry, message);
          else entry.job.interrupt(message);
        }
      }
    }
    await Promise.all([...this.slots.values()].map((slot) => this.settled(slot)));
    await Promise.all([...this.slots.values()].map((slot) => this.closeBrowser(slot)));
  }

  /** Wait until a slot has no job. */
  private settled(slot: Slot): Promise<void> {
    return new Promise((resolve) => {
      const check = () => (slot.busy ? setTimeout(check, 20) : resolve());
      check();
    });
  }

  private drop(slot: Slot, entry: Entry, message: string): void {
    clearTimeout(entry.timer);
    entry.job.finish(1, message);
    this.afterJob(slot);
  }

  private dropLaunching(slot: Slot, entry: Entry, message: string): void {
    entry.cancelled = message;
    clearTimeout(entry.timer);
    // The launch goes on for the other jobs waiting on it; alone, it is abandoned.
    const waiting = [...slot.running.values()].filter((e) => e.state === 'launching' && !e.cancelled);
    if (waiting.length === 0) slot.launchAbort?.abort();
  }

  private timeOut(slot: Slot, entry: Entry): void {
    if (entry.state === 'running') return;
    const ahead = entry.state === 'queued' ? slot.running.size + slot.queue.indexOf(entry) : 0;
    const message = `gave up after ${entry.job.queueTimeoutMs} ms waiting for profile "${slot.profile}" (${ahead} job${ahead === 1 ? '' : 's'} ahead${entry.state === 'launching' ? ', waiting for its browser' : ''})`;
    if (entry.state === 'queued') {
      slot.queue.splice(slot.queue.indexOf(entry), 1);
      this.drop(slot, entry, message);
    } else {
      this.dropLaunching(slot, entry, message);
    }
  }

  private schedulePump(slot: Slot): void {
    const wait = slot.pausedUntil - this.now();
    clearTimeout(slot.pauseTimer);
    if (wait > 0) {
      slot.pauseTimer = setTimeout(() => this.pump(slot), wait);
      slot.pauseTimer.unref?.();
    } else {
      this.pump(slot);
    }
  }

  private pump(slot: Slot): void {
    if (slot.closing) return;
    while (slot.queue.length > 0) {
      if (this.now() < slot.pausedUntil) {
        this.schedulePump(slot);
        return;
      }
      const live = slot.browser !== null || slot.launching !== null;
      const limits = live ? slot.concurrency : slot.queue[0]!.job.concurrency;
      if (slot.running.size >= limits.total) return;
      const next = this.nextEntry(slot, live, limits);
      if (next === 'barrier') {
        // Other launch settings: wait for the browser to be idle, then relaunch.
        if (slot.queue[0]!.job.key !== slot.key) {
          if (slot.running.size === 0 && slot.browser) void this.closeBrowser(slot).then(() => this.pump(slot));
        }
        return;
      }
      if (!next) return;
      slot.queue.splice(slot.queue.indexOf(next), 1);
      if (this.refuseIfCold(next.job)) {
        clearTimeout(next.timer);
        continue;
      }
      void this.start(slot, next);
    }
  }

  /** The oldest queued job whose recipe and host are under their caps, or 'barrier' when a job with other launch settings comes first. */
  private nextEntry(slot: Slot, live: boolean, limits: DaemonConcurrency): Entry | 'barrier' | undefined {
    const counts = new Map<string, number>();
    const hostCounts = new Map<string, number>();
    const hosts = limits.hosts;
    for (const e of slot.running.values()) {
      counts.set(e.job.recipe, (counts.get(e.job.recipe) ?? 0) + 1);
      const matched = matchHostRule(e.job.host, hosts);
      if (matched) hostCounts.set(matched.key, (hostCounts.get(matched.key) ?? 0) + 1);
    }
    for (const entry of slot.queue) {
      if (live && entry.job.key !== slot.key) return 'barrier';
      const cap = limits.recipes[entry.job.recipe] ?? limits.perRecipe ?? Infinity;
      if ((counts.get(entry.job.recipe) ?? 0) >= cap) continue;
      const matched = matchHostRule(entry.job.host, hosts);
      if (matched && (hostCounts.get(matched.key) ?? 0) >= matched.cap) continue;
      return entry;
    }
    return undefined;
  }

  private async start(slot: Slot, entry: Entry): Promise<void> {
    const { job } = entry;
    entry.state = 'launching';
    slot.running.set(job.runId, entry);
    clearTimeout(slot.idleTimer);
    if (!slot.browser && !slot.launching) {
      slot.key = job.key;
      slot.concurrency = job.concurrency;
      slot.idleMs = this.opts.idleMs ?? job.idleMs;
      const abort = new AbortController();
      slot.launchAbort = abort;
      slot.launching = job
        .launch(abort.signal)
        .then((launched) => {
          slot.browser = launched;
          slot.lastJob = job;
          launched.handle.onClosed(() => void this.browserGone(slot, launched));
          return launched;
        })
        .finally(() => {
          slot.launching = null;
          slot.launchAbort = null;
        });
    }
    let launched: LaunchedBrowser;
    try {
      launched = slot.browser ?? (await slot.launching!);
    } catch (error) {
      slot.running.delete(job.runId);
      clearTimeout(entry.timer);
      job.finish(1, entry.cancelled ?? (error instanceof Error ? error.message : String(error)));
      this.afterJob(slot);
      return;
    }
    if (entry.cancelled) {
      slot.running.delete(job.runId);
      job.finish(1, entry.cancelled);
      this.afterJob(slot);
      return;
    }
    clearTimeout(entry.timer);
    entry.state = 'running';
    job.started();
    let code: number;
    let message: string | undefined;
    try {
      code = await job.execute({ browser: launched.handle, attention: slot.attention });
    } catch (error) {
      code = 1;
      message = error instanceof Error ? error.message : String(error);
    }
    slot.running.delete(job.runId);
    slot.lastJob = job;
    try {
      this.coolDown(slot, job);
    } catch (error) {
      message = `could not update the recipe's cooldown: ${error instanceof Error ? error.message : String(error)}`;
    }
    job.afterRun?.();
    // With no idle time the browser closes before the job reports its end, so its hooks come first.
    if (!slot.held && slot.idleMs <= 0) await this.closeBrowser(slot);
    job.finish(code, message);
    this.afterJob(slot);
  }

  /**
   * Refuse a job whose recipe is cold, unless it ignores cooldowns. The first
   * refusal of a cold period notifies and brings the cold tab to the front.
   */
  private refuseIfCold(job: Job): boolean {
    const cd = job.cooldown;
    if (!cd || cd.ignore || !job.refuseCold) return false;
    const now = this.now();
    const entry = cd.store.cold(job.recipe, now);
    if (!entry) return false;
    const first = cd.store.markNotified(job.recipe, now);
    if (first) void this.coldTabOf(job.recipe)?.focus();
    job.refuseCold(entry, first);
    return true;
  }

  private coldTabOf(recipe: string): ColdTab | undefined {
    for (const slot of this.slots.values()) {
      const tab = slot.coldTabs.get(recipe);
      if (tab) return tab;
    }
    return undefined;
  }

  /** Close the recipe's cold tab, wherever it is. */
  disposeColdTab(recipe: string): Promise<void> {
    return Promise.all([...this.slots.values()].map((slot) => slot.coldTabs.get(recipe)?.dispose())).then(() => {});
  }

  /**
   * After a job ran: a cold trigger makes the recipe cold, ends its queued
   * jobs and its waits for attention, and keeps the walled tab; any other
   * end, except one caused by the recipe being cold, resets the recipe.
   */
  private coolDown(slot: Slot, job: Job): void {
    const cd = job.cooldown;
    if (!cd) return;
    const trigger = job.coldTrigger?.() ?? null;
    if (!trigger) {
      if (job.endedCold?.()) return;
      cd.store.reset(job.recipe);
      void this.disposeColdTab(job.recipe);
      return;
    }
    const now = this.now();
    const entry = cd.store.goCold(job.recipe, trigger.guard, cd.settings, now);
    for (const other of this.slots.values()) {
      for (const queued of other.queue.filter((e) => e.job.recipe === job.recipe)) {
        if (queued.job.cooldown?.ignore) continue;
        other.queue.splice(other.queue.indexOf(queued), 1);
        clearTimeout(queued.timer);
        if (!this.refuseIfCold(queued.job)) queued.job.finish(1, `the recipe ${job.recipe} went cold`);
      }
      for (const running of other.running.values()) if (running.job.recipe === job.recipe) running.job.goneCold?.(entry);
    }
    void this.disposeColdTab(job.recipe);
    if (trigger.tab) this.keepColdTab(slot, job.recipe, trigger.tab, entry, cd.store);
  }

  private keepColdTab(slot: Slot, recipe: string, source: ColdTabSource, entry: CooldownEntry, store: CooldownStore): void {
    const tab: ColdTab = new ColdTab(source, {
      entry,
      now: this.now,
      ...(this.opts.coldPollMs !== undefined ? { pollMs: this.opts.coldPollMs } : {}),
      onEnd: (end) => {
        if (slot.coldTabs.get(recipe) === tab) slot.coldTabs.delete(recipe);
        // The user solved the wall: the recipe warms up, keeping its streak.
        if (end === 'cleared') store.warm(recipe, this.now());
        if (!slot.closing) this.afterJob(slot);
      },
    });
    slot.coldTabs.set(recipe, tab);
  }

  private afterJob(slot: Slot): void {
    this.pump(slot);
    if (slot.held) return;
    clearTimeout(slot.idleTimer);
    if (slot.browser) {
      if (slot.idleMs <= 0) {
        void this.closeBrowser(slot);
      } else {
        slot.idleTimer = setTimeout(() => void this.closeBrowser(slot), slot.idleMs);
        slot.idleTimer.unref?.();
      }
    } else {
      this.checkEmpty();
    }
  }

  private async closeBrowser(slot: Slot): Promise<void> {
    if (slot.closing) return slot.closing;
    const launched = slot.browser;
    if (!launched) {
      this.checkEmpty();
      return;
    }
    clearTimeout(slot.idleTimer);
    slot.closing = (async () => {
      await Promise.all([...slot.coldTabs.values()].map((tab) => tab.dispose()));
      await Promise.all([...slot.interactiveTabs.values()].map((tab) => tab.session.close().catch(() => {})));
      slot.interactiveTabs.clear();
      slot.browser = null;
      slot.key = null;
      await launched.handle.close().catch(() => {});
      launched.release();
      await slot.lastJob?.browserClosed(launched.pid).catch(() => {});
    })();
    try {
      await slot.closing;
    } finally {
      slot.closing = null;
    }
    this.pump(slot);
    this.checkEmpty();
  }

  registerInteractiveTab(
    slot: Slot,
    session: InteractiveSession,
    opts: {
      visual?: boolean;
      isPopup?: boolean;
      openerTabId?: string;
      url?: string;
      title?: string;
      label?: string;
    } = {},
  ): InteractiveTab {
    const tabId = `tab_${++this.nextTabNumber}`;
    const tab: InteractiveTab = {
      tabId,
      ...(opts.label ? { label: opts.label } : {}),
      profile: slot.profile,
      profileDir: slot.profileDir,
      session,
      visual: opts.visual ?? true,
      isPopup: opts.isPopup ?? false,
      openerTabId: opts.openerTabId,
      lastOutline: null,
      outlineUrl: opts.url ?? null,
      history: opts.url ? [opts.url] : [],
      lastActiveAt: this.now(),
      lock: Promise.resolve(),
      title: opts.title ?? '',
    };
    slot.interactiveTabs.set(tabId, tab);

    session.onPopup((popupSession) => {
      void (async () => {
        const pUrl = await popupSession.url().catch(() => '');
        const pTitle = await popupSession.title().catch(() => '');
        this.registerInteractiveTab(slot, popupSession as InteractiveSession, {
          visual: tab.visual,
          isPopup: true,
          openerTabId: tabId,
          url: pUrl,
          title: pTitle,
        });
      })();
    });

    session.onClosed(() => {
      if (slot.interactiveTabs.get(tabId) === tab) {
        slot.interactiveTabs.delete(tabId);
        if (!slot.closing) this.afterJob(slot);
      }
    });

    return tab;
  }

  async openInteractiveTab(
    profileDir: string,
    profile: string,
    launcher: (signal: AbortSignal) => Promise<LaunchedBrowser>,
    opts: {
      url?: string;
      label?: string;
      visual?: boolean;
      humanize?: boolean;
      timeoutMs?: number;
    } = {},
  ): Promise<InteractiveTab> {
    let slot = this.slots.get(profileDir);
    if (!slot) {
      slot = new Slot(profile, profileDir);
      this.slots.set(profileDir, slot);
    }
    clearTimeout(slot.idleTimer);
    if (!slot.browser && !slot.launching) {
      const abort = new AbortController();
      slot.launchAbort = abort;
      slot.launching = launcher(abort.signal)
        .then((launched) => {
          slot!.browser = launched;
          launched.handle.onClosed(() => void this.browserGone(slot!, launched));
          return launched;
        })
        .finally(() => {
          slot!.launching = null;
          slot!.launchAbort = null;
        });
    }
    const launched = slot.browser ?? (await slot.launching!);
    const session = (await launched.handle.newSession({
      humanize: opts.humanize,
    })) as InteractiveSession;

    let title: string;
    let currentUrl: string;
    if (opts.url) {
      const info = await session.goto(opts.url, { timeoutMs: opts.timeoutMs ?? 30_000 });
      title = info.title;
      currentUrl = info.url;
    } else {
      title = await session.title().catch(() => '');
      currentUrl = await session.url().catch(() => '');
    }

    const tab = this.registerInteractiveTab(slot, session, {
      visual: opts.visual,
      url: currentUrl,
      title,
      label: opts.label,
    });
    return tab;
  }

  getTab(tabIdOrLabel: string): { slot: Slot; tab: InteractiveTab } | undefined {
    for (const slot of this.slots.values()) {
      const tab = slot.interactiveTabs.get(tabIdOrLabel);
      if (tab) return { slot, tab };
    }
    for (const slot of this.slots.values()) {
      for (const tab of slot.interactiveTabs.values()) {
        if (tab.label === tabIdOrLabel) return { slot, tab };
      }
    }
    return undefined;
  }

  allTabs(profile?: string): TabSummary[] {
    const out: TabSummary[] = [];
    for (const slot of this.slots.values()) {
      if (profile && slot.profile !== profile) continue;
      for (const tab of slot.interactiveTabs.values()) {
        out.push({
          tabId: tab.tabId,
          ...(tab.label ? { label: tab.label } : {}),
          profile: tab.profile,
          url: tab.outlineUrl ?? '',
          title: tab.title ?? '',
          isPopup: tab.isPopup,
          openerTabId: tab.openerTabId,
        });
      }
    }
    return out;
  }

  async closeTab(tabIdOrLabel: string): Promise<boolean> {
    const found = this.getTab(tabIdOrLabel);
    if (!found) return false;
    const { slot, tab } = found;
    const tabId = tab.tabId;
    const popups = [...slot.interactiveTabs.values()].filter((t) => t.openerTabId === tabId);
    for (const p of popups) {
      slot.interactiveTabs.delete(p.tabId);
      await p.session.close().catch(() => {});
    }
    slot.interactiveTabs.delete(tabId);
    await tab.session.close().catch(() => {});
    if (!slot.closing) this.afterJob(slot);
    return true;
  }

  async closeAllTabs(profile?: string): Promise<string[]> {
    const closed: string[] = [];
    for (const slot of this.slots.values()) {
      if (profile && slot.profile !== profile) continue;
      for (const [id, tab] of [...slot.interactiveTabs.entries()]) {
        closed.push(id);
        slot.interactiveTabs.delete(id);
        await tab.session.close().catch(() => {});
      }
      if (!slot.closing) this.afterJob(slot);
    }
    return closed;
  }

  async reapIdleTabs(): Promise<string[]> {
    const now = this.now();
    const reaped: string[] = [];
    for (const slot of this.slots.values()) {
      for (const [tabId, tab] of [...slot.interactiveTabs.entries()]) {
        if (now - tab.lastActiveAt >= this.idleTabTimeoutMs) {
          reaped.push(tabId);
          slot.interactiveTabs.delete(tabId);
          await tab.session.close().catch(() => {});
          if (!slot.closing) this.afterJob(slot);
        }
      }
    }
    return reaped;
  }

  /** The user closed the window, or the browser crashed. */
  private async browserGone(slot: Slot, launched: LaunchedBrowser): Promise<void> {
    if (slot.browser !== launched) return;
    await this.closeBrowser(slot);
  }

  private checkEmpty(): void {
    for (const [dir, slot] of this.slots) if (!slot.open && !slot.held) this.slots.delete(dir);
    if (this.empty) this.opts.onEmpty?.();
  }
}

/**
 * Match a hostname against `daemon.concurrency.hosts`: exact or subdomain
 * suffix (`host === key || host.endsWith('.' + key)`), case-insensitive,
 * choosing the most specific (longest) matching key.
 */
export function matchHostRule(
  host: string | undefined,
  hosts: Readonly<Record<string, number>> | undefined,
): { key: string; cap: number } | null {
  if (!host || !hosts) return null;
  const normalized = host.toLowerCase().replace(/^\.+|\.+$/g, '');
  if (!normalized) return null;
  let best: { key: string; cap: number } | null = null;
  for (const [rawKey, cap] of Object.entries(hosts)) {
    const key = rawKey.toLowerCase().replace(/^\.+|\.+$/g, '');
    if (!key) continue;
    if (normalized === key || normalized.endsWith(`.${key}`)) {
      if (!best || key.length > best.key.length) best = { key, cap };
    }
  }
  return best;
}
