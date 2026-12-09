import { join } from 'node:path';
import { loadRecipe, type RecipeInput } from '@webscoop/core';
import { FakeBrowser, h, type FakeInteractiveSession } from '@webscoop/core/testing';
import { describe, expect, it } from 'vitest';
import type { DaemonConcurrency } from '../src/config';
import { CooldownStore } from '../src/cooldown';
import type { SharedBrowserHandle } from '../src/context';
import { AttentionGate, matchHostRule, runWithTabLock, Scheduler, type ColdTrigger, type Job, type LaunchedBrowser } from '../src/daemon/scheduler';
import { tempDir } from './helpers';

/** A browser port that counts launches and closes. */
function fakePort() {
  const log: string[] = [];
  let launches = 0;
  const launch = (profileDir: string, key: string): LaunchedBrowser => {
    const id = ++launches;
    const listeners = new Set<() => void>();
    log.push(`launch ${id} ${profileDir} ${key}`);
    const handle: SharedBrowserHandle = {
      newSession: async () => {
        throw new Error('not used');
      },
      close: async () => {
        log.push(`close ${id}`);
        listeners.forEach((cb) => cb());
      },
      onClosed: (cb) => {
        listeners.add(cb);
        return () => listeners.delete(cb);
      },
    };
    return { handle, pid: 1000 + id, release: () => log.push(`release ${id}`) };
  };
  return { log, launch, launches: () => launches };
}

interface FakeJob extends Job {
  events: string[];
  /** Let the job end with this code. */
  end(code?: number): void;
  /** Resolves once the job runs. */
  running: Promise<void>;
  done: Promise<{ code: number; message?: string }>;
}

function fakeJob(
  port: ReturnType<typeof fakePort>,
  runId: string,
  opts: {
    profile?: string;
    recipe?: string;
    host?: string;
    key?: string;
    concurrency?: Omit<DaemonConcurrency, 'hosts'> & { hosts?: Record<string, number> };
    idleMs?: number;
    queueTimeoutMs?: number;
    launch?: (signal: AbortSignal) => Promise<LaunchedBrowser>;
  } = {},
): FakeJob {
  const events: string[] = [];
  const profile = opts.profile ?? 'default';
  let end!: (code: number) => void;
  let markRunning!: () => void;
  let markDone!: (r: { code: number; message?: string }) => void;
  const running = new Promise<void>((r) => (markRunning = r));
  const done = new Promise<{ code: number; message?: string }>((r) => (markDone = r));
  const key = opts.key ?? 'k';
  const concurrency: DaemonConcurrency = opts.concurrency
    ? { ...opts.concurrency, hosts: opts.concurrency.hosts ?? {} }
    : { total: 1, recipes: {}, hosts: {} };
  return {
    runId,
    recipe: opts.recipe ?? `recipe-${runId}`,
    ...(opts.host ? { host: opts.host } : {}),
    profile,
    profileDir: `/profiles/${profile}`,
    key,
    concurrency,
    idleMs: opts.idleMs ?? 0,
    ...(opts.queueTimeoutMs !== undefined ? { queueTimeoutMs: opts.queueTimeoutMs } : {}),
    launch: opts.launch ?? (async () => port.launch(`/profiles/${profile}`, key)),
    execute: () => {
      events.push('execute');
      markRunning();
      return new Promise<number>((r) => (end = r));
    },
    queued: (ahead) => void events.push(`queued ${ahead}`),
    started: () => void events.push('started'),
    finish: (code, message) => {
      events.push(`finish ${code}${message ? ` ${message}` : ''}`);
      markDone({ code, ...(message ? { message } : {}) });
    },
    interrupt: (message) => {
      events.push(`interrupt${message ? ` ${message}` : ''}`);
      end(1);
    },
    browserClosed: async (pid) => void events.push(`browser closed ${pid}`),
    events,
    end: (code = 0) => end(code),
    running,
    done,
  };
}

const tick = () => new Promise((r) => setTimeout(r, 5));

describe('Scheduler', () => {
  it('runs jobs of one profile one after another in submission order by default, in one browser', async () => {
    const port = fakePort();
    const scheduler = new Scheduler();
    const order: string[] = [];
    const jobs = ['a', 'b', 'c'].map((id) => fakeJob(port, id, { idleMs: 60_000 }));
    for (const job of jobs) {
      scheduler.submit(job);
      void job.running.then(() => order.push(job.runId));
    }
    expect(jobs[1]!.events).toEqual(['queued 1']);
    expect(jobs[2]!.events).toEqual(['queued 2']);
    for (const job of jobs) {
      await job.running;
      await tick();
      expect(scheduler.status()[0]!.running.map((r) => r.runId)).toEqual([job.runId]);
      job.end();
      await job.done;
    }
    expect(order).toEqual(['a', 'b', 'c']);
    expect(port.launches()).toBe(1);
    await scheduler.stop(false);
  });

  it('runs up to the concurrency at once', async () => {
    const port = fakePort();
    const scheduler = new Scheduler();
    const jobs = ['a', 'b', 'c', 'd'].map((id) => fakeJob(port, id, { concurrency: { total: 3, recipes: {} } }));
    for (const job of jobs) scheduler.submit(job);
    await Promise.all(jobs.slice(0, 3).map((j) => j.running));
    await tick();
    expect(jobs[3]!.events).toEqual(['queued 3']);
    const status = scheduler.status()[0]!;
    expect(status.running).toHaveLength(3);
    expect(status.queued.map((q) => q.runId)).toEqual(['d']);
    jobs[1]!.end();
    await jobs[3]!.running;
    for (const job of [jobs[0]!, jobs[2]!, jobs[3]!]) job.end();
    await Promise.all(jobs.map((j) => j.done));
    expect(port.launches()).toBe(1);
  });

  it('runs different recipes side by side, one job per recipe, and the second job of a recipe after the first', async () => {
    const port = fakePort();
    const scheduler = new Scheduler();
    const concurrency = { total: 3, perRecipe: 1, recipes: {} };
    const [g1, g2, bing, ddg] = [
      ['g1', 'google'],
      ['g2', 'google'],
      ['b', 'bing'],
      ['d', 'duckduckgo'],
    ].map(([id, recipe]) => fakeJob(port, id!, { recipe: recipe!, concurrency }));
    for (const job of [g1!, g2!, bing!, ddg!]) scheduler.submit(job);
    await Promise.all([g1!.running, bing!.running, ddg!.running]);
    await tick();
    expect(g2!.events).toEqual(['queued 1']);
    bing!.end();
    await bing!.done;
    await tick();
    expect(g2!.events).toEqual(['queued 1']);
    g1!.end();
    await g2!.running;
    g2!.end();
    ddg!.end();
    await Promise.all([g2!.done, ddg!.done]);
    expect(port.launches()).toBe(1);
  });

  it('lets a recipe override replace perRecipe', async () => {
    const port = fakePort();
    const scheduler = new Scheduler();
    const concurrency = { total: 4, perRecipe: 1, recipes: { bing: 2 } };
    const jobs = ['a', 'b', 'c'].map((id) => fakeJob(port, id, { recipe: 'bing', concurrency }));
    for (const job of jobs) scheduler.submit(job);
    await Promise.all([jobs[0]!.running, jobs[1]!.running]);
    await tick();
    expect(jobs[2]!.events).toEqual(['queued 2']);
    jobs[0]!.end();
    await jobs[2]!.running;
    jobs[1]!.end();
    jobs[2]!.end();
    await Promise.all(jobs.map((j) => j.done));
  });

  it('keeps the total cap over recipes under their caps', async () => {
    const port = fakePort();
    const scheduler = new Scheduler();
    const concurrency = { total: 2, perRecipe: 1, recipes: {} };
    const jobs = ['google', 'bing', 'duckduckgo'].map((recipe) => fakeJob(port, recipe, { recipe, concurrency }));
    for (const job of jobs) scheduler.submit(job);
    await Promise.all([jobs[0]!.running, jobs[1]!.running]);
    await tick();
    expect(jobs[2]!.events).toEqual(['queued 2']);
    jobs[1]!.end();
    await jobs[2]!.running;
    jobs[0]!.end();
    jobs[2]!.end();
    await Promise.all(jobs.map((j) => j.done));
  });

  it('caps concurrent jobs across recipes and subdomains matching daemon.concurrency.hosts', async () => {
    const port = fakePort();
    const scheduler = new Scheduler();
    const concurrency: DaemonConcurrency = { total: 4, perRecipe: 2, recipes: {}, hosts: { 'aliexpress.com': 1 } };
    const aliSearch = fakeJob(port, 'ali-search', { recipe: 'aliexpress-search', host: 'es.aliexpress.com', concurrency });
    const aliItem = fakeJob(port, 'ali-item', { recipe: 'aliexpress-item', host: 'www.aliexpress.com', concurrency });
    const amazon = fakeJob(port, 'amz', { recipe: 'amazon-search', host: 'www.amazon.com', concurrency });
    for (const job of [aliSearch, aliItem, amazon]) scheduler.submit(job);
    await Promise.all([aliSearch.running, amazon.running]);
    await tick();
    expect(aliItem.events).toEqual(['queued 1']);
    aliSearch.end();
    await aliItem.running;
    amazon.end();
    aliItem.end();
    await Promise.all([aliSearch.done, aliItem.done, amazon.done]);
  });

  it('matches the most specific host rule in daemon.concurrency.hosts', async () => {
    expect(matchHostRule('es.aliexpress.com', { 'aliexpress.com': 1, 'es.aliexpress.com': 2 })).toEqual({ key: 'es.aliexpress.com', cap: 2 });
    expect(matchHostRule('notaliexpress.com', { 'aliexpress.com': 1 })).toBeNull();

    const port = fakePort();
    const scheduler = new Scheduler();
    const concurrency: DaemonConcurrency = { total: 4, recipes: {}, hosts: { 'aliexpress.com': 1, 'es.aliexpress.com': 2 } };
    const a = fakeJob(port, 'a', { recipe: 'ali-a', host: 'es.aliexpress.com', concurrency });
    const b = fakeJob(port, 'b', { recipe: 'ali-b', host: 'es.aliexpress.com', concurrency });
    const c = fakeJob(port, 'c', { recipe: 'ali-c', host: 'es.aliexpress.com', concurrency });
    for (const job of [a, b, c]) scheduler.submit(job);
    await Promise.all([a.running, b.running]);
    await tick();
    expect(c.events).toEqual(['queued 2']);
    a.end();
    await c.running;
    b.end();
    c.end();
    await Promise.all([a.done, b.done, c.done]);
  });

  it('holds later jobs behind a job with other launch settings until it relaunches', async () => {
    const port = fakePort();
    const scheduler = new Scheduler();
    const concurrency = { total: 3, perRecipe: 1, recipes: {} };
    const g1 = fakeJob(port, 'g1', { recipe: 'google', concurrency, idleMs: 60_000 });
    const g2 = fakeJob(port, 'g2', { recipe: 'google', concurrency });
    const other = fakeJob(port, 'x', { recipe: 'shop', key: 'direct', concurrency });
    const bing = fakeJob(port, 'b', { recipe: 'bing', concurrency });
    scheduler.submit(g1);
    await g1.running;
    for (const job of [g2, other, bing]) scheduler.submit(job);
    await tick();
    // g2 is capped; the barrier keeps bing from starting in the old browser.
    expect(bing.events).toEqual(['queued 3']);
    g1.end();
    await g2.running;
    expect(other.events).toEqual(['queued 2']);
    g2.end();
    await other.running;
    expect(port.log.filter((l) => l.startsWith('launch'))).toEqual(['launch 1 /profiles/default k', 'launch 2 /profiles/default direct']);
    expect(bing.events).toEqual(['queued 3']);
    other.end();
    await bing.running;
    bing.end();
    await bing.done;
  });

  it('keeps one browser per profile', async () => {
    const port = fakePort();
    const scheduler = new Scheduler();
    const a = fakeJob(port, 'a', { profile: 'default' });
    const b = fakeJob(port, 'b', { profile: 'work' });
    scheduler.submit(a);
    scheduler.submit(b);
    await Promise.all([a.running, b.running]);
    expect(scheduler.status().map((s) => s.profile).sort()).toEqual(['default', 'work']);
    expect(port.launches()).toBe(2);
    a.end();
    b.end();
    await Promise.all([a.done, b.done]);
  });

  it('holds a job in the other PDF mode until the browser is idle, then relaunches', async () => {
    const port = fakePort();
    const scheduler = new Scheduler();
    const a = fakeJob(port, 'a', { key: 'pdf download', concurrency: { total: 3, recipes: {} }, idleMs: 60_000 });
    const b = fakeJob(port, 'b', { key: 'pdf view', concurrency: { total: 3, recipes: {} } });
    scheduler.submit(a);
    await a.running;
    scheduler.submit(b);
    await tick();
    expect(b.events).toEqual(['queued 1']);
    a.end();
    await b.running;
    expect(port.log.filter((l) => !l.startsWith('release'))).toEqual(['launch 1 /profiles/default pdf download', 'close 1', 'launch 2 /profiles/default pdf view']);
    b.end();
    await b.done;
  });

  it('relaunches for other launch settings once the browser is idle', async () => {
    const port = fakePort();
    const scheduler = new Scheduler();
    const a = fakeJob(port, 'a', { key: 'proxy-a', concurrency: { total: 3, recipes: {} }, idleMs: 60_000 });
    const b = fakeJob(port, 'b', { key: 'direct', concurrency: { total: 3, recipes: {} } });
    const c = fakeJob(port, 'c', { key: 'proxy-a', concurrency: { total: 3, recipes: {} } });
    scheduler.submit(a);
    await a.running;
    scheduler.submit(b);
    scheduler.submit(c);
    await tick();
    // FIFO: c matches the running browser but waits behind b.
    expect(b.events).toEqual(['queued 1']);
    expect(c.events).toEqual(['queued 2']);
    a.end();
    await b.running;
    expect(port.log.filter((l) => !l.startsWith('release'))).toEqual(['launch 1 /profiles/default proxy-a', 'close 1', 'launch 2 /profiles/default direct']);
    expect(a.events).toContain('browser closed 1001');
    b.end();
    await c.running;
    c.end();
    await c.done;
  });

  it('closes an idle browser after idleMs, and reports empty', async () => {
    const port = fakePort();
    let empty = 0;
    const scheduler = new Scheduler({ onEmpty: () => empty++ });
    const a = fakeJob(port, 'a', { idleMs: 50 });
    scheduler.submit(a);
    await a.running;
    a.end();
    await a.done;
    expect(port.log).not.toContain('close 1');
    expect(scheduler.empty).toBe(false);
    await new Promise((r) => setTimeout(r, 120));
    expect(port.log).toEqual(['launch 1 /profiles/default k', 'close 1', 'release 1']);
    expect(scheduler.empty).toBe(true);
    expect(empty).toBe(1);
  });

  it('closes the browser before the last job reports its end when idleMs is 0', async () => {
    const port = fakePort();
    const scheduler = new Scheduler();
    const a = fakeJob(port, 'a', { idleMs: 0 });
    scheduler.submit(a);
    await a.running;
    a.end();
    await a.done;
    expect(a.events).toEqual(['started', 'execute', 'browser closed 1001', 'finish 0']);
    expect(scheduler.empty).toBe(true);
  });

  it('removes a job that did not start within its queue timeout, naming the profile and the jobs ahead', async () => {
    const port = fakePort();
    const scheduler = new Scheduler();
    const a = fakeJob(port, 'a');
    const b = fakeJob(port, 'b', { queueTimeoutMs: 30 });
    scheduler.submit(a);
    scheduler.submit(b);
    expect(await b.done).toEqual({ code: 1, message: 'gave up after 30 ms waiting for profile "default" (1 job ahead)' });
    expect(scheduler.status()[0]!.queued).toEqual([]);
    a.end();
    await a.done;
  });

  it('cancels one job and leaves the others running', async () => {
    const port = fakePort();
    const scheduler = new Scheduler();
    const a = fakeJob(port, 'a', { concurrency: { total: 2, recipes: {} } });
    const b = fakeJob(port, 'b', { concurrency: { total: 2, recipes: {} } });
    const c = fakeJob(port, 'c', { concurrency: { total: 2, recipes: {} } });
    for (const job of [a, b, c]) scheduler.submit(job);
    await Promise.all([a.running, b.running]);
    expect(scheduler.cancel('c')).toBe(true);
    expect((await c.done).code).toBe(1);
    expect(scheduler.cancel('a', 'stopped')).toBe(true);
    expect(a.events).toContain('interrupt stopped');
    expect((await a.done).code).toBe(1);
    expect(scheduler.status()[0]!.running.map((r) => r.runId)).toEqual(['b']);
    b.end();
    expect((await b.done).code).toBe(0);
  });

  it('cancels the jobs of a released profile and closes its browser', async () => {
    const port = fakePort();
    const scheduler = new Scheduler({ releasePauseMs: 10 });
    const a = fakeJob(port, 'a');
    const b = fakeJob(port, 'b');
    scheduler.submit(a);
    scheduler.submit(b);
    await a.running;
    expect(scheduler.usage('/profiles/default')).toEqual({ profile: 'default', running: 1, queued: 1, open: true });
    await scheduler.release('/profiles/default', 'stopped by `record`');
    expect(a.events).toContain('interrupt stopped by `record`');
    expect(await b.done).toEqual({ code: 1, message: 'stopped by `record`' });
    expect(port.log).toContain('close 1');
    expect(scheduler.usage('/profiles/default').open).toBe(false);
  });

  it('holds new jobs back while the profile lock is taken, and gives up at the queue timeout', async () => {
    const port = fakePort();
    const scheduler = new Scheduler();
    const job = fakeJob(port, 'a', {
      queueTimeoutMs: 30,
      launch: (signal) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('aborted')))),
    });
    scheduler.submit(job);
    expect(await job.done).toEqual({ code: 1, message: 'gave up after 30 ms waiting for profile "default" (0 jobs ahead, waiting for its browser)' });
    expect(job.events).not.toContain('execute');
  });
});

describe('AttentionGate', () => {
  it('grants attention to one run at a time, in request order, marking later ones as waited', async () => {
    const gate = new AttentionGate();
    const first = await gate.acquire('a');
    expect(first.waited).toBe(false);
    const order: string[] = [];
    const second = gate.acquire('b').then((l) => (order.push('b'), l));
    const third = gate.acquire('c').then((l) => (order.push('c'), l));
    expect(gate.holder).toBe('a');
    first.release();
    const b = await second;
    expect(b.waited).toBe(true);
    expect(gate.holder).toBe('b');
    b.release();
    (await third).release();
    expect(order).toEqual(['b', 'c']);
    expect(gate.holder).toBeNull();
  });

  it('drops a waiter whose signal aborts', async () => {
    const gate = new AttentionGate();
    const first = await gate.acquire('a');
    const abort = new AbortController();
    const waiting = gate.acquire('b', abort.signal);
    abort.abort();
    await expect(waiting).rejects.toThrow('aborted');
    first.release();
    expect(gate.holder).toBeNull();
  });
});

describe('Scheduler cooldowns', () => {
  const PAGE = 'https://shop.test/c';
  const walledPage = () => h('html', {}, h('body', {}, h('iframe', { src: 'https://challenges.test/turnstile' })));
  const shopRecipe = () =>
    loadRecipe({
      schemaVersion: 3,
      steps: [{ kind: 'extract', table: 'items' }],
      name: 'shop',
      url: PAGE,
      item: { selectors: [{ strategy: 'css', value: '.card', stability: 'medium' }] },
      fields: [{ name: 'title', type: 'text', scope: 'item', selectors: [{ strategy: 'css', value: 'h2', stability: 'medium' }] }],
    } as RecipeInput);

  async function setup(baseMs = 60_000) {
    const store = new CooldownStore(join(await tempDir(), 'cooldowns.json'));
    const browser = new FakeBrowser({ [PAGE]: walledPage() });
    const cooldown = (ignore = false) => ({ store, settings: { baseMs, maxMs: 1_800_000 }, ignore });
    /** A job of `shop` that, when ended with `wall`, hands over a walled tab and reports a captcha. */
    const coldJob = (port: ReturnType<typeof fakePort>, runId: string, opts: Parameters<typeof fakeJob>[2] & { ignore?: boolean } = {}) => {
      const job = fakeJob(port, runId, { recipe: 'shop', ...opts });
      let trigger: ColdTrigger | null = null;
      const refusals: boolean[] = [];
      const extra = {
        cooldown: cooldown(opts.ignore),
        refuseCold: (_entry: unknown, first: boolean) => {
          refusals.push(first);
          job.finish(2, 'cold');
        },
        coldTrigger: () => trigger,
        endedCold: () => false,
        goneCold: () => void job.events.push('gone cold'),
        refusals,
        /** End by timing out on a captcha, handing over a tab. */
        wall: async () => {
          const session = await browser.open('/p');
          await session.goto(PAGE, { timeoutMs: 1000 });
          trigger = { guard: { kind: 'captcha', page: 1, url: PAGE }, tab: { session, recipe: shopRecipe() } };
          job.end(2);
        },
      };
      return Object.assign(job, extra);
    };
    return { store, browser, coldJob };
  }

  it('refuses a cold recipe at submit without launching, and notifies once', async () => {
    const port = fakePort();
    const scheduler = new Scheduler();
    const { store, coldJob } = await setup();
    store.goCold('shop', { kind: 'captcha', page: 1, url: PAGE }, { baseMs: 60_000, maxMs: 60_000 }, Date.now());
    const jobs = ['a', 'b', 'c'].map((id) => coldJob(port, id));
    for (const job of jobs) scheduler.submit(job);
    expect(jobs.map((j) => j.refusals)).toEqual([[true], [false], [false]]);
    expect(port.launches()).toBe(0);
    const ignored = coldJob(port, 'd', { ignore: true });
    scheduler.submit(ignored);
    await ignored.running;
    expect(port.launches()).toBe(1);
    ignored.end();
    await ignored.done;
  });

  it('keeps the browser open for a cold tab with no idle time, then closes it', async () => {
    const port = fakePort();
    const scheduler = new Scheduler();
    const { browser, coldJob } = await setup(150);
    const job = coldJob(port, 'a');
    scheduler.submit(job);
    await job.running;
    await job.wall();
    await job.done;
    expect(browser.openSessions).toBe(1);
    expect(port.log).not.toContain('close 1');
    await until(() => port.log.includes('close 1'));
    expect(browser.openSessions).toBe(0);
    expect(browser.visited).toEqual([PAGE]);
  });

  it('starts another recipe at once while a cold tab is open', async () => {
    const port = fakePort();
    const scheduler = new Scheduler();
    const { coldJob } = await setup();
    const job = coldJob(port, 'a', { idleMs: 60_000 });
    scheduler.submit(job);
    await job.running;
    await job.wall();
    await job.done;
    const news = fakeJob(port, 'n', { recipe: 'news', idleMs: 60_000 });
    scheduler.submit(news);
    await news.running;
    news.end();
    await news.done;
    expect(port.launches()).toBe(1);
    await scheduler.stop(false);
  });

  it('closes cold tabs on a relaunch, and the recipe stays cold', async () => {
    const port = fakePort();
    const scheduler = new Scheduler();
    const { store, browser, coldJob } = await setup();
    const job = coldJob(port, 'a', { idleMs: 60_000 });
    scheduler.submit(job);
    await job.running;
    await job.wall();
    await job.done;
    const other = fakeJob(port, 'o', { recipe: 'news', key: 'other proxy', idleMs: 60_000 });
    scheduler.submit(other);
    await other.running;
    expect(port.log).toContain('close 1');
    expect(browser.openSessions).toBe(0);
    expect(store.cold('shop', Date.now())).not.toBeNull();
    other.end();
    await other.done;
    await scheduler.stop(false);
  });

  it('drops queued jobs of the recipe and tells running ones when it goes cold', async () => {
    const port = fakePort();
    const scheduler = new Scheduler();
    const { coldJob } = await setup();
    const concurrency = { total: 2, recipes: {} };
    const [a, b, c] = ['a', 'b', 'c'].map((id) => coldJob(port, id, { concurrency, idleMs: 60_000 }));
    for (const job of [a!, b!, c!]) scheduler.submit(job);
    await a!.running;
    await b!.running;
    await a!.wall();
    await a!.done;
    expect(c!.refusals).toEqual([true]);
    expect(b!.events).toContain('gone cold');
    b!.end();
    await b!.done;
    await scheduler.stop(false);
  });
});

describe('Scheduler interactive tabs', () => {
  it('keeps browser open via Slot.held without consuming recipe concurrency slots', async () => {
    const port = fakePort();
    const nowTime = 1000;
    const scheduler = new Scheduler({ now: () => nowTime, idleMs: 100 });
    const dir = '/profiles/default';

    const fakeBrowser = new FakeBrowser({
      'https://test.com': { title: 'Page 1', dom: h('html', {}, h('head', {}, h('title', {}, 'Page 1')), h('body', {}, 'test')) },
    });
    const sessions: FakeInteractiveSession[] = [];
    const handle: SharedBrowserHandle = {
      newSession: async (opts) => {
        const s = (await fakeBrowser.open(dir, opts)) as FakeInteractiveSession;
        sessions.push(s);
        return s;
      },
      close: async () => {},
      onClosed: () => () => {},
    };

    const tab = await scheduler.openInteractiveTab(dir, 'default', async () => ({
      handle,
      pid: 2000,
      release: () => {},
    }), { url: 'https://test.com' });

    expect(tab.tabId).toBe('tab_1');
    expect(tab.title).toBe('Page 1');

    // Slot should be held
    const usage = scheduler.usage(dir);
    expect(usage.open).toBe(true);
    expect(usage.tabs).toBe(1);

    // Recipe job with total concurrency 1 should run without being blocked by interactive tab
    const job = fakeJob(port, 'run_1', { profile: 'default', concurrency: { total: 1, recipes: {} }, idleMs: 100 });
    scheduler.submit(job);
    await job.running;
    expect(scheduler.usage(dir).running).toBe(1);
    job.end();
    await job.done;

    // After job finishes, browser should still stay open because interactive tab holds it
    expect(scheduler.usage(dir).open).toBe(true);

    // Closing interactive tab should release slot
    await scheduler.closeTab(tab.tabId);
    expect(scheduler.usage(dir).tabs).toBeUndefined();

    await scheduler.stop(false);
  });

  it('serializes operations on the same tab with runWithTabLock', async () => {
    const dir = '/tmp/profile-lock';
    const scheduler = new Scheduler();
    const fakeBrowser = new FakeBrowser();
    const session = (await fakeBrowser.open(dir)) as FakeInteractiveSession;
    const slot = scheduler.getOrCreateSlot(dir, 'default');

    const tab = scheduler.registerInteractiveTab(slot, session);

    const log: string[] = [];
    const p1 = runWithTabLock(tab, async () => {
      log.push('start 1');
      await new Promise((r) => setTimeout(r, 20));
      log.push('end 1');
    });
    const p2 = runWithTabLock(tab, async () => {
      log.push('start 2');
      log.push('end 2');
    });

    await Promise.all([p1, p2]);
    expect(log).toEqual(['start 1', 'end 1', 'start 2', 'end 2']);
    await scheduler.stop(false);
  });

  it('automatically registers popups with isPopup: true and openerTabId', async () => {
    const dir = '/tmp/profile-popups';
    const scheduler = new Scheduler();
    const fakeBrowser = new FakeBrowser();
    const session = (await fakeBrowser.open(dir)) as FakeInteractiveSession;
    const slot = scheduler.getOrCreateSlot(dir, 'default');

    const tab = scheduler.registerInteractiveTab(slot, session);
    expect(tab.tabId).toBe('tab_1');

    // Simulate popup
    const popupSession = (await fakeBrowser.open(dir)) as FakeInteractiveSession;
    popupSession.setTitle('Popup Page');

    // Trigger onPopup listeners on session
    for (const listener of (session as unknown as { popupListeners: Set<(popup: FakeInteractiveSession) => void> }).popupListeners) {
      listener(popupSession);
    }

    await new Promise((r) => setTimeout(r, 10));

    expect(slot.interactiveTabs.size).toBe(2);
    const popup = slot.interactiveTabs.get('tab_2');
    expect(popup).toBeDefined();
    expect(popup?.isPopup).toBe(true);
    expect(popup?.openerTabId).toBe('tab_1');
    expect(popup?.title).toBe('Popup Page');

    await scheduler.stop(false);
  });

  it('reaps idle tabs past idleTabTimeoutMs and cleans up on daemon stop', async () => {
    let nowTime = 1000;
    const scheduler = new Scheduler({ now: () => nowTime, idleTabTimeoutMs: 5000 });
    const dir = '/tmp/profile-reaper';
    const fakeBrowser = new FakeBrowser();
    const session1 = (await fakeBrowser.open(dir)) as FakeInteractiveSession;
    const session2 = (await fakeBrowser.open(dir)) as FakeInteractiveSession;

    const slot = scheduler.getOrCreateSlot(dir, 'default');
    const t1 = scheduler.registerInteractiveTab(slot, session1);
    const t2 = scheduler.registerInteractiveTab(slot, session2);

    expect(slot.interactiveTabs.size).toBe(2);

    // Advance time by 4000ms (not expired)
    nowTime += 4000;
    let reaped = await scheduler.reapIdleTabs();
    expect(reaped).toEqual([]);
    expect(slot.interactiveTabs.size).toBe(2);

    // Touch t2
    t2.lastActiveAt = nowTime;

    // Advance time by 2000ms (t1 is at 6000ms > 5000ms, t2 is at 2000ms)
    nowTime += 2000;
    reaped = await scheduler.reapIdleTabs();
    expect(reaped).toEqual([t1.tabId]);
    expect(slot.interactiveTabs.size).toBe(1);
    expect(slot.interactiveTabs.has(t2.tabId)).toBe(true);
    expect(session1.isClosed()).toBe(true);

    // Stop scheduler cleans up remaining tabs
    await scheduler.stop(false);
  });
});

async function until(ok: () => boolean, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!ok()) {
    if (Date.now() > deadline) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 5));
  }
}
