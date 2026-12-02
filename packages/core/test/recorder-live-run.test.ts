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
    sequence: [{ flow: 'setup' }, { extract: 'items' }],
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
});
