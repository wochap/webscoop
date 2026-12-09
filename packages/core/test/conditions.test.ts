import { describe, expect, it } from 'vitest';
import { EMPTY_EXEC_SCOPE, evaluateCondition, loadRecipe, withLoopBinding } from '../src';
import { FakeBrowser } from '../src/testing/fake-browser';
import { h } from '../src/testing/dom';

const css = (value: string) => ({ strategy: 'css' as const, value, stability: 'stable' as const });

function makeRecipe() {
  return loadRecipe({
    schemaVersion: 3,
    name: 'cond-test',
    url: 'https://example.com/',
    lists: [
      { name: 'companies', selectors: [css('.co')] },
      { name: 'jobs', selectors: [css('.job')] },
    ],
    tables: [{ name: 'out', fields: [{ name: 't', type: 'text', selectors: [css('h1')] }] }],
    steps: [{ kind: 'extract', table: 'out' }],
  });
}

describe('evaluateCondition', () => {
  it('evaluates exists, visible, enabled, disabled, matches, text, attr, count, and combinators', async () => {
    const dom = h(
      'html',
      {},
      h(
        'body',
        {},
        h('h1', {}, 'Store'),
        h('button', { id: 'ok', class: 'sku active', 'data-stock': '5' }, 'Blue'),
        h('button', { id: 'sold', class: 'sku sold-out', disabled: '', 'data-stock': '0' }, 'Red'),
        h('div', { id: 'hidden', style: 'display: none' }, 'Secret'),
        h(
          'div',
          { class: 'co', id: 'c1' },
          h('span', { class: 'job' }, 'Eng'),
          h('span', { class: 'job' }, 'PM'),
          h('a', { class: 'see-all' }, 'See all jobs'),
        ),
        h('div', { class: 'co', id: 'c2' }, h('span', { class: 'job' }, 'Design')),
      ),
    );
    const browser = new FakeBrowser({ 'https://example.com/': { dom } });
    const session = await browser.open('/profile');
    await session.goto('https://example.com/', { timeoutMs: 1000 });
    const recipe = makeRecipe();

    const [okRef] = await session.resolve(css('#ok'));
    const [soldRef] = await session.resolve(css('#sold'));
    const [c1Ref] = await session.resolve(css('#c1'));
    const [c2Ref] = await session.resolve(css('#c2'));

    // exists on target, list, missing
    expect(await evaluateCondition(session, recipe, { kind: 'exists', target: { selectors: [css('#ok')] } })).toBe(true);
    expect(await evaluateCondition(session, recipe, { kind: 'exists', target: { selectors: [css('#nope')] } })).toBe(false);
    expect(await evaluateCondition(session, recipe, { kind: 'exists', list: 'companies' })).toBe(true);

    // visible
    expect(await evaluateCondition(session, recipe, { kind: 'visible', target: { selectors: [css('#ok')] } })).toBe(true);
    expect(await evaluateCondition(session, recipe, { kind: 'visible', target: { selectors: [css('#hidden')] } })).toBe(false);
    expect(await evaluateCondition(session, recipe, { kind: 'visible', target: { selectors: [css('#missing')] } })).toBe(false);

    // enabled / disabled on $ref and unresolved target
    const okScope = withLoopBinding(EMPTY_EXEC_SCOPE, 'opt', okRef!);
    const soldScope = withLoopBinding(EMPTY_EXEC_SCOPE, 'opt', soldRef!);
    expect(await evaluateCondition(session, recipe, { kind: 'enabled', ref: '$opt' }, { scope: okScope })).toBe(true);
    expect(await evaluateCondition(session, recipe, { kind: 'enabled', ref: '$opt' }, { scope: soldScope })).toBe(false);
    expect(await evaluateCondition(session, recipe, { kind: 'disabled', ref: '$opt' }, { scope: soldScope })).toBe(true);
    expect(await evaluateCondition(session, recipe, { kind: 'disabled', target: { selectors: [css('#missing')] } })).toBe(false);

    // matches
    expect(await evaluateCondition(session, recipe, { kind: 'matches', ref: '$opt', selector: '.sold-out' }, { scope: soldScope })).toBe(true);
    expect(await evaluateCondition(session, recipe, { kind: 'matches', ref: '$opt', selector: '.sold-out' }, { scope: okScope })).toBe(false);

    // text
    expect(await evaluateCondition(session, recipe, { kind: 'text', ref: '$opt', op: 'equals', value: 'Blue' }, { scope: okScope })).toBe(true);
    expect(await evaluateCondition(session, recipe, { kind: 'text', ref: '$opt', op: 'contains', value: 'lu' }, { scope: okScope })).toBe(true);
    expect(await evaluateCondition(session, recipe, { kind: 'text', ref: '$opt', op: 'matches', value: '^Bl' }, { scope: okScope })).toBe(true);

    // attr
    expect(await evaluateCondition(session, recipe, { kind: 'attr', ref: '$opt', name: 'data-stock', op: 'exists' }, { scope: okScope })).toBe(true);
    expect(await evaluateCondition(session, recipe, { kind: 'attr', ref: '$opt', name: 'data-missing', op: 'exists' }, { scope: okScope })).toBe(false);
    expect(await evaluateCondition(session, recipe, { kind: 'attr', ref: '$opt', name: 'data-stock', op: 'not-equals', value: '0' }, { scope: okScope })).toBe(true);
    expect(await evaluateCondition(session, recipe, { kind: 'attr', ref: '$opt', name: 'data-stock', op: 'not-equals', value: '0' }, { scope: soldScope })).toBe(false);

    // scoped exists & count within $company
    const c1Scope = withLoopBinding(EMPTY_EXEC_SCOPE, 'company', c1Ref!);
    const c2Scope = withLoopBinding(EMPTY_EXEC_SCOPE, 'company', c2Ref!);
    expect(await evaluateCondition(session, recipe, { kind: 'exists', target: { selectors: [css('.see-all')] }, within: '$company' }, { scope: c1Scope })).toBe(true);
    expect(await evaluateCondition(session, recipe, { kind: 'exists', target: { selectors: [css('.see-all')] }, within: '$company' }, { scope: c2Scope })).toBe(false);
    expect(await evaluateCondition(session, recipe, { kind: 'count', list: 'jobs', within: '$company', op: 'eq', value: 2 }, { scope: c1Scope })).toBe(true);
    expect(await evaluateCondition(session, recipe, { kind: 'count', list: 'jobs', within: '$company', op: 'gt', value: 1 }, { scope: c2Scope })).toBe(false);

    // combinators: and, or, not
    const canBuy = {
      kind: 'and' as const,
      conditions: [
        { kind: 'not' as const, condition: { kind: 'matches' as const, ref: '$opt', selector: '.sold-out' } },
        { kind: 'enabled' as const, ref: '$opt' },
      ],
    };
    expect(await evaluateCondition(session, recipe, canBuy, { scope: okScope })).toBe(true);
    expect(await evaluateCondition(session, recipe, canBuy, { scope: soldScope })).toBe(false);
    expect(
      await evaluateCondition(
        session,
        recipe,
        { kind: 'or', conditions: [{ kind: 'enabled', ref: '$opt' }, { kind: 'matches', ref: '$opt', selector: '.sold-out' }] },
        { scope: soldScope },
      ),
    ).toBe(true);

    await session.close();
  });
});
