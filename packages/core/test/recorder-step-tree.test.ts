import { describe, expect, it } from 'vitest';
import {
  defaultStepForKind,
  draftFromRecipe,
  draftToRecipe,
  emptyDraft,
  enclosingScopeAt,
  listUsageCount,
  reduceDraft,
  stepAtPath,
  stepScopeErrors,
  tableEnclosingScope,
  validateRecipe,
  RecorderController,
  type Draft,
  type DraftStep,
  type ProtocolCandidate,
} from '../src';
import { FakeBrowser, h } from '../src/testing';
import type { StoragePort } from '../src/ports';

const noopStorage: StoragePort = {
  list: async () => [],
  load: async () => {
    throw new Error('not found');
  },
  save: async () => {},
};

const css = (value: string): ProtocolCandidate => ({ strategy: 'css', value, stability: 'medium' });

function baseDraft(): Draft {
  return emptyDraft({ name: 'sku-test', url: 'https://shop.test/p/1', vars: [] });
}

describe('recorder step-tree mutations & scope validation (Task 1.1)', () => {
  it('supports nested insertStepAt, updateStepAt, toggleStepDisabledAt, moveStepAt, and removeStepAt', () => {
    let d = baseDraft();
    d = reduceDraft(d, { type: 'addList', list: { name: 'colors', selectors: [css('.color')], exclude: [] } });
    d = reduceDraft(d, {
      type: 'insertStepAt',
      owner: 'main',
      at: 0,
      step: {
        kind: 'each',
        list: 'colors',
        as: 'color',
        index: 'ci',
        optional: false,
        do: [],
        window: 'same',
        count: null,
      },
    });
    expect(d.stepsCustom).toBe(true);
    expect(d.steps[0]?.kind).toBe('each');

    // Insert click $color inside each.do
    d = reduceDraft(d, {
      type: 'insertStepAt',
      owner: 'main',
      parentPath: [0],
      branch: 'do',
      step: { kind: 'click', target: { ref: '$color' }, window: 'same', optional: false, count: null },
    });
    // Insert if inside each.do
    d = reduceDraft(d, {
      type: 'insertStepAt',
      owner: 'main',
      parentPath: [0],
      branch: 'do',
      step: defaultStepForKind('if', d),
    });
    expect(stepAtPath(d.steps, [0, 'do', 0])?.kind).toBe('click');
    expect(stepAtPath(d.steps, [0, 'do', 1])?.kind).toBe('if');

    // Enclosing scope inside each.do sees color and ci
    expect(enclosingScopeAt(d.steps, [0, 'do', 0])).toMatchObject({ elements: ['color'], indices: ['ci'] });

    // Enable else branch & toggle disabled
    d = reduceDraft(d, { type: 'updateStepAt', owner: 'main', path: [0, 'do', 1], patch: { hasElse: true } });
    expect(stepAtPath(d.steps, [0, 'do', 1])?.else).toEqual([]);
    d = reduceDraft(d, { type: 'toggleStepDisabledAt', owner: 'main', path: [0, 'do', 0] });
    expect(stepAtPath(d.steps, [0, 'do', 0])?.disabled).toBe(true);

    // Refuses moving an `each` into its own `do` body
    const beforeSelfMove = d.steps;
    d = reduceDraft(d, { type: 'moveStepAt', owner: 'main', from: [0], toParentPath: [0], toBranch: 'do', toIndex: 0 });
    expect(d.steps).toEqual(beforeSelfMove);

    // Dragging `click $color` outside the `each` loop triggers an out-of-scope inline error
    d = reduceDraft(d, { type: 'moveStepAt', owner: 'main', from: [0, 'do', 0], toParentPath: [], toIndex: 0 });
    expect(d.steps[0]?.kind).toBe('click');
    expect(d.steps[0]?.error).toMatch(/\$color/);
    expect(stepScopeErrors(d.steps).get('0')).toMatch(/\$color/);

    // Remove the out-of-scope step
    d = reduceDraft(d, { type: 'removeStepAt', owner: 'main', path: [0] });
    expect(d.steps[0]?.kind).toBe('each');
  });

  it('round-trips nested step trees, lists, and cross-scope fields through draftToRecipe / draftFromRecipe', () => {
    let d = baseDraft();
    d = reduceDraft(d, { type: 'addList', list: { name: 'colors', selectors: [css('.color')], exclude: [] } });
    d = reduceDraft(d, {
      type: 'addField',
      field: { name: 'idx', type: 'text', scope: 'page', selectors: [], value: '{ci}' },
    });
    d = reduceDraft(d, {
      type: 'addField',
      field: { name: 'label', type: 'text', scope: 'color', selectors: [], self: true },
    });
    const eachStep: DraftStep = {
      kind: 'each',
      list: 'colors',
      as: 'color',
      index: 'ci',
      optional: false,
      do: [
        { kind: 'click', target: { ref: '$color' }, window: 'same', optional: false, count: null },
        { kind: 'extract', table: d.tables[0]!.name, window: 'same', optional: false, count: null },
      ],
      window: 'same',
      count: null,
    };
    d = reduceDraft(d, { type: 'insertStepAt', owner: 'main', at: 0, step: eachStep });
    // Remove default extract so only the loop extract remains
    d = reduceDraft(d, { type: 'removeStepAt', owner: 'main', path: [1] });

    expect(tableEnclosingScope(d, d.tables[0]!.name)).toEqual({ elements: ['color'], indices: ['ci'], inconsistent: false });

    const recipe = draftToRecipe(d);
    const validated = validateRecipe(recipe);
    expect(validated.ok).toBe(true);
    if (!validated.ok) return;

    const reloaded = draftFromRecipe(validated.recipe);
    expect(reloaded.lists).toHaveLength(1);
    expect(reloaded.lists[0]?.name).toBe('colors');
    expect(reloaded.stepsCustom).toBe(true);
    expect(reloaded.steps[0]?.kind).toBe('each');
    expect(reloaded.tables[0]?.fields[0]?.value).toBe('{ci}');
    expect(reloaded.tables[0]?.fields[1]?.self).toBe(true);
    expect(reloaded.tables[0]?.fields[1]?.scope).toBe('color');
  });
});

describe('named lists, promotion, usage tracking, and row source switching (Task 1.2)', () => {
  it('promotes an inline each list, tracks usage, renames references, and switches table row source', () => {
    let d = baseDraft();
    d = reduceDraft(d, {
      type: 'insertStepAt',
      owner: 'main',
      at: 0,
      step: {
        kind: 'each',
        item: { selectors: [css('.job-row')], exclude: [css('.archived')], count: 5, total: 6 },
        as: 'job',
        optional: false,
        do: [],
        window: 'same',
        count: null,
      },
    });
    // Promote inline each list -> named list
    d = reduceDraft(d, { type: 'promoteInlineList', source: { kind: 'each', owner: 'main', path: [0] }, name: 'jobs' });
    expect(d.lists).toHaveLength(1);
    expect(d.lists[0]?.name).toBe('jobs');
    expect(d.steps[0]?.list).toBe('jobs');
    expect(d.steps[0]?.item).toBeUndefined();
    expect(listUsageCount(d, 'jobs')).toBe(1);

    // Link table to named list
    d = reduceDraft(d, { type: 'setTableRowSource', mode: 'named-list', list: 'jobs' });
    expect(d.tables[0]?.list).toBe('jobs');
    expect(listUsageCount(d, 'jobs')).toBe(2);

    // Rename list propagates to both `each` and `table`
    d = reduceDraft(d, { type: 'updateList', index: 0, patch: { name: 'open-jobs' } });
    expect(d.lists[0]?.name).toBe('open-jobs');
    expect(d.steps[0]?.list).toBe('open-jobs');
    expect(d.tables[0]?.list).toBe('open-jobs');

    // Switch table back to Per extract
    d = reduceDraft(d, { type: 'setTableRowSource', mode: 'per-extract' });
    expect(d.tables[0]?.list).toBeUndefined();
    expect(d.tables[0]?.item).toBeNull();
    expect(listUsageCount(d, 'open-jobs')).toBe(1);

    // Remove list clears reference
    d = reduceDraft(d, { type: 'removeList', index: 0 });
    expect(d.lists).toHaveLength(0);
    expect(d.steps[0]?.list).toBeUndefined();
  });
});

describe('scoped live counting & named list recount in RecorderController (Task 1.3)', () => {
  it('counts named lists on recount and counts within-$var selectors per parent item', async () => {
    const dom = h(
      'html',
      {},
      h(
        'body',
        {},
        h('div', { class: 'company' }, h('h3', {}, 'Acme'), h('button', { class: 'see-all' }, 'See all jobs')),
        h('div', { class: 'company' }, h('h3', {}, 'Beta')),
        h('div', { class: 'company' }, h('h3', {}, 'Gamma'), h('button', { class: 'see-all' }, 'See all jobs')),
      ),
    );
    const url = 'https://yc.test/companies';
    const browser = new FakeBrowser({ [url]: { dom } });
    const session = await browser.open(url);
    await session.goto(url, { timeoutMs: 5000 });
    const controller = new RecorderController({ session, storage: noopStorage, bundle: '', draft: emptyDraft({ name: 'yc', url, vars: [] }) });

    // Add named list `companies`
    await controller.handle({ kind: 'list.add', name: 'companies', selectors: [css('.company')] });
    expect(controller.draft.lists[0]?.count).toBe(3);

    // Insert `each $company in companies` + `click` inside it
    await controller.handle({ kind: 'step.insert', owner: 'main', at: 0, stepKind: 'each' });
    await controller.handle({ kind: 'step.update', owner: 'main', path: [0], patch: { list: 'companies', as: 'company' } });
    await controller.handle({ kind: 'step.insert', owner: 'main', parentPath: [0], branch: 'do', stepKind: 'click' });

    const reply = await controller.handle({
      kind: 'step.countScoped',
      owner: 'main',
      path: [0, 'do', 0],
      within: '$company',
      selector: '.see-all',
    });
    expect(reply).toEqual({
      kind: 'inspect.countResult',
      count: 2,
      scoped: { matched: 2, total: 3 },
    });
    expect(stepAtPath(controller.draft.steps, [0, 'do', 0])?.scopedCount).toEqual({ matched: 2, total: 3 });
  });
});
