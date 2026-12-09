import { describe, expect, it } from 'vitest';
import {
  annotate,
  compileAgentActions,
  draftFromRecipe,
  draftToRecipe,
  freezeAgentStep,
  FreezeError,
  hasAgentStep,
  hasDownloadStep,
  loadRecipe,
  reduceDraft,
  runFlow,
  saveRecipe,
  unfreezeAgentStep,
  validateRecipe,
  type ActionStep,
  type LlmPort,
  type RecipeInput,
  type RecordedAgentAction,
  type Step,
  type StepReport,
} from '../src';
import { runAgent } from '../src/agent/loop';
import { RunWindows } from '../src/flows/windows';
import { FakeBrowser, h } from '../src/testing';

const CSS = (value: string) => [{ strategy: 'css' as const, value, stability: 'stable' as const }];

function baseRecipe(steps: RecipeInput['flows'] extends (infer F)[] | undefined ? (F extends { steps: infer S } ? S : never) : never): RecipeInput {
  return {
    schemaVersion: 3,
    name: 'freeze-test',
    url: 'https://example.com/page',
    vars: [
      { name: 'query', type: 'string' },
      { name: 'password', type: 'string', secret: true },
    ],
    flows: [{ name: 'main', steps }],
    steps: [{ kind: 'call', flow: 'main' }],
  };
}

function scriptedLlm(answers: string[]): LlmPort {
  let i = 0;
  return {
    available: true,
    contextTokens: 32768,
    maxOutputTokens: 1024,
    estimateTokens: (t) => Math.ceil(t.length / 4),
    complete: async () => answers[i++] ?? '{"action":"done","reason":"end"}',
  };
}

describe('disabled, id, and generatedBy step schema & validation', () => {
  it('accepts id, disabled, and generatedBy and omits disabled: false on save', () => {
    const recipe = loadRecipe(
      baseRecipe([
        { kind: 'agent', id: 'agent-1', disabled: true, goal: 'Click contact' },
        { kind: 'click', target: { selectors: CSS('#contact') }, generatedBy: 'agent-1' },
      ]),
    );
    expect(recipe.flows[0]!.steps[0]!.disabled).toBe(true);
    expect(recipe.flows[0]!.steps[0]!.id).toBe('agent-1');
    expect(recipe.flows[0]!.steps[1]!.disabled).toBeUndefined();
    expect(recipe.flows[0]!.steps[1]!.generatedBy).toBe('agent-1');

    const saved = JSON.parse(saveRecipe(recipe));
    expect(saved.flows[0].steps[0].disabled).toBe(true);
    expect('disabled' in saved.flows[0].steps[1]).toBe(false);
    expect(saved.flows[0].steps[1].generatedBy).toBe('agent-1');
  });

  it('rejects duplicate step ids within the same flow', () => {
    const res = validateRecipe(
      baseRecipe([
        { kind: 'agent', id: 'ag-1', goal: 'First' },
        { kind: 'click', id: 'ag-1', target: { selectors: CSS('#a') } },
      ]),
    );
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.errors.some((e) => e.message.includes('duplicate step id "ag-1"'))).toBe(true);
  });

  it('rejects generatedBy on an agent step', () => {
    const res = validateRecipe(
      baseRecipe([
        { kind: 'agent', goal: 'First', generatedBy: 'ag-1' },
      ]),
    );
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.errors.some((e) => e.message.includes('generatedBy'))).toBe(true);
  });

  it('allows orphaned generatedBy when source agent step was deleted', () => {
    const res = validateRecipe(
      baseRecipe([
        { kind: 'click', target: { selectors: CSS('#contact') }, generatedBy: 'deleted-agent' },
      ]),
    );
    expect(res.ok).toBe(true);
  });

  it('excludes disabled steps from hasAgentStep and hasDownloadStep', () => {
    const enabled = loadRecipe(baseRecipe([{ kind: 'agent', goal: 'Get PDF', until: 'download' }]));
    expect(hasAgentStep(enabled)).toBe(true);
    expect(hasDownloadStep(enabled)).toBe(true);

    const disabled = loadRecipe(
      baseRecipe([
        { kind: 'agent', id: 'agent-1', disabled: true, goal: 'Get PDF', until: 'download' },
        { kind: 'click', target: { selectors: CSS('#btn') }, generatedBy: 'agent-1' },
      ]),
    );
    expect(hasAgentStep(disabled)).toBe(false);
    expect(hasDownloadStep(disabled)).toBe(false);

    const withDownload = loadRecipe(
      baseRecipe([
        { kind: 'agent', id: 'agent-1', disabled: true, goal: 'Get PDF', until: 'download' },
        { kind: 'download', target: { selectors: CSS('#pdf') }, generatedBy: 'agent-1' },
      ]),
    );
    expect(hasAgentStep(withDownload)).toBe(false);
    expect(hasDownloadStep(withDownload)).toBe(true);
  });
});

describe('runFlow skips disabled steps', () => {
  it('skips a disabled required agent step without calling the LLM and executes the next step', async () => {
    const page = h('html', {}, [h('body', {}, [h('button', { id: 'go' }, ['Go'])])]);
    const browser = new FakeBrowser({ 'https://example.com/page': page });
    const session = await browser.open('/tmp/prof');
    await session.goto('https://example.com/page', { timeoutMs: 1000 });
    const recipe = loadRecipe(
      baseRecipe([
        { kind: 'agent', id: 'agent-1', disabled: true, goal: 'Click Go' },
        { kind: 'click', target: { selectors: CSS('#go') }, generatedBy: 'agent-1' },
      ]),
    );
    let llmCalled = false;
    const reports: StepReport[] = [];
    await runFlow(recipe, recipe.flows[0]!, session, {
      page: 1,
      windows: new RunWindows(session),
      timeoutMs: 1000,
      cache: new Map(),
      llmFor: () => {
        llmCalled = true;
        return scriptedLlm([]);
      },
      onEvent: (r) => reports.push(r),
    });

    expect(llmCalled).toBe(false);
    expect(reports).toHaveLength(2);
    expect(reports[0]!.outcome).toBe('skipped');
    expect(reports[0]!.notes).toContain('disabled');
    expect(reports[1]!.outcome).toBe('ok');
  });
});

describe('runAgent action recording and deterministic freeze compiler', () => {
  it('records only executed mutating actions, preserves secret placeholders, and compiles ranked selectors + fingerprints', async () => {
    const page = h('html', {}, [
      h('body', {}, [
        h('input', { id: 'q', type: 'text', placeholder: 'Search' }),
        h('input', { id: 'pw', type: 'password' }),
        h('button', { id: 'submit-btn', 'data-testid': 'search-btn' }, ['Search']),
      ]),
    ]);
    const browser = new FakeBrowser({ 'https://example.com/page': page });
    const session = await browser.open('/tmp/prof');
    await session.goto('https://example.com/page', { timeoutMs: 1000 });

    const llm = scriptedLlm([
      '{"action":"find","text":"Search","reason":"inspect"}',
      '{"action":"html","ref":"e3","reason":"check html"}',
      '{"action":"fill","ref":"e1","value":"cats","reason":"enter query"}',
      '{"action":"fill","ref":"e2","value":"{password}","reason":"enter password"}',
      '{"action":"click","ref":"e3","reason":"click search"}',
      '{"action":"done","reason":"finished"}',
    ]);

    const result = await runAgent({
      llm,
      session,
      windows: new RunWindows(session),
      goal: 'Search for cats with {password}',
      secrets: new Map([['{password}', 's3cr3t']]),
      submitPolicy: 'allow',
      maxTurns: 10,
      timeoutMs: 1000,
      sleep: async () => {},
    });

    expect(result.ok).toBe(true);
    expect(result.recorded.map((a) => a.action)).toEqual(['fill', 'fill', 'click']);
    expect(result.recorded[1]!.value).toBe('{password}');
    expect(result.recorded[2]!.node?.tag).toBe('button');

    const recipe = loadRecipe(baseRecipe([{ kind: 'agent', goal: 'Search for {query} with {password}' }]));
    const compiled = compileAgentActions(result.recorded, {
      agentStepId: 'agent-1',
      agentStep: recipe.flows[0]!.steps[0]! as ActionStep,
      recipeVars: recipe.vars,
      resolvedVars: { query: 'cats', password: 's3cr3t' },
    }) as ActionStep[];

    expect(compiled).toHaveLength(3);
    expect(compiled[0]!.kind).toBe('fill');
    expect(compiled[0]!.value).toBe('{query}');
    expect(compiled[0]!.generatedBy).toBe('agent-1');
    expect(compiled[0]!.target && 'selectors' in compiled[0]!.target && compiled[0]!.target.selectors.length).toBeGreaterThan(0);
    expect(compiled[0]!.target && 'selectors' in compiled[0]!.target && compiled[0]!.target.fingerprint?.tag).toBe('input');

    expect(compiled[1]!.kind).toBe('fill');
    expect(compiled[1]!.value).toBe('{password}');

    expect(compiled[2]!.kind).toBe('click');
    expect(compiled[2]!.target && 'selectors' in compiled[2]!.target && compiled[2]!.target.selectors.some((s) => s.strategy === 'testid' && s.value === 'search-btn')).toBe(true);
  });

  it('compiles download-triggering click to download, drops scroll, and fails on back', () => {
    const tree = annotate(h('html', {}, [h('body', {}, [h('a', { id: 'dl', href: '/a.pdf' }, ['Download PDF'])])]));
    const body = tree.children[0]!;
    if (body.type !== 'element') throw new Error('expected element');
    const linkNode = body.children[0]!;
    if (linkNode.type !== 'element') throw new Error('expected element');
    const agentStep: ActionStep = {
      kind: 'agent',
      goal: 'Download PDF',
      until: 'download',
      value: 'report.pdf',
      window: 'same',
      optional: false,
      disabled: false,
    };

    const trace: RecordedAgentAction[] = [
      { action: 'scroll' },
      { action: 'wait', ms: 250 },
      { action: 'click', node: linkNode, triggeredDownload: true },
    ];
    const compiled = compileAgentActions(trace, { agentStepId: 'agent-1', agentStep }) as ActionStep[];
    expect(compiled.map((s) => s.kind)).toEqual(['wait', 'download']);
    expect(compiled[0]!.value).toBe('250');
    expect(compiled[1]!.value).toBe('report.pdf');
    expect(compiled[1]!.target && 'selectors' in compiled[1]!.target && compiled[1]!.target.selectors.some((s) => s.strategy === 'id' && s.value === 'dl')).toBe(true);

    expect(() => compileAgentActions([{ action: 'back' }], { agentStepId: 'agent-1', agentStep })).toThrow(FreezeError);
  });

  it('freezes, re-freezes replacing only linked steps, and unfreezes cleanly', () => {
    const recipe = loadRecipe(
      baseRecipe([
        { kind: 'agent', goal: 'Click contact' },
        { kind: 'click', target: { selectors: CSS('#manual') } },
      ]),
    );
    const stepA: Step = { kind: 'click', target: { selectors: CSS('#a') }, window: 'same', optional: false, disabled: false };
    const stepB: Step = { kind: 'click', target: { selectors: CSS('#b') }, window: 'same', optional: false, disabled: false };

    const frozen = freezeAgentStep(recipe, 'main', 0, [stepA, stepB]);
    expect(frozen.agentStepId).toBe('agent-1');
    expect(frozen.insertedCount).toBe(2);
    expect(frozen.removedCount).toBe(0);
    expect(frozen.recipe.flows[0]!.steps).toHaveLength(4);
    expect(frozen.recipe.flows[0]!.steps[0]!.disabled).toBe(true);
    expect(frozen.recipe.flows[0]!.steps[1]!.generatedBy).toBe('agent-1');
    expect(frozen.recipe.flows[0]!.steps[2]!.generatedBy).toBe('agent-1');
    expect(frozen.recipe.flows[0]!.steps[3]!.generatedBy).toBeUndefined();

    const stepC: Step = { kind: 'click', target: { selectors: CSS('#c') }, window: 'same', optional: false, disabled: false };
    const refrozen = freezeAgentStep(frozen.recipe, 'main', 0, [stepC]);
    expect(refrozen.removedCount).toBe(2);
    expect(refrozen.insertedCount).toBe(1);
    expect(refrozen.recipe.flows[0]!.steps).toHaveLength(3);
    const sel0 = (s: Step) => ('target' in s && s.target && 'selectors' in s.target ? s.target.selectors[0]?.value : undefined);
    expect(sel0(refrozen.recipe.flows[0]!.steps[1]!)).toBe('#c');
    expect(sel0(refrozen.recipe.flows[0]!.steps[2]!)).toBe('#manual');

    const unfrozen = unfreezeAgentStep(refrozen.recipe, 'main', 0);
    expect(unfrozen.removedCount).toBe(1);
    expect(unfrozen.recipe.flows[0]!.steps).toHaveLength(2);
    expect(unfrozen.recipe.flows[0]!.steps[0]!.disabled).toBeUndefined();
    expect(sel0(unfrozen.recipe.flows[0]!.steps[1]!)).toBe('#manual');
  });

  it('preserves id, disabled, and generatedBy through recorder draft round-trip and allows deleting the source agent step', () => {
    const recipe = loadRecipe(
      baseRecipe([
        { kind: 'agent', id: 'agent-1', disabled: true, goal: 'Click contact' },
        { kind: 'click', target: { selectors: CSS('#contact') }, generatedBy: 'agent-1' },
      ]),
    );
    const draft = draftFromRecipe(recipe);
    expect(draft.flows[0]!.steps[0]!.id).toBe('agent-1');
    expect(draft.flows[0]!.steps[0]!.disabled).toBe(true);
    expect(draft.flows[0]!.steps[1]!.generatedBy).toBe('agent-1');

    const toggled = reduceDraft(draft, { type: 'updateStep', flow: 0, index: 0, patch: { disabled: false } });
    expect(toggled.flows[0]!.steps[0]!.disabled).toBe(false);

    const deleted = reduceDraft(draft, { type: 'removeStep', flow: 0, index: 0 });
    expect(deleted.flows[0]!.steps).toHaveLength(1);
    expect(deleted.flows[0]!.steps[0]!.generatedBy).toBe('agent-1');
    const saved = loadRecipe(draftToRecipe(deleted));
    expect(saved.flows[0]!.steps[0]!.generatedBy).toBe('agent-1');
  });
});
