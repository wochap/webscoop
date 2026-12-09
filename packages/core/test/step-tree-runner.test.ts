import { describe, expect, it } from 'vitest';
import { loadRecipe, runRecipe } from '../src';
import { FakeBrowser } from '../src/testing/fake-browser';
import { h } from '../src/testing/dom';

const css = (value: string) => ({ strategy: 'css' as const, value, stability: 'stable' as const });

describe('unified step-tree runner', () => {
  it('(a) scrapes AliExpress SKU options with disabled option, in-place DOM re-render, $color self, {ci} index, and no-options else fallback', async () => {
    const skuData = [
      { id: 'c0', label: 'Midnight', price: '$19.99', subtitle: 'Midnight 64GB', soldOut: false },
      { id: 'c1', label: 'Crimson', price: '$24.99', subtitle: 'Crimson 64GB', soldOut: true },
      { id: 'c2', label: 'Glacier', price: '$22.50', subtitle: 'Glacier 128GB', soldOut: false },
    ];
    let selected = 0;
    const renderProduct = () => {
      const cur = skuData[selected]!;
      return h(
        'html',
        {},
        h(
          'body',
          {},
          h('div', { class: 'sku-subtitle' }, cur.subtitle),
          h('div', { class: 'sku-price' }, cur.price),
          h(
            'div',
            { class: 'sku-list' },
            ...skuData.map((s) =>
              h(
                'button',
                {
                  class: s.soldOut ? 'sku-color sold-out' : 'sku-color',
                  'data-id': s.id,
                  ...(s.soldOut ? { disabled: '' } : {}),
                },
                s.label,
              ),
            ),
          ),
        ),
      );
    };

    const noOptionsDom = h(
      'html',
      {},
      h('body', {}, h('div', { class: 'sku-subtitle' }, 'Standard Edition'), h('div', { class: 'sku-price' }, '$15.00')),
    );

    const recipe = loadRecipe({
      schemaVersion: 3,
      name: 'aliexpress-sku',
      url: 'https://shop.example/p/{sku}',
      vars: [{ name: 'sku', type: 'string' }],
      lists: [{ name: 'sku-colors', selectors: [css('.sku-color')] }],
      tables: [
        {
          name: 'variants',
          fields: [
            { name: 'idx', type: 'number', value: '{ci}' },
            { name: 'color', type: 'text', scope: 'color', self: true },
            { name: 'subtitle', type: 'text', scope: 'page', selectors: [css('.sku-subtitle')] },
            { name: 'price', type: 'number', scope: 'page', selectors: [css('.sku-price')] },
          ],
        },
        {
          name: 'default-variant',
          fields: [
            { name: 'subtitle', type: 'text', scope: 'page', selectors: [css('.sku-subtitle')] },
            { name: 'price', type: 'number', scope: 'page', selectors: [css('.sku-price')] },
          ],
        },
      ],
      steps: [
        {
          kind: 'if',
          condition: { kind: 'exists', list: 'sku-colors' },
          then: [
            {
              kind: 'each',
              list: 'sku-colors',
              as: 'color',
              index: 'ci',
              do: [
                {
                  kind: 'if',
                  condition: {
                    kind: 'and',
                    conditions: [
                      { kind: 'not', condition: { kind: 'matches', ref: '$color', selector: '.sold-out' } },
                      { kind: 'enabled', ref: '$color' },
                    ],
                  },
                  then: [
                    { kind: 'click', target: { ref: '$color' } },
                    { kind: 'wait', target: { selectors: [css('.sku-price')] } },
                    { kind: 'extract', table: 'variants' },
                  ],
                },
              ],
            },
          ],
          else: [{ kind: 'extract', table: 'default-variant' }],
        },
      ],
    });

    const browser = new FakeBrowser({
      'https://shop.example/p/with-options': {
        dom: renderProduct(),
        on: {
          click: (el) => {
            const id = el?.attrs['data-id'];
            const idx = skuData.findIndex((s) => s.id === id);
            if (idx >= 0) {
              selected = idx;
              // Re-render entire DOM tree on every click to test anti-stale-DOM re-resolution!
              return renderProduct();
            }
          },
        },
      },
      'https://shop.example/p/no-options': { dom: noOptionsDom },
    });

    // Run 1: product with options (skips sold-out Crimson)
    const res1 = await runRecipe({ recipe, browser, profileDir: '/p', vars: { sku: 'with-options' } });
    expect(res1.ok).toBe(true);
    expect(res1.rows).toEqual([
      { _page: 1, _index: 0, idx: 0, color: 'Midnight', subtitle: 'Midnight 64GB', price: 19.99 },
      { _page: 1, _index: 1, idx: 2, color: 'Glacier', subtitle: 'Glacier 128GB', price: 22.5 },
    ]);

    // Run 2: product with no options hits `else` branch cleanly
    const res2 = await runRecipe({ recipe, browser, profileDir: '/p', vars: { sku: 'no-options' } });
    expect(res2.ok).toBe(true);
    expect(res2.rows).toEqual([{ _page: 1, _index: 0, subtitle: 'Standard Edition', price: 15 }]);
  });

  it('(b) clicks through single-panel tabs and extracts each tab content', async () => {
    const tabs = [
      { name: 'Overview', body: 'Fast NVMe SSD' },
      { name: 'Specs', body: '7000 MB/s read' },
      { name: 'Warranty', body: '5 years limited' },
    ];
    let active = 0;
    const render = () =>
      h(
        'html',
        {},
        h(
          'body',
          {},
          h('div', { class: 'tabs' }, ...tabs.map((t, i) => h('button', { class: 'tab-btn', 'data-tab': String(i) }, t.name))),
          h('div', { class: 'tab-panel' }, tabs[active]!.body),
        ),
      );

    const browser = new FakeBrowser({
      'https://tabs.example/': {
        dom: render(),
        on: {
          click: (el) => {
            const idx = Number(el?.attrs['data-tab']);
            if (!Number.isNaN(idx)) {
              active = idx;
              return render();
            }
          },
        },
      },
    });

    const recipe = loadRecipe({
      schemaVersion: 3,
      name: 'tabs-scraper',
      url: 'https://tabs.example/',
      lists: [{ name: 'tabs', selectors: [css('.tab-btn')] }],
      tables: [
        {
          name: 'tab-contents',
          fields: [
            { name: 'tab_index', type: 'number', value: '{ti}' },
            { name: 'tab_name', type: 'text', scope: 'tab', self: true },
            { name: 'content', type: 'text', scope: 'page', selectors: [css('.tab-panel')] },
          ],
        },
      ],
      steps: [
        {
          kind: 'each',
          list: 'tabs',
          as: 'tab',
          index: 'ti',
          do: [
            { kind: 'click', target: { ref: '$tab' } },
            { kind: 'extract', table: 'tab-contents' },
          ],
        },
      ],
    });

    const res = await runRecipe({ recipe, browser, profileDir: '/p', timeoutMs: 200 });
    expect(res.ok).toBe(true);
    expect(res.rows).toEqual([
      { _page: 1, _index: 0, tab_index: 0, tab_name: 'Overview', content: 'Fast NVMe SSD' },
      { _page: 1, _index: 1, tab_index: 1, tab_name: 'Specs', content: '7000 MB/s read' },
      { _page: 1, _index: 2, tab_index: 2, tab_name: 'Warranty', content: '5 years limited' },
    ]);
  });

  it('(c) YC nested scroll: paginate (scroll, driving: companies) -> each $company -> if See all -> each $job without re-visiting page 1 companies', async () => {
    const allCompanies = [
      { name: 'YouShift', collapsedJobs: ['Product Engineer'], allJobs: ['Product Engineer'] },
      { name: 'Domu', collapsedJobs: ['VP Eng'], allJobs: ['VP Eng', 'Backend Eng', 'Senior Eng'] },
      { name: 'Latent', collapsedJobs: ['Staff Eng'], allJobs: ['Staff Eng'] },
      { name: 'Bravi', collapsedJobs: ['Founding Eng'], allJobs: ['Founding Eng', 'ML Eng'] },
    ];
    const expanded = new Set<string>();
    const seeAllClicks: string[] = [];
    let visibleCount = 2;

    const render = (count = visibleCount) => {
      visibleCount = count;
      return h(
        'html',
        {},
        h(
          'body',
          {},
          h(
            'div',
            { id: 'results' },
            ...allCompanies.slice(0, count).map((co) => {
              const isExp = expanded.has(co.name);
              const jobs = isExp ? co.allJobs : co.collapsedJobs;
              const hasMore = !isExp && co.allJobs.length > co.collapsedJobs.length;
              return h(
                'div',
                { class: 'co-card' },
                h('h2', { class: 'co-name' }, co.name),
                ...jobs.map((j) => h('div', { class: 'job-row' }, h('span', { class: 'job-title' }, j))),
                ...(hasMore ? [h('button', { class: 'see-all', 'data-co': co.name }, 'See all jobs')] : []),
              );
            }),
          ),
        ),
      );
    };

    const browser = new FakeBrowser({
      'https://yc.example/jobs': {
        dom: render(2),
        render,
        scroll: [4],
        on: {
          click: (el) => {
            const co = el?.attrs['data-co'];
            if (co) {
              seeAllClicks.push(co);
              expanded.add(co);
              return render(visibleCount);
            }
          },
        },
      },
    });

    const recipe = loadRecipe({
      schemaVersion: 3,
      name: 'yc-jobs',
      url: 'https://yc.example/jobs',
      lists: [
        { name: 'companies', within: [css('#results')], selectors: [css('.co-card')] },
        { name: 'jobs', selectors: [css('.job-row')] },
      ],
      tables: [
        {
          name: 'jobs-out',
          fields: [
            { name: 'ci', type: 'number', value: '{ci}' },
            { name: 'company', type: 'text', scope: 'company', selectors: [css('.co-name')] },
            { name: 'job', type: 'text', scope: 'job', selectors: [css('.job-title')] },
          ],
        },
      ],
      steps: [
        {
          kind: 'paginate',
          mode: 'scroll',
          limit: 5,
          driving: 'companies',
          do: [
            {
              kind: 'each',
              list: 'companies',
              as: 'company',
              index: 'ci',
              do: [
                {
                  kind: 'if',
                  condition: { kind: 'exists', target: { selectors: [css('.see-all')] }, within: '$company' },
                  then: [{ kind: 'click', target: { selectors: [css('.see-all')], within: '$company' } }],
                },
                {
                  kind: 'each',
                  list: 'jobs',
                  within: '$company',
                  as: 'job',
                  do: [{ kind: 'extract', table: 'jobs-out' }],
                },
              ],
            },
          ],
        },
      ],
    });

    const res = await runRecipe({ recipe, browser, profileDir: '/p', timeoutMs: 200 });
    expect(res.ok).toBe(true);
    expect(seeAllClicks).toEqual(['Domu', 'Bravi']);
    expect(res.rows.map((r) => [r.ci, r.company, r.job])).toEqual([
      [0, 'YouShift', 'Product Engineer'],
      [1, 'Domu', 'VP Eng'],
      [1, 'Domu', 'Backend Eng'],
      [1, 'Domu', 'Senior Eng'],
      [2, 'Latent', 'Staff Eng'],
      [3, 'Bravi', 'Founding Eng'],
      [3, 'Bravi', 'ML Eng'],
    ]);
  });

  it('(d) fires a reactive flow mid-loop when a modal pops up after clicking an option', async () => {
    const opts = ['Small', 'Large'];
    let current = 'Small';
    let modalOpen = false;
    let modalDismissed = 0;

    const render = () =>
      h(
        'html',
        {},
        h(
          'body',
          {},
          h('div', { class: 'selected' }, current),
          ...opts.map((o) => h('button', { class: 'opt', 'data-opt': o }, o)),
          ...(modalOpen ? [h('div', { class: 'promo-modal' }, h('button', { class: 'close-modal' }, 'Close'))] : []),
        ),
      );

    const browser = new FakeBrowser({
      'https://modal.example/': {
        dom: render(),
        on: {
          click: (el) => {
            if (el?.attrs.class === 'close-modal') {
              modalOpen = false;
              modalDismissed++;
              return render();
            }
            const o = el?.attrs['data-opt'];
            if (o) {
              current = o;
              if (o === 'Large') modalOpen = true;
              return render();
            }
          },
        },
      },
    });

    const recipe = loadRecipe({
      schemaVersion: 3,
      name: 'reactive-mid-loop',
      url: 'https://modal.example/',
      lists: [{ name: 'opts', selectors: [css('.opt')] }],
      tables: [
        {
          name: 'out',
          fields: [
            { name: 'opt', type: 'text', scope: 'opt', self: true },
            { name: 'selected', type: 'text', scope: 'page', selectors: [css('.selected')] },
          ],
        },
      ],
      flows: [
        {
          name: 'dismiss-promo',
          trigger: { appears: { selectors: [css('.promo-modal')] } },
          steps: [{ kind: 'click', target: { selectors: [css('.close-modal')] } }],
        },
      ],
      steps: [
        {
          kind: 'each',
          list: 'opts',
          as: 'opt',
          do: [
            { kind: 'click', target: { ref: '$opt' } },
            { kind: 'extract', table: 'out' },
          ],
        },
      ],
    });

    const res = await runRecipe({ recipe, browser, profileDir: '/p', timeoutMs: 200 });
    expect(res.ok).toBe(true);
    expect(modalDismissed).toBe(1);
    expect(res.rows.map((r) => [r.opt, r.selected])).toEqual([
      ['Small', 'Small'],
      ['Large', 'Large'],
    ]);
  });
});
