import { describe, expect, it } from 'vitest';
import { EMPTY_EXEC_SCOPE, extractTable, loadRecipe, withLoopBinding, type ResolvedList } from '../src';
import { FakeBrowser } from '../src/testing/fake-browser';
import { h } from '../src/testing/dom';

const css = (value: string) => ({ strategy: 'css' as const, value, stability: 'stable' as const });

describe('cross-scope extraction, named lists, and Per extract _index', () => {
  it('reads loop-scoped child selectors, self: true, value templates, and monotonic _index', async () => {
    const dom = h(
      'html',
      {},
      h(
        'body',
        {},
        h('div', { class: 'price' }, '$49.50'),
        h('button', { class: 'sku', 'data-sku': 'RED' }, 'Crimson'),
        h('div', { class: 'co' }, h('h2', { class: 'name' }, 'YouShift')),
      ),
    );
    const browser = new FakeBrowser({ 'https://example.com/': { dom } });
    const session = await browser.open('/profile');
    await session.goto('https://example.com/', { timeoutMs: 1000 });

    const recipe = loadRecipe({
      schemaVersion: 3,
      name: 'cross-scope',
      url: 'https://example.com/',
      lists: [
        { name: 'companies', selectors: [css('.co')] },
        { name: 'skus', selectors: [css('.sku')] },
      ],
      tables: [
        {
          name: 'variants',
          fields: [
            { name: 'idx', type: 'number', value: '{ci}' },
            { name: 'company', type: 'text', scope: 'company', selectors: [css('.name')] },
            { name: 'color', type: 'text', scope: 'sku', self: true },
            { name: 'code', type: 'text', scope: 'sku', self: true, attr: 'data-sku' },
            { name: 'price', type: 'number', scope: 'page', selectors: [css('.price')] },
          ],
        },
      ],
      steps: [
        {
          kind: 'each',
          list: 'companies',
          as: 'company',
          index: 'ci',
          do: [
            {
              kind: 'each',
              list: 'skus',
              as: 'sku',
              do: [{ kind: 'extract', table: 'variants' }],
            },
          ],
        },
      ],
    });

    const [coRef] = await session.resolve(css('.co'));
    const [skuRef] = await session.resolve(css('.sku'));
    let scope = withLoopBinding(EMPTY_EXEC_SCOPE, 'company', coRef!, 'ci', 2);
    scope = withLoopBinding(scope, 'sku', skuRef!);

    const res = await extractTable(session, recipe, recipe.tables![0]!, {
      pageUrl: 'https://example.com/',
      page: 1,
      scope,
      indexOffset: 5,
    });

    expect(res.missingRequired).toEqual([]);
    expect(res.rows).toEqual([
      {
        _page: 1,
        _index: 5,
        idx: 2,
        company: 'YouShift',
        color: 'Crimson',
        code: 'RED',
        price: 49.5,
      },
    ]);
    await session.close();
  });

  it('extracts a list-backed table referencing a top-level named list and populates listCache', async () => {
    const dom = h(
      'html',
      {},
      h(
        'body',
        {},
        h('ul', { id: 'list' }, h('li', { class: 'card' }, 'Alpha'), h('li', { class: 'card' }, 'Beta')),
      ),
    );
    const browser = new FakeBrowser({ 'https://example.com/': { dom } });
    const session = await browser.open('/profile');
    await session.goto('https://example.com/', { timeoutMs: 1000 });

    const recipe = loadRecipe({
      schemaVersion: 3,
      name: 'named-list-table',
      url: 'https://example.com/',
      lists: [{ name: 'cards', within: [css('#list')], selectors: [css('.missing'), css('.card')] }],
      tables: [
        {
          name: 'cards',
          list: 'cards',
          fields: [{ name: 'text', type: 'text', selectors: [css(':scope')] }],
        },
      ],
      steps: [{ kind: 'extract', table: 'cards' }],
    });

    const listCache = new Map<string, ResolvedList>();
    // Note: `:scope` resolves descendants in FakeBrowser, so let's verify listCache population with child span
    const dom2 = h(
      'html',
      {},
      h(
        'body',
        {},
        h(
          'ul',
          { id: 'list' },
          h('li', { class: 'card' }, h('span', { class: 't' }, 'Alpha')),
          h('li', { class: 'card' }, h('span', { class: 't' }, 'Beta')),
        ),
      ),
    );
    session.replaceDom(dom2);
    const recipe2 = loadRecipe({
      schemaVersion: 3,
      name: 'named-list-table',
      url: 'https://example.com/',
      lists: [{ name: 'cards', within: [css('#list')], selectors: [css('.missing'), css('.card')] }],
      tables: [
        {
          name: 'cards',
          list: 'cards',
          fields: [{ name: 'text', type: 'text', selectors: [css('.t')] }],
        },
      ],
      steps: [{ kind: 'extract', table: 'cards' }],
    });

    const res = await extractTable(session, recipe2, recipe2.tables![0]!, {
      pageUrl: 'https://example.com/',
      page: 1,
      listCache,
    });
    expect(res.rows.map((r) => r.text)).toEqual(['Alpha', 'Beta']);
    expect(listCache.get('cards')?.selectors[0]?.value).toBe('.card');

    await session.close();
  });
});
