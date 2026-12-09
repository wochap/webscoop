import { describe, expect, it } from 'vitest';
import {
  annotate,
  descendantsOf,
  draftFromRecipe,
  draftToRecipe,
  emptyDraft,
  loadRecipe,
  reduceDraft,
  selectionOf,
  type Draft,
  type HostMessage,
  type ProtocolCandidate,
} from '../src';
import { MockLlm } from '@webscoop/llm';
import { h } from '../src/testing';
import { harness, referenceRecipe } from './recorder-helpers';
import { tier0Snapshot } from './snapshot';

const SEARCH = 'http://127.0.0.1:4777/catalog?gate=search';
const input: ProtocolCandidate = { strategy: 'css', value: 'input[name="q"]', stability: 'medium', count: 1 };
const accept: ProtocolCandidate = { strategy: 'role', value: 'button|Accept all', stability: 'stable', count: 1 };

function withFields(): Draft {
  return draftFromRecipe(referenceRecipe());
}

const steps = (draft: Draft, flow = 0) => draft.flows[flow]!.steps;

describe('draft reducer flows and steps', () => {
  it('creates a called flow with the first step, makes it active, and puts it in the default sequence', () => {
    const draft = reduceDraft(withFields(), { type: 'addStep', step: { kind: 'click', target: { selectors: [accept] } } });
    expect(draft.flows.map((f) => f.name)).toEqual(['setup']);
    expect(draft.activeFlow).toBe(0);
    expect(draft.sequence).toEqual({ custom: false, blocks: [{ flow: 'setup' }, { extract: 'items' }] });
    expect(draftToRecipe(draft).steps).toEqual([{ kind: 'call', flow: 'setup' }, { kind: 'extract', table: 'items' }]);
  });

  it('adds, edits, reorders, and removes steps of a flow', () => {
    let draft = reduceDraft(withFields(), { type: 'addStep', step: { kind: 'click', target: { selectors: [accept] } } });
    draft = reduceDraft(draft, { type: 'addStep', step: { kind: 'fill', target: { selectors: [input] }, value: 'mouse' } });
    draft = reduceDraft(draft, { type: 'addStep', step: { kind: 'press', value: 'Enter' } });
    expect(steps(draft).map((s) => [s.kind, s.window, s.optional])).toEqual([
      ['click', 'same', false],
      ['fill', 'same', false],
      ['press', 'same', false],
    ]);
    expect(draft.dirty).toBe(true);
    draft = reduceDraft(draft, { type: 'updateStep', flow: 0, index: 0, patch: { optional: true, window: 'popup', label: 'consent' } });
    expect(steps(draft)[0]).toMatchObject({ optional: true, window: 'popup', label: 'consent' });
    draft = reduceDraft(draft, { type: 'moveStep', flow: 0, from: 2, to: 0 });
    expect(steps(draft).map((s) => s.kind)).toEqual(['press', 'click', 'fill']);
    draft = reduceDraft(draft, { type: 'removeStep', flow: 0, index: 0 });
    expect(steps(draft).map((s) => s.kind)).toEqual(['click', 'fill']);
    expect(steps(draft).every((s) => s.error === undefined)).toBe(true);
  });

  it('replaces the value when the same input is filled again', () => {
    let draft = reduceDraft(withFields(), { type: 'addStep', step: { kind: 'fill', target: { selectors: [input] }, value: 'mou' } });
    draft = reduceDraft(draft, { type: 'addStep', step: { kind: 'fill', target: { selectors: [input] }, value: 'mouse' } });
    expect(steps(draft)).toHaveLength(1);
    expect(steps(draft)[0]!.value).toBe('mouse');
  });

  it('declares variables used in fill values and flags steps that fail validation', () => {
    let draft = reduceDraft(withFields(), { type: 'addStep', step: { kind: 'fill', target: { selectors: [input] }, value: 'mouse' } });
    draft = reduceDraft(draft, { type: 'updateStep', flow: 0, index: 0, patch: { value: '{q}' } });
    expect(draft.vars.map((v) => v.name)).toEqual(['port', 'tier', 'q']);
    draft = reduceDraft(draft, { type: 'setVar', name: 'q', value: 'mouse' });
    expect(draftToRecipe(draft).vars!.at(-1)).toEqual({ name: 'q', type: 'string', default: 'mouse' });
    draft = reduceDraft(draft, { type: 'updateStep', flow: 0, index: 0, patch: { value: 'plain' } });
    expect(draft.vars.map((v) => v.name)).toEqual(['port', 'tier']);
    draft = reduceDraft(draft, { type: 'updateStep', flow: 0, index: 0, patch: { kind: 'press', value: null } });
    expect(steps(draft)[0]!.error).toMatch(/needs a value/);
  });

  it('sanitizes incompatible fields on kind change and clears target with target: null', () => {
    let draft = reduceDraft(withFields(), {
      type: 'addStep',
      step: { kind: 'agent', goal: 'Download report', llm: 'fast', maxTurns: 5, scope: 'site', submit: 'allow', until: 'download', timeoutMs: 3000, optional: true, label: 'Get PDF' },
    });
    // agent -> wait: strips agent fields & until, initializes 1000ms delay, preserves shared fields
    draft = reduceDraft(draft, { type: 'updateStep', flow: 0, index: 0, patch: { kind: 'wait' } });
    const w = steps(draft)[0]!;
    expect(w.kind).toBe('wait');
    expect(w.value).toBe('1000');
    expect(w.goal).toBeUndefined();
    expect(w.llm).toBeUndefined();
    expect(w.maxTurns).toBeUndefined();
    expect(w.scope).toBeUndefined();
    expect(w.submit).toBeUndefined();
    expect(w.until).toBeUndefined();
    expect(w.timeoutMs).toBe(3000);
    expect(w.optional).toBe(true);
    expect(w.label).toBe('Get PDF');
    expect(w.error).toBeUndefined();

    // await-user -> click: strips until, preserves target & shared fields
    let d2 = reduceDraft(withFields(), {
      type: 'addStep',
      step: { kind: 'await-user', target: { selectors: [accept] }, until: 'disappears', timeoutMs: 5000, label: 'Auth' },
    });
    d2 = reduceDraft(d2, { type: 'updateStep', flow: 0, index: 0, patch: { kind: 'click' } });
    expect(steps(d2)[0]!.until).toBeUndefined();
    const t0 = steps(d2)[0]!.target;
    expect(t0 && 'selectors' in t0 ? t0.selectors : undefined).toEqual([accept]);
    expect(steps(d2)[0]!.timeoutMs).toBe(5000);
    expect(steps(d2)[0]!.error).toBeUndefined();

    // click -> agent: drops target (until not appears/disappears), initializes goal
    d2 = reduceDraft(d2, { type: 'updateStep', flow: 0, index: 0, patch: { kind: 'agent' } });
    expect(steps(d2)[0]!.target).toBeUndefined();
    expect(steps(d2)[0]!.goal).toBe('');

    // target: null clears target on optional-target steps (and falls back to 1000ms for wait)
    let d3 = reduceDraft(withFields(), { type: 'addStep', step: { kind: 'wait', target: { selectors: [accept] }, count: 1 } });
    d3 = reduceDraft(d3, { type: 'updateStep', flow: 0, index: 0, patch: { target: null } });
    expect(steps(d3)[0]!.target).toBeUndefined();
    expect(steps(d3)[0]!.count).toBeNull();
    expect(steps(d3)[0]!.value).toBe('1000');
    expect(steps(d3)[0]!.error).toBeUndefined();

    // wait mode transitions: delay -> networkidle -> response -> disappears -> delay, and wait(networkidle) -> agent
    let d4 = reduceDraft(withFields(), { type: 'addStep', step: { kind: 'wait', value: '1000' } });
    d4 = reduceDraft(d4, { type: 'updateStep', flow: 0, index: 0, patch: { until: 'networkidle' } });
    expect(steps(d4)[0]).toMatchObject({ kind: 'wait', until: 'networkidle' });
    expect(steps(d4)[0]!.value).toBeUndefined();
    expect(steps(d4)[0]!.error).toBeUndefined();

    d4 = reduceDraft(d4, { type: 'updateStep', flow: 0, index: 0, patch: { until: 'response', value: '/api/search' } });
    expect(steps(d4)[0]).toMatchObject({ kind: 'wait', until: 'response', value: '/api/search' });
    expect(steps(d4)[0]!.error).toBeUndefined();

    d4 = reduceDraft(d4, { type: 'updateStep', flow: 0, index: 0, patch: { until: 'disappears' } });
    expect(steps(d4)[0]!.until).toBe('disappears');
    expect(steps(d4)[0]!.value).toBeUndefined();

    d4 = reduceDraft(d4, { type: 'updateStep', flow: 0, index: 0, patch: { until: null } });
    expect(steps(d4)[0]!.until).toBeUndefined();
    expect(steps(d4)[0]!.value).toBe('1000');
    expect(steps(d4)[0]!.error).toBeUndefined();

    // Changing kind away from wait(networkidle) strips networkidle
    let d5 = reduceDraft(withFields(), { type: 'addStep', step: { kind: 'wait', until: 'networkidle' } });
    d5 = reduceDraft(d5, { type: 'updateStep', flow: 0, index: 0, patch: { kind: 'agent' } });
    expect(steps(d5)[0]!.until).toBeUndefined();
  });

  it('round-trips flows through draftToRecipe, loadRecipe, and draftFromRecipe', () => {
    let draft = reduceDraft(withFields(), { type: 'addStep', step: { kind: 'click', target: { selectors: [accept] }, optional: true } });
    draft = reduceDraft(draft, { type: 'addStep', step: { kind: 'fill', target: { selectors: [input] }, value: '{q}', window: 'popup' } });
    draft = reduceDraft(draft, { type: 'addStep', step: { kind: 'await-user', target: { selectors: [accept] }, until: 'disappears' } });
    draft = reduceDraft(draft, { type: 'updateStep', flow: 0, index: 2, patch: { label: 'Log in', timeoutMs: 60000 } });
    const recipe = loadRecipe(draftToRecipe(draft));
    expect(recipe.flows[0]!.steps).toEqual([
      { kind: 'click', target: { selectors: [{ strategy: 'role', value: 'button|Accept all', stability: 'stable' }] }, window: 'same', optional: true },
      { kind: 'fill', target: { selectors: [{ strategy: 'css', value: 'input[name="q"]', stability: 'medium' }] }, value: '{q}', window: 'popup', optional: false },
      { kind: 'await-user', target: { selectors: [{ strategy: 'role', value: 'button|Accept all', stability: 'stable' }] }, until: 'disappears', timeoutMs: 60000, window: 'same', optional: false, label: 'Log in' },
    ]);
    const back = draftFromRecipe(recipe, { q: 'mouse' });
    expect(back.vars.at(-1)).toEqual({ name: 'q', value: 'mouse' });
    expect(back.flows[0]!.steps.map((s) => s.count)).toEqual([null, null, null]);
    expect(back.sequence.custom).toBe(false);
    expect(loadRecipe(draftToRecipe(draftFromRecipe(recipe)))).toEqual(recipe);
  });

  it('starts without flows', () => {
    const draft = emptyDraft({ name: 'x', url: SEARCH, vars: [] });
    expect(draft.flows).toEqual([]);
    expect(draft.activeFlow).toBeNull();
  });

  it('adds, renames, duplicates, selects, and removes flows, keeping the active flow and the sequence', () => {
    let draft = reduceDraft(withFields(), { type: 'addFlow', name: 'setup' });
    draft = reduceDraft(draft, { type: 'addStep', step: { kind: 'click', target: { selectors: [accept] } } });
    draft = reduceDraft(draft, { type: 'addFlow', name: 'search' });
    expect(draft.activeFlow).toBe(1);
    draft = reduceDraft(draft, { type: 'addStep', step: { kind: 'press', value: 'Enter' } });
    expect(draft.flows.map((f) => [f.name, f.steps.length])).toEqual([
      ['setup', 1],
      ['search', 1],
    ]);
    draft = reduceDraft(draft, { type: 'updateFlow', index: 1, patch: { name: 'find' } });
    expect(draft.sequence.blocks).toEqual([{ flow: 'setup' }, { flow: 'find' }, { extract: 'items' }]);
    expect(reduceDraft(draft, { type: 'updateFlow', index: 1, patch: { name: 'setup' } })).toBe(draft);
    draft = reduceDraft(draft, { type: 'duplicateFlow', index: 0 });
    expect(draft.flows.map((f) => f.name)).toEqual(['setup', 'setup-copy', 'find']);
    expect(draft.activeFlow).toBe(1);
    draft = reduceDraft(draft, { type: 'selectFlow', index: 2 });
    draft = reduceDraft(draft, { type: 'removeFlow', index: 0 });
    expect(draft.flows.map((f) => f.name)).toEqual(['setup-copy', 'find']);
    expect(draft.activeFlow).toBe(1);
  });

  it('makes a flow reactive with a trigger, which takes it out of the sequence, and called again', () => {
    let draft = reduceDraft(withFields(), { type: 'addStep', step: { kind: 'click', target: { selectors: [accept] } } });
    draft = reduceDraft(draft, { type: 'setTrigger', index: 0, trigger: { selectors: [accept] } });
    expect(draft.sequence.blocks).toEqual([{ extract: 'items' }]);
    draft = reduceDraft(draft, { type: 'updateFlow', index: 0, patch: { maxRetries: 3, recover: true } });
    expect(draftToRecipe(draft).flows![0]).toMatchObject({ trigger: { appears: { selectors: [{ strategy: 'role', value: 'button|Accept all' }] } }, maxRetries: 3, recover: true });
    draft = reduceDraft(draft, { type: 'updateFlow', index: 0, patch: { trigger: null } });
    expect(draft.flows[0]!.trigger).toBeUndefined();
    expect(draft.flows[0]!.maxRetries).toBeUndefined();
    expect(draft.sequence.blocks).toEqual([{ flow: 'setup' }, { extract: 'items' }]);
  });
});

describe('draft sequence', () => {
  const tables = (draft: Draft, ...names: string[]) => names.reduce((d, name) => reduceDraft(d, { type: 'addTable', name }), draft);

  it('follows the draft while default: a new table is extracted at the end', () => {
    const draft = tables(withFields(), 'details');
    expect(draft.sequence).toEqual({ custom: false, blocks: [{ extract: 'items' }, { extract: 'details' }] });
  });

  it('wraps the driving table and the tables after it in the paginate block', () => {
    let draft = tables(withFields(), 'details');
    draft = reduceDraft(draft, { type: 'setPagination', pagination: { kind: 'next', target: { selectors: [accept] }, limit: 'all', stopRules: [], delayMs: 0, table: 'items' } });
    expect(draft.sequence.blocks).toEqual([{ paginate: { do: [{ extract: 'items' }, { extract: 'details' }] } }]);
    expect(draftToRecipe(draft).steps).toEqual([
      {
        kind: 'paginate',
        mode: 'next',
        target: { selectors: [{ strategy: 'role', value: 'button|Accept all', stability: 'stable' }] },
        limit: 'all',
        stopRules: [],
        delayMs: 0,
        driving: 'items',
        do: [{ kind: 'extract', table: 'items' }, { kind: 'extract', table: 'details' }],
      },
    ]);
  });

  it('becomes custom on a move, reports errors on the offending blocks, and resets to the default', () => {
    let draft = tables(withFields(), 'summary');
    draft = reduceDraft(draft, { type: 'setPagination', pagination: { kind: 'next', target: { selectors: [accept] }, limit: 'all', stopRules: [], delayMs: 0, table: 'items' } });
    // items, then summary inside the paginate block; move summary before it.
    draft = reduceDraft(draft, { type: 'moveBlock', from: [0, 1], to: [0] });
    expect(draft.sequence).toEqual({ custom: true, blocks: [{ extract: 'summary' }, { paginate: { do: [{ extract: 'items' }] } }] });
    expect(draft.sequenceErrors).toEqual([]);
    // Referencing an unknown table inside the paginate block reports an error at [1, 1].
    draft = { ...draft, sequence: { custom: true, blocks: [{ extract: 'summary' }, { paginate: { do: [{ extract: 'items' }, { extract: 'ghost' }] } }] } };
    draft = reduceDraft(draft, { type: 'setName', name: draft.name });
    expect(draft.sequenceErrors).toEqual([
      { path: [1, 1], message: expect.stringContaining('unknown table "ghost"') },
    ]);
    draft = reduceDraft(draft, { type: 'resetSequence' });
    expect(draft.sequence.custom).toBe(false);
    expect(draft.sequenceErrors).toEqual([]);
  });

  it('keeps a custom sequence in step with table and flow renames and removals', () => {
    let draft = reduceDraft(tables(withFields(), 'details'), { type: 'addStep', step: { kind: 'click', target: { selectors: [accept] } } });
    draft = reduceDraft(draft, { type: 'customizeSequence' });
    draft = reduceDraft(draft, { type: 'renameTable', name: 'more-details' });
    draft = reduceDraft(draft, { type: 'updateFlow', index: 0, patch: { name: 'consent' } });
    expect(draft.sequence.blocks).toEqual([{ flow: 'consent' }, { extract: 'items' }, { extract: 'more-details' }]);
    draft = reduceDraft(draft, { type: 'removeTable' });
    draft = reduceDraft(draft, { type: 'removeFlow', index: 0 });
    expect(draft.sequence).toEqual({ custom: true, blocks: [{ extract: 'items' }] });
    expect(draft.sequenceErrors).toEqual([]);
  });

  it('saves no table for a draft that only runs flows', () => {
    const draft = reduceDraft(emptyDraft({ name: 'submit', url: SEARCH, vars: [] }), { type: 'addStep', step: { kind: 'click', target: { selectors: [accept] } } });
    const recipe = draftToRecipe(draft);
    expect(recipe.fields).toBeUndefined();
    expect(recipe.tables).toBeUndefined();
    expect(recipe.steps).toEqual([{ kind: 'call', flow: 'setup' }]);
    expect(loadRecipe(recipe).flows).toHaveLength(1);
  });
});

/** A search page: a form over an empty list. */
function searchPage() {
  return h(
    'html',
    {},
    h('body', {}, h('main', {}, h('form', { method: 'get', role: 'search' }, h('input', { name: 'q', type: 'search', 'aria-label': 'Search' }), h('button', { type: 'submit' }, 'Search')), h('ul', {}))),
  );
}

describe('RecorderController flows', () => {
  it('records a picked element as a click step of the active flow without clicking it', async () => {
    const t = await harness(tier0Snapshot(), withFields());
    const link = descendantsOf(t.page).find((n) => n.tag === 'a')!;
    await t.pick(link);
    await t.send({ kind: 'draft.addStep', step: { kind: 'click' } });
    const [step] = steps(t.controller.draft);
    expect(step).toMatchObject({ kind: 'click', window: 'same', optional: false });
    const st = step!.target!;
    expect('selectors' in st && st.selectors[0]!.count).toBeGreaterThan(0);
    expect('fingerprint' in st && st.fingerprint?.tag).toBe('a');
    expect(t.session.dispatched.filter((m) => (m as { kind: string }).kind === 'click')).toEqual([]);
    expect(t.events.find((e) => e.name === 'recorder.stepAdded')?.payload).toMatchObject({ flow: 'setup', index: 0, kind: 'click' });
  });

  it('adds a pick as an await-user step', async () => {
    const t = await harness(tier0Snapshot(), withFields());
    await t.pick(descendantsOf(t.page).find((n) => n.tag === 'a')!);
    await t.send({ kind: 'draft.addStep', step: { kind: 'await-user', until: 'disappears' } });
    expect(steps(t.controller.draft)[0]).toMatchObject({ kind: 'await-user', until: 'disappears' });
  });

  it('adds a browse-mode step from the page selection and a key press without a target', async () => {
    const t = await harness(searchPage(), emptyDraft({ name: 'search', url: SEARCH, vars: [] }), SEARCH);
    const box = descendantsOf(t.page).find((n) => n.tag === 'input')!;
    const selection = selectionOf(box);
    selection.candidates = selection.candidates.map((c) => ({ ...c, count: 1 }));
    await t.send({ kind: 'draft.addStep', step: { kind: 'fill', value: 'mouse' }, selection });
    await t.send({ kind: 'draft.addStep', step: { kind: 'press', value: 'Enter' }, selection: null });
    expect(steps(t.controller.draft).map((s) => [s.kind, s.value, s.target ? 'target' : 'none'])).toEqual([
      ['fill', 'mouse', 'target'],
      ['press', 'Enter', 'none'],
    ]);
  });

  it('records into the flow the message names, and into the active flow otherwise', async () => {
    const t = await harness(searchPage(), withFields());
    await t.send({ kind: 'draft.addFlow', name: 'consent' });
    await t.send({ kind: 'draft.addFlow', name: 'search' });
    await t.send({ kind: 'draft.addStep', step: { kind: 'press', value: 'Enter' }, selection: null });
    await t.send({ kind: 'draft.addStep', step: { kind: 'press', value: 'Escape' }, selection: null, flow: 0 });
    expect(t.controller.draft.flows.map((f) => [f.name, f.steps.map((s) => s.value)])).toEqual([
      ['consent', ['Escape']],
      ['search', ['Enter']],
    ]);
  });

  it('counts step targets on recount and re-picks a step target with the selection details', async () => {
    const t = await harness(searchPage(), emptyDraft({ name: 'search', url: SEARCH, vars: [] }), SEARCH);
    await t.send({ kind: 'draft.addStep', step: { kind: 'click' }, selection: { ...selectionOf(descendantsOf(t.page).find((n) => n.tag === 'input')!), candidates: [{ strategy: 'css', value: '.gone', stability: 'medium' }] } });
    await t.controller.recount();
    expect(steps(t.controller.draft)[0]!.count).toBe(0);
    const ref = { kind: 'step', flow: 0, index: 0 } as const;
    await t.send({ kind: 'target.edit.start', ref, mode: 'pick' });
    expect(t.controller.state.targetEdit).toMatchObject({ ref, phase: 'picking', title: 'Target for setup · step 1', strip: 'Picking target for setup · step 1', use: 'Use for step' });
    const before = JSON.stringify(t.controller.draft.tables);
    await t.pick(descendantsOf(t.page).find((n) => n.tag === 'button')!);
    const edit = t.controller.state.targetEdit!;
    expect(edit.phase).toBe('picked');
    expect(edit.selection!.tag).toBe('button');
    expect(edit.selection!.candidates.length).toBeGreaterThan(1);
    expect(edit.selection!.candidates.every((c) => c.count !== undefined && c.hit !== undefined)).toBe(true);
    // A page scope pick touches no table state and makes no selection.
    expect(t.controller.state.selected).toBeNull();
    expect(JSON.stringify(t.controller.draft.tables)).toBe(before);
    await t.send({ kind: 'inspect.primary', index: 1 });
    const highlighted = edit.selection!.candidates[1]!;
    await t.send({ kind: 'target.edit.apply', ref, by: 'selection' });
    expect(t.controller.state.targetEdit).toBeNull();
    const step = steps(t.controller.draft)[0]!;
    const st = step.target!;
    expect('selectors' in st && st.selectors[0]).toMatchObject({ strategy: highlighted.strategy, value: highlighted.value });
    expect(step.count).toBe(1);
    expect('fingerprint' in st && st.fingerprint?.tag).toBe('button');
  });

  it('keeps the previous target when the pick is cancelled', async () => {
    const t = await harness(searchPage(), emptyDraft({ name: 'search', url: SEARCH, vars: [] }), SEARCH);
    await t.send({ kind: 'draft.addStep', step: { kind: 'click' }, selection: selectionOf(descendantsOf(t.page).find((n) => n.tag === 'input')!) });
    const target = steps(t.controller.draft)[0]!.target;
    await t.send({ kind: 'target.edit.start', ref: { kind: 'step', flow: 0, index: 0 }, mode: 'pick' });
    await t.send({ kind: 'picker.cancel' });
    expect(t.controller.state.targetEdit).toBeNull();
    expect(steps(t.controller.draft)[0]!.target).toEqual(target);
  });

  it('keeps a fill step value, window, optional flag, and label when its target changes', async () => {
    const t = await harness(searchPage(), emptyDraft({ name: 'search', url: SEARCH, vars: [] }), SEARCH);
    const box = descendantsOf(t.page).find((n) => n.tag === 'input')!;
    await t.send({ kind: 'draft.addStep', step: { kind: 'fill', value: 'x' }, selection: selectionOf(box) });
    await t.send({ kind: 'draft.updateStep', flow: 0, index: 0, patch: { value: '{password}', optional: true, label: 'pw' } });
    const ref = { kind: 'step', flow: 0, index: 0 } as const;
    await t.send({ kind: 'target.edit.start', ref, mode: 'pick' });
    await t.pick(box);
    await t.send({ kind: 'target.edit.apply', ref, by: 'selection' });
    expect(steps(t.controller.draft)[0]).toMatchObject({ kind: 'fill', value: '{password}', optional: true, label: 'pw', window: 'same' });
  });

  it('counts typed selector text and puts the typed selector first', async () => {
    const t = await harness(searchPage(), emptyDraft({ name: 'search', url: SEARCH, vars: [] }), SEARCH);
    await t.send({ kind: 'draft.addStep', step: { kind: 'click' }, selection: selectionOf(descendantsOf(t.page).find((n) => n.tag === 'button')!) });
    const prevTarget = steps(t.controller.draft)[0]!.target!;
    const previous = 'selectors' in prevTarget ? prevTarget.selectors : [];
    const ref = { kind: 'step', flow: 0, index: 0 } as const;
    await t.send({ kind: 'target.edit.start', ref, mode: 'type' });
    expect(t.controller.state.targetEdit).toMatchObject({ phase: 'typing' });
    expect(await t.send({ kind: 'target.edit.count', ref, selector: 'css=form button' })).toEqual({ kind: 'inspect.countResult', count: 1 });
    expect(await t.send({ kind: 'target.edit.count', ref, selector: 'css=.nothing' })).toEqual({ kind: 'inspect.countResult', count: 0 });
    expect(await t.send({ kind: 'target.edit.count', ref, selector: 'css=form *' })).toEqual({ kind: 'inspect.countResult', count: 2 });
    expect(await t.send({ kind: 'target.edit.count', ref, selector: 'css=[[[' })).toMatchObject({ kind: 'inspect.countResult', count: 0, error: expect.stringContaining('invalid selector') });
    await t.send({ kind: 'target.edit.apply', ref, by: 'selector', selector: 'css=form button' });
    const nextTarget = steps(t.controller.draft)[0]!.target!;
    const selectors = 'selectors' in nextTarget ? nextTarget.selectors : [];
    expect(selectors[0]).toEqual({ strategy: 'css', value: 'form button', stability: 'medium', count: 1 });
    expect(selectors.slice(1).map((c) => c.value)).toEqual(previous.filter((c) => c.value !== 'form button').map((c) => c.value));
    expect(t.controller.state.targetEdit).toBeNull();
  });

  it('applies a typed selector that matches nothing', async () => {
    const t = await harness(searchPage(), emptyDraft({ name: 'search', url: SEARCH, vars: [] }), SEARCH);
    await t.send({ kind: 'draft.addStep', step: { kind: 'click' }, selection: selectionOf(descendantsOf(t.page).find((n) => n.tag === 'button')!) });
    const ref = { kind: 'step', flow: 0, index: 0 } as const;
    await t.send({ kind: 'target.edit.start', ref, mode: 'type' });
    await t.send({ kind: 'target.edit.apply', ref, by: 'selector', selector: '.later' });
    const lt = steps(t.controller.draft)[0]!.target!;
    expect('selectors' in lt && lt.selectors[0]).toMatchObject({ value: '.later', count: 0 });
    expect(steps(t.controller.draft)[0]!.count).toBe(0);
  });

  it('edits a reactive trigger and the paginate target with the same editor', async () => {
    const t = await harness(searchPage(), withFields());
    await t.send({ kind: 'draft.addStep', step: { kind: 'press', value: 'Enter' }, selection: null });
    await t.send({ kind: 'draft.updateFlow', index: 0, patch: { name: 'login-wall' } });
    await t.send({ kind: 'draft.setTrigger', index: 0, selection: selectionOf(descendantsOf(t.page).find((n) => n.tag === 'input')!) });
    const trigger = { kind: 'trigger', flow: 0 } as const;
    await t.send({ kind: 'target.edit.start', ref: trigger, mode: 'pick' });
    expect(t.controller.state.targetEdit).toMatchObject({ title: 'Trigger for login-wall', strip: 'Picking trigger for login-wall', use: 'Use for trigger' });
    await t.pick(descendantsOf(t.page).find((n) => n.tag === 'button')!);
    await t.send({ kind: 'target.edit.apply', ref: trigger, by: 'selection' });
    expect(t.controller.draft.flows[0]!.trigger!.fingerprint?.tag).toBe('button');

    await t.pick(descendantsOf(t.page).find((n) => n.tag === 'button')!);
    await t.send({ kind: 'draft.markPagination' });
    const pagination = { kind: 'pagination' } as const;
    await t.send({ kind: 'target.edit.start', ref: pagination, mode: 'type' });
    expect(t.controller.state.targetEdit).toMatchObject({ title: 'Pagination target', strip: 'Picking pagination target', use: 'Use for pagination' });
    await t.send({ kind: 'target.edit.apply', ref: pagination, by: 'selector', selector: 'css=form button' });
    expect(t.controller.draft.pagination!.target!.selectors[0]).toMatchObject({ value: 'form button', count: 1 });
  });

  it('sets a trigger from the trigger editor pick', async () => {
    const t = await harness(searchPage(), withFields());
    await t.send({ kind: 'draft.addStep', step: { kind: 'press', value: 'Enter' }, selection: null });
    await t.send({ kind: 'draft.pickTrigger', index: 0 });
    expect(t.controller.state.pickTrigger).toBe(0);
    await t.pick(descendantsOf(t.page).find((n) => n.tag === 'button')!);
    expect(t.controller.state.pickTrigger).toBeNull();
    expect(t.controller.draft.flows[0]!.trigger!.selectors[0]).toMatchObject({ value: expect.stringContaining('Search') });
    expect(t.controller.draft.sequence.blocks).toEqual([{ extract: 'items' }]);
  });

  it('replays one step and a whole flow on the live page and reports them', async () => {
    const box = descendantsOf(annotate(searchPage())).find((n) => n.tag === 'input')!;
    const ready = await harness(searchPage(), withFields());
    await ready.send({ kind: 'draft.addStep', step: { kind: 'fill', value: '{q}' }, selection: selectionOf(box) });
    await ready.send({ kind: 'draft.setVar', name: 'q', value: 'mouse' });
    const ok = (await ready.send({ kind: 'draft.replayStep', index: 0 })) as HostMessage & { kind: 'step.replayResult' };
    expect(ok).toMatchObject({ ok: true, message: 'replayed step 1 (fill)' });
    const [live] = await ready.session.resolve({ strategy: 'css', value: 'input', stability: 'medium' });
    expect(await ready.session.read(live!, { attr: 'value', mode: 'text' })).toBe('mouse');
    expect(ready.events.find((e) => e.name === 'recorder.stepReplayed')?.payload).toEqual({ flow: 'setup', index: 0, kind: 'fill', ok: true, message: 'replayed step 1 (fill)' });
    const flow = (await ready.send({ kind: 'draft.replayFlow', index: 0 })) as HostMessage & { kind: 'step.replayResult' };
    expect(flow).toMatchObject({ ok: true, message: 'replayed flow setup (1 step)' });
  });

  it('reports a failed replay without throwing', async () => {
    const t = await harness(searchPage(), withFields());
    await t.send({ kind: 'draft.addStep', step: { kind: 'click' }, selection: { ...selectionOf(descendantsOf(t.page).find((n) => n.tag === 'button')!), candidates: [{ strategy: 'css', value: '.gone', stability: 'medium' }] } });
    const reply = (await t.send({ kind: 'draft.replayStep', index: 0 })) as HostMessage & { kind: 'step.replayResult' };
    expect(reply.ok).toBe(false);
    expect(reply.message).toMatch(/step 1 failed: .*found no element/);
  });

  it('replays the flows before a table so a gated field counts again', async () => {
    const gate = h('html', {}, h('body', {}, h('button', { id: 'accept' }, 'Accept all')));
    const t = await harness(gate, withFields(), undefined, { on: { click: () => tier0Snapshot() } });
    await t.send({ kind: 'draft.addStep', step: { kind: 'click' }, selection: selectionOf(descendantsOf(annotate(gate)).find((n) => n.tag === 'button')!) });
    await t.controller.recount();
    expect(t.controller.draft.tables[0]!.fields[0]!.count).toBe(0);
    const reply = (await t.send({ kind: 'draft.replayFlowsBefore', table: 0 })) as HostMessage & { kind: 'step.replayResult' };
    expect(reply).toMatchObject({ ok: true, message: 'replayed setup' });
    expect(t.controller.draft.tables[0]!.fields[0]!.count).toBeGreaterThan(0);
  });

  it('marks pagination into a paginate block driven by the active table', async () => {
    const dom = h('html', {}, h('body', {}, h('main', {}, h('h1', {}, 'x')), h('nav', {}, h('a', { class: 'next', href: '/catalog?page=2' }, 'Next'))));
    const t = await harness(dom, withFields());
    await t.pick(descendantsOf(t.page).find((n) => n.tag === 'a')!);
    await t.send({ kind: 'draft.markPagination' });
    expect(t.controller.draft.pagination).toMatchObject({ kind: 'next', table: 'items' });
    expect(t.controller.draft.sequence.blocks).toEqual([{ paginate: { do: [{ extract: 'items' }] } }]);
    expect(t.controller.state.panel.collapsed.steps).toBe(false);
  });

  it('moves blocks, customizes, and resets the sequence through messages', async () => {
    const t = await harness(searchPage(), withFields());
    await t.send({ kind: 'draft.addStep', step: { kind: 'press', value: 'Enter' }, selection: null });
    await t.send({ kind: 'sequence.move', from: [0], to: [1] });
    expect(t.controller.draft.sequence).toEqual({ custom: true, blocks: [{ extract: 'items' }, { flow: 'setup' }] });
    await t.send({ kind: 'sequence.reset' });
    expect(t.controller.draft.sequence.custom).toBe(false);
    await t.send({ kind: 'sequence.customize' });
    expect(t.controller.draft.sequence).toEqual({ custom: true, blocks: [{ flow: 'setup' }, { extract: 'items' }] });
  });
});

describe('RecorderController downloads', () => {
  it('turns a browse-recorded click into a download step when a download follows, and tells the panel', async () => {
    const t = await harness(searchPage(), emptyDraft({ name: 'search', url: SEARCH, vars: [] }), SEARCH);
    const button = descendantsOf(t.page).find((n) => n.tag === 'button')!;
    await t.send({ kind: 'draft.addStep', step: { kind: 'click' }, selection: { ...selectionOf(button), candidates: [{ strategy: 'css', value: 'button', stability: 'medium', count: 1 }] } });
    t.session.startDownload('http://127.0.0.1:4777/report.csv', { name: 'report.csv', bytes: 4 });
    await expect.poll(() => steps(t.controller.draft)[0]!.kind).toBe('download');
    const pt = steps(t.controller.draft)[0]!.target!;
    expect('selectors' in pt && pt.selectors[0]!.value).toBe('button');
    expect(t.events.find((e) => e.name === 'recorder.download')?.payload).toEqual({ file: '/downloads/report.csv', name: 'report.csv', url: 'http://127.0.0.1:4777/report.csv', bytes: 4 });
    expect(t.session.dispatchedOf('download.saved')).toEqual([{ kind: 'download.saved', name: 'report.csv', file: '/downloads/report.csv' }]);
  });

  it('keeps a picked click step a click when a download follows', async () => {
    const t = await harness(tier0Snapshot(), withFields());
    await t.pick(descendantsOf(t.page).find((n) => n.tag === 'a')!);
    await t.send({ kind: 'draft.addStep', step: { kind: 'click' } });
    t.session.startDownload('http://127.0.0.1:4777/a.csv', { name: 'a.csv' });
    await expect.poll(() => t.session.dispatchedOf('download.saved').length).toBe(1);
    expect(steps(t.controller.draft)[0]!.kind).toBe('click');
  });

  it('shows the panel on a blank page when the start URL downloads, and adds a targetless download step', async () => {
    const t = await harness(searchPage(), emptyDraft({ name: 'deck', url: SEARCH, vars: [] }), SEARCH, { download: { name: 'deck.pdf', bytes: 9 } });
    expect(t.session.currentUrl).toBe('about:blank');
    expect(t.session.evaluated).toHaveLength(1);
    expect(t.session.evaluated[0]!.url).toBe('about:blank');
    expect(t.session.evaluated[0]!.source).toContain('__webscoopBlank = true');
    await expect.poll(() => t.controller.state.startDownload).toEqual({ name: 'deck.pdf', file: '/downloads/deck.pdf' });
    await t.send({ kind: 'draft.addDownloadStep' });
    expect(t.controller.draft.flows).toHaveLength(1);
    expect(steps(t.controller.draft)).toEqual([expect.objectContaining({ kind: 'download', window: 'same' })]);
    expect(steps(t.controller.draft)[0]!.target).toBeUndefined();
  });
});

describe('RecorderController windows', () => {
  const MAIN = 'http://127.0.0.1:4777/catalog?tier=0';
  const LOGIN = 'http://127.0.0.1:4777/spa/login';
  const main = () => h('html', {}, h('body', {}, h('button', { id: 'login' }, 'Log in')));
  const popupDom = () => h('html', {}, h('body', {}, h('input', { id: 'user', name: 'user' })));

  async function withPopup() {
    const t = await harness(main(), withFields(), MAIN, { on: { click: () => ({ popup: '/spa/login' }) } }, { [LOGIN]: { dom: popupDom() } });
    await t.session.click((await t.session.resolve({ strategy: 'id', value: 'login', stability: 'stable' }))[0]!);
    await t.controller.idle();
    return { ...t, popup: t.browser.popups[0]! };
  }

  it('gives the panel to a popup when it opens and the rail to the main window', async () => {
    const t = await withPopup();
    expect(t.controller.state).toMatchObject({ panelMode: 'owner', popup: true, url: LOGIN });
    expect(t.session.dispatchedOf('panel.mode').at(-1)).toEqual({ kind: 'panel.mode', mode: 'rail', popup: false });
    expect(t.popup.dispatchedOf('draft.state').length).toBeGreaterThan(0);
    // The main window is answered with its mode, not the draft.
    expect(await t.send({ kind: 'draft.addFlow' })).toEqual({ kind: 'panel.mode', mode: 'rail', popup: false });
    expect(t.controller.draft.flows).toEqual([]);
  });

  it('records steps in the popup with window popup', async () => {
    const t = await withPopup();
    const user = descendantsOf(annotate(popupDom())).find((n) => n.tag === 'input')!;
    await t.popup.callHost({ kind: 'draft.addStep', step: { kind: 'fill', value: 'u' }, selection: selectionOf(user) });
    expect(steps(t.controller.draft)[0]).toMatchObject({ kind: 'fill', value: 'u', window: 'popup' });
  });

  it('hands the panel back to the opener when the popup closes', async () => {
    const t = await withPopup();
    await t.popup.userClose();
    await t.controller.idle();
    expect(t.controller.state).toMatchObject({ panelMode: 'owner', popup: false, url: MAIN });
    const user = descendantsOf(annotate(main())).find((n) => n.tag === 'button')!;
    await t.send({ kind: 'draft.addStep', step: { kind: 'click' }, selection: selectionOf(user) });
    expect(steps(t.controller.draft)[0]).toMatchObject({ window: 'same' });
  });

  it('moves the panel on a real press in another window', async () => {
    const t = await withPopup();
    const reply = (await t.send({ kind: 'window.activity' })) as HostMessage;
    expect(reply.kind).toBe('draft.state');
    expect(t.controller.state.popup).toBe(false);
    expect(t.popup.dispatchedOf('panel.mode').at(-1)).toEqual({ kind: 'panel.mode', mode: 'strip', popup: true });
    await t.popup.callHost({ kind: 'window.activity' });
    expect(t.controller.state.popup).toBe(true);
  });

  it('re-picks a popup step in the newest open popup, which takes the panel', async () => {
    const t = await withPopup();
    const user = descendantsOf(annotate(popupDom())).find((n) => n.tag === 'input')!;
    await t.popup.callHost({ kind: 'draft.addStep', step: { kind: 'fill', value: 'u' }, selection: selectionOf(user) });
    expect(t.controller.state.popups).toBe(1);
    await t.send({ kind: 'window.activity' });
    expect(t.controller.state.popup).toBe(false);
    const ref = { kind: 'step', flow: 0, index: 0 } as const;
    expect(await t.send({ kind: 'target.edit.start', ref, mode: 'pick' })).toEqual({ kind: 'panel.mode', mode: 'rail', popup: false });
    expect(t.controller.state).toMatchObject({ popup: true, targetEdit: { phase: 'picking' } });
    expect(t.popup.dispatchedOf('draft.state').at(-1)).toMatchObject({ state: { targetEdit: { phase: 'picking' } } });
    await t.popup.callHost({ kind: 'picker.select', url: LOGIN, selection: selectionOf(user), snapshot: popupDom() });
    expect(t.controller.state.targetEdit!.selection!.candidates[0]).toMatchObject({ count: 1, hit: true });
    await t.popup.callHost({ kind: 'target.edit.apply', ref, by: 'selection' });
    expect(steps(t.controller.draft)[0]).toMatchObject({ value: 'u', window: 'popup' });
  });

  it('refuses to re-pick a popup step while no popup is open', async () => {
    const t = await withPopup();
    const user = descendantsOf(annotate(popupDom())).find((n) => n.tag === 'input')!;
    await t.popup.callHost({ kind: 'draft.addStep', step: { kind: 'press', value: 'Tab' }, selection: null });
    await t.popup.callHost({ kind: 'draft.addStep', step: { kind: 'press', value: 'Tab' }, selection: null });
    await t.popup.callHost({ kind: 'draft.addStep', step: { kind: 'fill', value: 'u' }, selection: selectionOf(user) });
    await t.popup.userClose();
    await t.controller.idle();
    expect(t.controller.state.popups).toBe(0);
    await t.send({ kind: 'target.edit.start', ref: { kind: 'step', flow: 0, index: 2 }, mode: 'pick' });
    expect(t.controller.state.error).toBe('popup not open — replay steps 1–2 first');
    expect(t.controller.state.targetEdit).toBeNull();
  });
});

describe('agent steps in the recorder', () => {
  const REPORT = 'https://h.test/report';
  const reportPage = () => ({
    dom: h('html', {}, h('body', {}, h('a', { id: 'pdf', href: '#' }, 'Get the PDF'))),
    on: { click: (el: { attrs: Record<string, string> } | null) => (el?.attrs.id === 'pdf' ? { download: { url: '/r.pdf', name: 'r.pdf', bytes: 3 } } : undefined) },
  });

  it('adds an agent step with an empty goal, which blocks saving with an inline error', async () => {
    const t = await harness(tier0Snapshot(), withFields());
    await t.send({ kind: 'draft.addAgentStep' });
    expect(steps(t.controller.draft)).toEqual([expect.objectContaining({ kind: 'agent', goal: '', window: 'same', optional: false })]);
    expect(steps(t.controller.draft)[0]!.target).toBeUndefined();
    expect(steps(t.controller.draft)[0]!.error).toContain('needs a goal');
    expect(t.events.map((e) => e.name)).toContain('recorder.stepAdded');
    const saved = (await t.send({ kind: 'save.request' })) as HostMessage & { kind: 'save.result' };
    expect(saved.ok).toBe(false);
    expect(t.storage.files.size).toBe(0);
  });

  it('edits the goal, entry, turn cap, until, and save-as value, and saves the step', async () => {
    const t = await harness(tier0Snapshot(), withFields());
    await t.send({ kind: 'draft.addAgentStep' });
    await t.send({ kind: 'draft.updateStep', index: 0, patch: { goal: 'Download the PDF', until: 'download' } });
    expect(steps(t.controller.draft)[0]!.error).toBeUndefined();
    await t.send({ kind: 'draft.updateStep', index: 0, patch: { llm: 'smart', maxTurns: 8, value: 'report.pdf' } });
    const saved = (await t.send({ kind: 'save.request' })) as HostMessage & { kind: 'save.result' };
    expect(saved.ok).toBe(true);
    const stored = JSON.parse(t.storage.files.get(withFields().name)!);
    expect(stored.flows[0].steps).toEqual([expect.objectContaining({ kind: 'agent', goal: 'Download the PDF', until: 'download', llm: 'smart', maxTurns: 8, value: 'report.pdf' })]);
    expect(stored.flows[0].steps[0]).not.toHaveProperty('target');
    expect(draftFromRecipe(loadRecipe(stored)).flows[0]!.steps[0]).toMatchObject({ kind: 'agent', goal: 'Download the PDF', llm: 'smart', maxTurns: 8 });
    // Clearing the entry and the cap removes them.
    await t.send({ kind: 'draft.updateStep', index: 0, patch: { llm: null, maxTurns: null } });
    expect(steps(t.controller.draft)[0]).not.toHaveProperty('llm');
    expect(steps(t.controller.draft)[0]).not.toHaveProperty('maxTurns');
  });

  it('saves until appears with a typed target and scope site; a missing target blocks saving', async () => {
    const t = await harness(tier0Snapshot(), withFields());
    await t.send({ kind: 'draft.addAgentStep' });
    await t.send({ kind: 'draft.updateStep', index: 0, patch: { goal: 'Send the contact form', until: 'appears', scope: 'site' } });
    expect(steps(t.controller.draft)[0]!.error).toContain('needs a target for until appears');
    const blocked = (await t.send({ kind: 'save.request' })) as HostMessage & { kind: 'save.result' };
    expect(blocked.ok).toBe(false);
    expect(t.storage.files.size).toBe(0);
    const ref = { kind: 'step', flow: 0, index: 0 } as const;
    await t.send({ kind: 'target.edit.start', ref, mode: 'type' });
    await t.send({ kind: 'target.edit.apply', ref, by: 'selector', selector: '.thanks' });
    expect(steps(t.controller.draft)[0]!.error).toBeUndefined();
    const saved = (await t.send({ kind: 'save.request' })) as HostMessage & { kind: 'save.result' };
    expect(saved.ok).toBe(true);
    const stored = JSON.parse(t.storage.files.get(withFields().name)!);
    expect(stored.flows[0].steps[0]).toMatchObject({ kind: 'agent', until: 'appears', scope: 'site', target: { selectors: [expect.objectContaining({ value: '.thanks' })] } });
    expect(draftFromRecipe(loadRecipe(stored)).flows[0]!.steps[0]).toMatchObject({ until: 'appears', scope: 'site' });
    // Leaving appears drops the target; scope page is not written.
    await t.send({ kind: 'draft.updateStep', index: 0, patch: { until: 'download', scope: 'page' } });
    expect(steps(t.controller.draft)[0]).not.toHaveProperty('target');
    expect(steps(t.controller.draft)[0]).not.toHaveProperty('scope');
    const plain = draftToRecipe(t.controller.draft).flows![0]!.steps[0]!;
    expect(plain).not.toHaveProperty('scope');
    expect(plain).not.toHaveProperty('target');
  });

  it('declares the variables a goal uses', async () => {
    const t = await harness(tier0Snapshot(), withFields());
    await t.send({ kind: 'draft.addAgentStep' });
    await t.send({ kind: 'draft.updateStep', index: 0, patch: { goal: 'Find {topic}' } });
    expect(t.controller.draft.vars.map((v) => v.name)).toContain('topic');
    expect(draftToRecipe(t.controller.draft).vars?.map((v) => v.name)).toContain('topic');
  });

  it('replays an agent step on the live page with the host model and reports the end reason', async () => {
    const llm = new MockLlm({ responses: [{ reply: JSON.stringify({ action: 'click', ref: 'e1', reason: 'the link' }) }] });
    const draft = emptyDraft({ name: 'grab', url: REPORT, vars: [] });
    const t = await harness(reportPage().dom, draft, REPORT, { on: reportPage().on }, {}, { llmFor: () => llm });
    await t.send({ kind: 'draft.addAgentStep' });
    await t.send({ kind: 'draft.updateStep', index: 0, patch: { goal: 'Get the PDF', until: 'download' } });
    const result = (await t.send({ kind: 'draft.replayStep', index: 0 })) as HostMessage & { kind: 'step.replayResult' };
    expect(result).toMatchObject({ ok: true, message: 'replayed step 1 (agent): download after 1 turn' });
    expect(llm.requests).toHaveLength(1);
  });

  it('cannot replay an agent step without a model', async () => {
    const t = await harness(reportPage().dom, emptyDraft({ name: 'grab', url: REPORT, vars: [] }), REPORT, { on: reportPage().on });
    await t.send({ kind: 'draft.addAgentStep' });
    await t.send({ kind: 'draft.updateStep', index: 0, patch: { goal: 'Get the PDF' } });
    const result = (await t.send({ kind: 'draft.replayStep', index: 0 })) as HostMessage & { kind: 'step.replayResult' };
    expect(result.ok).toBe(false);
    expect(result.message).toContain('no language model');
  });

  it('replays an agent step that stops before submit and reports "stopped before submit"', async () => {
    const llm = new MockLlm({ responses: [{ reply: JSON.stringify({ action: 'click', ref: 'e1', reason: 'order' }) }] });
    const dom = h('html', {}, h('body', {}, h('form', { method: 'post' }, h('button', { id: 'place' }, 'Place order'))));
    const draft = emptyDraft({ name: 'checkout', url: 'https://shop.test/checkout', vars: [] });
    const t = await harness(dom, draft, 'https://shop.test/checkout', {}, {}, { llmFor: () => llm });
    await t.send({ kind: 'draft.addAgentStep' });
    await t.send({ kind: 'draft.updateStep', index: 0, patch: { goal: 'Place order' } });
    const result = (await t.send({ kind: 'draft.replayStep', index: 0 })) as HostMessage & { kind: 'step.replayResult' };
    expect(result).toMatchObject({ ok: true, message: 'stopped before submit' });
    expect(t.browser.clicks).toHaveLength(0);
  });

  it('adds manual steps of any kind with per-kind defaults via draft.addStep (selection: null)', async () => {
    const t = await harness(tier0Snapshot(), withFields());
    for (const kind of ['wait', 'press', 'await-user', 'agent', 'click', 'fill', 'download'] as const) {
      await t.send({ kind: 'draft.addStep', step: { kind }, selection: null });
    }
    const added = steps(t.controller.draft);
    expect(added.map((s) => s.kind)).toEqual(['wait', 'press', 'await-user', 'agent', 'click', 'fill', 'download']);
    expect(added[0]).toMatchObject({ kind: 'wait', value: '1000' });
    expect(added[0]!.error).toBeUndefined();
    expect(added[1]).toMatchObject({ kind: 'press', value: 'Enter' });
    expect(added[1]!.error).toBeUndefined();
    expect(added[2]).toMatchObject({ kind: 'await-user', until: 'appears' });
    expect(added[3]).toMatchObject({ kind: 'agent', goal: '' });
    expect(added[5]).toMatchObject({ kind: 'fill', value: '' });
    expect(added[6]!.error).toBeUndefined();
  });

  it('surfaces a loading-state suggestion on recorder.loadingDetected, inserts wait (disappears) on accept, and clears on dismiss', async () => {
    const t = await harness(tier0Snapshot(), withFields());
    await t.send({ kind: 'draft.addStep', step: { kind: 'click' }, selection: null });
    await t.send({ kind: 'draft.addStep', step: { kind: 'press', value: 'Enter' }, selection: null });
    const fp = { tag: 'div', textSample: '', attrs: { class: 'search-spinner' }, ancestors: ['body'], bbox: { x: 0, y: 0, w: 24, h: 24 } };
    await t.send({
      kind: 'recorder.loadingDetected',
      selectors: [{ strategy: 'css', value: '.search-spinner', stability: 'medium' }],
      fingerprint: fp,
      durationMs: 300,
      afterStepIndex: 0,
    });
    expect(t.controller.state.loadingSuggestion).toMatchObject({ flow: 0, afterStepIndex: 0, durationMs: 300 });

    // Accept inserts wait (disappears) at index 1 (right after step 0) and clears suggestion
    await t.send({ kind: 'draft.acceptLoadingSuggestion' });
    expect(t.controller.state.loadingSuggestion).toBeNull();
    expect(steps(t.controller.draft).map((s) => s.kind)).toEqual(['click', 'wait', 'press']);
    expect(steps(t.controller.draft)[1]).toMatchObject({
      kind: 'wait',
      until: 'disappears',
      target: { selectors: [expect.objectContaining({ value: '.search-spinner' })] },
    });

    // Dismiss clears suggestion without adding a step
    await t.send({
      kind: 'recorder.loadingDetected',
      selectors: [{ strategy: 'css', value: '.search-spinner', stability: 'medium' }],
      fingerprint: fp,
      durationMs: 250,
      afterStepIndex: null,
    });
    expect(t.controller.state.loadingSuggestion).not.toBeNull();
    await t.send({ kind: 'draft.dismissLoadingSuggestion' });
    expect(t.controller.state.loadingSuggestion).toBeNull();
    expect(steps(t.controller.draft)).toHaveLength(3);
  });
});
