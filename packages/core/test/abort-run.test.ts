import { MockLlm } from '@webscoop/llm';
import { describe, expect, it } from 'vitest';
import { loadRecipe, RunFailure, RunWindows, runFlow, type RecipeInput } from '../src';
import { runAgent } from '../src/agent/loop';
import { FakeBrowser, h, type FakeInteractiveSession } from '../src/testing';
import { css, PAGE, recipe } from './helpers';

const START = 'https://docs.test/report';

describe('AbortSignal propagation', () => {
  it('aborts runAgent cleanly between turns with RunFailure("aborted")', async () => {
    const browser = new FakeBrowser({
      [START]: { dom: h('html', {}, h('body', {}, h('button', { id: 'next' }, 'Next'))) },
    });
    const session = (await browser.open('/p')) as FakeInteractiveSession;
    await session.goto(START, { timeoutMs: 1000 });
    const abort = new AbortController();
    const llm = new MockLlm({
      responses: [
        { reply: JSON.stringify({ action: 'click', ref: 'e1', reason: 'turn 1' }) },
        { reply: JSON.stringify({ action: 'done', reason: 'turn 2' }) },
      ],
    });
    const seenTurns: number[] = [];
    await expect(
      runAgent({
        llm,
        session,
        windows: new RunWindows(session),
        goal: 'Click next',
        maxTurns: 5,
        timeoutMs: 1000,
        sleep: async () => {},
        signal: abort.signal,
        onTurn: (turn) => {
          seenTurns.push(turn.turn);
          abort.abort();
        },
      }),
    ).rejects.toSatisfy((err: unknown) => err instanceof RunFailure && err.reason === 'aborted');

    expect(seenTurns).toEqual([1]);
    expect(llm.requests).toHaveLength(1);
  });

  it('aborts runFlow immediately during a wait step and emits onStepStart', async () => {
    const browser = new FakeBrowser({
      [START]: { dom: h('html', {}, h('body', {}, h('button', { id: 'go' }, 'Go'))) },
    });
    const session = await browser.open('/p');
    await session.goto(START, { timeoutMs: 1000 });
    const rec = loadRecipe(
      recipe({
        url: START,
        flows: [
          {
            name: 'setup',
            steps: [
              { kind: 'click', target: { selectors: [css('#go')] }, optional: false, window: 'same', disabled: false },
              { kind: 'wait', value: '60000', optional: false, window: 'same', disabled: false },
            ],
          },
        ],
        steps: [{ kind: 'call', flow: 'setup' }, { kind: 'extract', table: 'items' }],
      }) as RecipeInput,
    );
    const abort = new AbortController();
    const started: string[] = [];
    const runPromise = runFlow(rec, rec.flows[0]!, session, {
      page: 1,
      windows: new RunWindows(session),
      timeoutMs: 1000,
      cache: new Map(),
      signal: abort.signal,
      onStepStart: (step) => {
        started.push(`${step.kind}:${step.index}`);
        if (step.kind === 'wait') abort.abort();
      },
    });

    await expect(runPromise).rejects.toSatisfy((err: unknown) => err instanceof RunFailure && err.reason === 'aborted');
    expect(started).toEqual(['click:0', 'wait:1']);
  });
});
