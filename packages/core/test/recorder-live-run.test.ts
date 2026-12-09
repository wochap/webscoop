import { MockLlm } from '@webscoop/llm';
import { describe, expect, it } from 'vitest';
import { draftFromRecipe, loadRecipe, type HostMessage, type RecipeInput, type RunProgress } from '../src';
import { h, type FakePage } from '../src/testing';
import { CATALOG, harness, referenceRecipe } from './recorder-helpers';
import { recipe } from './helpers';
import { tier0Snapshot } from './snapshot';

const START = 'https://live.test/start';

function makeAgentRecipe(extra: Partial<RecipeInput> = {}) {
  const base = recipe({
    name: 'live-test',
    url: START,
    vars: [],
    flows: [
      {
        name: 'setup',
        steps: [
          { kind: 'click', target: { selectors: [{ strategy: 'css', value: '#reveal', stability: 'medium' }] }, optional: false, window: 'same', disabled: false },
          { kind: 'agent', goal: 'Click continue', maxTurns: 5, scope: 'page', submit: 'allow', optional: false, window: 'same', disabled: false },
        ],
      },
    ],
    fields: [{ name: 'title', type: 'text', scope: 'page', optional: false, key: false, selectors: [{ strategy: 'css', value: '#title', stability: 'medium' }] }],
    steps: [{ kind: 'call', flow: 'setup' }, { kind: 'extract', table: 'items' }],
    ...extra,
  });
  delete base.item;
  return loadRecipe(base);
}

const livePages = (): Record<string, FakePage> => ({
  [START]: {
    dom: h('html', {}, h('body', {}, h('button', { id: 'reveal' }, 'Reveal'))),
    on: {
      click: (el) => {
        if (el?.attrs.id === 'reveal') {
          return h('html', {}, h('body', {}, h('button', { id: 'continue' }, 'Continue')));
        }
        if (el?.attrs.id === 'continue') {
          return h('html', {}, h('body', {}, h('h1', { id: 'title' }, 'Ready Title')));
        }
        return undefined;
      },
    },
  },
});

describe('RecorderController live run streaming, full test run, and stop', () => {
  it('runs Quick extract on the current page with runProgress null', async () => {
    const t = await harness(tier0Snapshot(), draftFromRecipe(referenceRecipe()), CATALOG);
    const reply = (await t.send({ kind: 'test.run', mode: 'quick' })) as HostMessage;
    expect(reply.kind).toBe('test.results');
    if (reply.kind === 'test.results') {
      expect(reply.results.tables[0]?.rowCount).toBeGreaterThan(0);
      expect(reply.state.runProgress).toBeNull();
    }
  });

  it('runs Full test run: navigates to start URL, streams flow & agent turns, and extracts results', async () => {
    const llm = new MockLlm({
      responses: [
        { reply: JSON.stringify({ action: 'click', ref: 'e1', reason: 'click continue' }) },
        { reply: JSON.stringify({ action: 'done', reason: 'title visible' }) },
      ],
    });
    const rec = makeAgentRecipe();
    const page = livePages()[START]!;
    const t = await harness(page.dom, draftFromRecipe(rec), START, { on: page.on }, {}, { llmFor: () => llm });

    const reply = (await t.send({ kind: 'test.run', mode: 'full' })) as HostMessage;
    expect(reply.kind).toBe('test.results');
    if (reply.kind === 'test.results') {
      expect(reply.results.tables[0]?.rows).toMatchObject([{ title: 'Ready Title' }]);
      expect(reply.state.runProgress?.kind).toBe('full');
      expect(reply.state.runProgress?.status).toBe('done');
      const entries = reply.state.runProgress?.entries ?? [];
      expect(entries.map((e) => e.kind)).toEqual(['navigate', 'flow-step', 'agent-step']);
      const agentEntry = entries[2];
      expect(agentEntry?.kind).toBe('agent-step');
      if (agentEntry?.kind === 'agent-step') {
        expect(agentEntry.turns).toHaveLength(2);
        expect(agentEntry.turns[0]?.action).toBe('click');
        expect(agentEntry.turns[1]?.action).toBe('done');
      }
    }
    const streamed = t.session.dispatchedOf('run.progress') as Extract<HostMessage, { kind: 'run.progress' }>[];
    expect(streamed.length).toBeGreaterThanOrEqual(4);
    const pushedResults = t.session.dispatchedOf('test.results') as Extract<HostMessage, { kind: 'test.results' }>[];
    expect(pushedResults).toHaveLength(1);
    expect(pushedResults[0]?.results.tables[0]?.rows).toMatchObject([{ title: 'Ready Title' }]);
    expect(pushedResults[0]?.state.runProgress?.status).toBe('done');
  });

  it('streams live turns when replaying an individual agent step', async () => {
    const llm = new MockLlm({
      responses: [{ reply: JSON.stringify({ action: 'done', reason: 'already ready' }) }],
    });
    const rec = makeAgentRecipe();
    const page = livePages()[START]!;
    const t = await harness(page.dom, draftFromRecipe(rec), START, { on: page.on }, {}, { llmFor: () => llm });

    const reply = (await t.send({ kind: 'draft.replayStep', flow: 0, index: 1 })) as HostMessage;
    expect(reply.kind).toBe('step.replayResult');
    if (reply.kind === 'step.replayResult') {
      expect(reply.ok).toBe(true);
      expect(reply.state.runProgress?.kind).toBe('agent');
      expect(reply.state.runProgress?.status).toBe('done');
      const agentEntry = reply.state.runProgress?.entries[0];
      expect(agentEntry?.kind).toBe('agent-step');
      if (agentEntry?.kind === 'agent-step') {
        expect(agentEntry.turns).toHaveLength(1);
        expect(agentEntry.turns[0]?.action).toBe('done');
      }
    }
  });

  it('aborts an active agent step replay cleanly when run.stop arrives', async () => {
    const mock = new MockLlm({
      responses: [
        { reply: JSON.stringify({ action: 'click', ref: 'e1', reason: 'first' }) },
        { reply: JSON.stringify({ action: 'done', reason: 'second' }) },
      ],
    });
    let calls = 0;
    let releaseSecond!: () => void;
    const llm = {
      available: true,
      contextTokens: mock.contextTokens,
      maxOutputTokens: mock.maxOutputTokens,
      estimateTokens: (s: string) => mock.estimateTokens(s),
      complete: async (req: Parameters<MockLlm['complete']>[0]) => {
        calls++;
        if (calls === 2) {
          await new Promise<void>((r) => {
            releaseSecond = r;
          });
        }
        return mock.complete(req);
      },
    };
    const rec = makeAgentRecipe();
    const page = livePages()[START]!;
    const t = await harness(page.dom, draftFromRecipe(rec), START, { on: page.on }, {}, { llmFor: () => llm });

    const replayPromise = t.send({ kind: 'draft.replayStep', flow: 0, index: 1 });
    while (calls < 2) await new Promise((r) => setTimeout(r, 5));
    await t.send({ kind: 'run.stop' });
    releaseSecond();

    const reply = (await replayPromise) as HostMessage;
    expect(reply.kind).toBe('step.replayResult');
    if (reply.kind === 'step.replayResult') {
      expect(reply.ok).toBe(false);
      expect(reply.state.runProgress?.status).toBe('stopped');
      expect(reply.state.runProgress?.summary).toContain('Stopped by user');
    }
  });

  it('answers session.ready immediately with live runProgress while an agent step replay is in-flight', async () => {
    const mock = new MockLlm({
      responses: [{ reply: JSON.stringify({ action: 'done', reason: 'navigated' }) }],
    });
    let calls = 0;
    let releaseFirst!: () => void;
    const llm = {
      available: true,
      contextTokens: mock.contextTokens,
      maxOutputTokens: mock.maxOutputTokens,
      estimateTokens: (s: string) => mock.estimateTokens(s),
      complete: async (req: Parameters<MockLlm['complete']>[0]) => {
        calls++;
        if (calls === 1) {
          await new Promise<void>((r) => {
            releaseFirst = r;
          });
        }
        return mock.complete(req);
      },
    };
    const rec = makeAgentRecipe();
    const page = livePages()[START]!;
    const t = await harness(page.dom, draftFromRecipe(rec), START, { on: page.on }, {}, { llmFor: () => llm });

    const replayPromise = t.send({ kind: 'draft.replayStep', flow: 0, index: 1 });
    while (calls < 1) await new Promise((r) => setTimeout(r, 5));

    // Must resolve immediately without waiting for releaseFirst().
    const readyReply = (await t.send({ kind: 'session.ready', url: 'https://live.test/next' })) as HostMessage;
    expect(readyReply.kind).toBe('draft.state');
    if (readyReply.kind === 'draft.state') {
      expect(readyReply.state.url).toBe('https://live.test/next');
      expect(readyReply.state.runProgress?.status).toBe('running');
      expect(readyReply.state.runProgress?.kind).toBe('agent');
    }

    releaseFirst();
    const replayReply = (await replayPromise) as HostMessage;
    expect(replayReply.kind).toBe('step.replayResult');
  });

  it('does not deadlock draft.reopen when session.ready arrives during open()', async () => {
    const t = await harness(tier0Snapshot(), draftFromRecipe(referenceRecipe()), CATALOG);
    const origGoto = t.session.goto.bind(t.session);
    let readyDuringGoto!: Promise<HostMessage>;
    t.session.goto = async (url, opts) => {
      const info = await origGoto(url, opts);
      readyDuringGoto = t.send({ kind: 'session.ready', url: info.url }) as Promise<HostMessage>;
      return info;
    };

    const reopenReply = (await t.send({ kind: 'draft.reopen' })) as HostMessage;
    expect(reopenReply.kind).toBe('draft.state');
    const readyReply = await readyDuringGoto;
    expect(readyReply.kind).toBe('draft.state');
  });

  it('executes scroll pagination up to configured limit and streams page progress entries', async () => {
    const draw = (count: number) =>
      h(
        'html',
        {},
        h(
          'body',
          {},
          h(
            'ul',
            { class: 'feed' },
            ...Array.from({ length: count }, (_, i) => h('li', { class: 'card' }, h('h2', { class: 'title' }, `Item ${i + 1}`))),
          ),
        ),
      );
    const pagedRec = loadRecipe(
      recipe({
        name: 'scroll-test',
        url: START,
        vars: [],
        item: { selectors: [{ strategy: 'css', value: 'li.card', stability: 'medium' }] },
        fields: [{ name: 'title', type: 'text', scope: 'item', optional: false, key: true, selectors: [{ strategy: 'css', value: '.title', stability: 'medium' }] }],
        steps: [{ kind: 'paginate', mode: 'scroll', limit: 2, stopRules: [], delayMs: 0, do: [{ kind: 'extract', table: 'items' }] }],
      }),
    );
    const t = await harness(draw(3), draftFromRecipe(pagedRec), START, { render: draw, scroll: [6, 9] });
    const reply = (await t.send({ kind: 'test.run', mode: 'full' })) as HostMessage;
    expect(reply.kind).toBe('test.results');
    if (reply.kind === 'test.results') {
      expect(reply.results.tables[0]?.rowCount).toBe(6);
      expect(reply.results.tables[0]?.rows.map((r) => r.title)).toEqual(['Item 1', 'Item 2', 'Item 3', 'Item 4', 'Item 5', 'Item 6']);
      const pageEntries = (reply.state.runProgress?.entries ?? []).filter((e) => e.kind === 'page');
      expect(pageEntries).toMatchObject([{ kind: 'page', page: 2, paginationKind: 'scroll', rows: 3, status: 'ok' }]);
    }
  });

  it('preserves exact sequence ordering (extract -> flow -> extract) and hovers hover:true fields', async () => {
    const page: FakePage = {
      dom: h(
        'html',
        {},
        h(
          'body',
          {},
          h('h1', { id: 'banner' }, 'Before Click'),
          h('button', { id: 'next-tab' }, 'Open Details'),
        ),
      ),
      on: {
        click: (el) => {
          if (el?.attrs.id === 'next-tab') {
            return h(
              'html',
              {},
              h(
                'body',
                {},
                h('h1', { id: 'banner' }, 'After Click'),
                h('span', { id: 'tip' }, 'Hover Me'),
              ),
            );
          }
          return undefined;
        },
      },
      hover: (el) => {
        if (el.attrs.id === 'tip') el.children = [{ type: 'text', text: 'Revealed Tip' }];
      },
    };
    const rec = loadRecipe({
      schemaVersion: 3,
      name: 'order-hover',
      url: START,
      vars: [],
      flows: [
        {
          name: 'open-details',
          steps: [{ kind: 'click', target: { selectors: [{ strategy: 'css', value: '#next-tab', stability: 'medium' }] }, optional: false, window: 'same', disabled: false }],
        },
      ],
      tables: [
        {
          name: 'header',
          fields: [{ name: 'banner', type: 'text', scope: 'page', optional: false, key: false, selectors: [{ strategy: 'css', value: '#banner', stability: 'medium' }] }],
        },
        {
          name: 'details',
          fields: [{ name: 'tip', type: 'text', scope: 'page', optional: false, key: false, hover: true, selectors: [{ strategy: 'css', value: '#tip', stability: 'medium' }] }],
        },
      ],
      steps: [{ kind: 'extract', table: 'header' }, { kind: 'call', flow: 'open-details' }, { kind: 'extract', table: 'details' }],
    });
    const t = await harness(page.dom, draftFromRecipe(rec), START, { on: page.on, hover: page.hover });
    const reply = (await t.send({ kind: 'test.run', mode: 'full' })) as HostMessage;
    expect(reply.kind).toBe('test.results');
    if (reply.kind === 'test.results') {
      expect(reply.results.tables[0]?.rows).toMatchObject([{ banner: 'Before Click' }]);
      expect(reply.results.tables[1]?.rows).toMatchObject([{ tip: 'Revealed Tip' }]);
    }
  });

  it('fails loudly without healing when a required selector is broken', async () => {
    const dom = h('html', {}, h('body', {}, h('h2', { class: 'title' }, 'Actual Title')));
    const rec = loadRecipe({
      schemaVersion: 3,
      name: 'no-heal',
      url: START,
      vars: [],
      tables: [
        {
          name: 'page',
          fields: [
            {
              name: 'title',
              type: 'text',
              scope: 'page',
              optional: false,
              key: false,
              selectors: [{ strategy: 'css', value: '.broken-selector', stability: 'medium' }],
              fingerprint: { tag: 'h2', attrs: { class: 'title' }, textSample: 'Actual Title', ancestors: ['body', 'html'], bbox: { x: 0, y: 0, w: 100, h: 20 } },
            },
          ],
        },
      ],
      steps: [{ kind: 'extract', table: 'page' }],
    });
    const t = await harness(dom, draftFromRecipe(rec), START);
    const reply = (await t.send({ kind: 'test.run', mode: 'full' })) as HostMessage;
    expect(reply.kind).toBe('test.results');
    if (reply.kind === 'test.results') {
      expect(reply.results.error).toBeTruthy();
      expect(reply.state.runProgress?.status).toBe('failed');
    }
    expect(t.session.isClosed()).toBe(false);
  });

  it('aborts an active Full test run cleanly on run.stop without closing the session', async () => {
    const mock = new MockLlm({
      responses: [{ reply: JSON.stringify({ action: 'done', reason: 'ok' }) }],
    });
    let started = false;
    let release!: () => void;
    const llm = {
      available: true,
      contextTokens: mock.contextTokens,
      maxOutputTokens: mock.maxOutputTokens,
      estimateTokens: (s: string) => mock.estimateTokens(s),
      complete: async (req: Parameters<MockLlm['complete']>[0]) => {
        started = true;
        await new Promise<void>((r) => {
          release = r;
        });
        return mock.complete(req);
      },
    };
    const rec = makeAgentRecipe();
    const page = livePages()[START]!;
    const t = await harness(page.dom, draftFromRecipe(rec), START, { on: page.on }, {}, { llmFor: () => llm });

    const runPromise = t.send({ kind: 'test.run', mode: 'full' });
    while (!started) await new Promise((r) => setTimeout(r, 5));
    await t.send({ kind: 'run.stop' });
    release();

    const reply = (await runPromise) as HostMessage;
    expect(reply.kind).toBe('test.results');
    if (reply.kind === 'test.results') {
      expect(reply.state.runProgress?.status).toBe('stopped');
      expect(reply.state.runProgress?.summary).toContain('Stopped by user');
    }
    expect(t.session.isClosed()).toBe(false);
  });
});
