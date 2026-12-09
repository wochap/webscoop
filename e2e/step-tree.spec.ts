import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { RecipeInput } from '@webscoop/core';
import { expect, hasDisplay, test } from './fixtures';

test.skip(!hasDisplay, 'the CLI needs WAYLAND_DISPLAY or DISPLAY');

const css = (value: string) => ({ strategy: 'css' as const, value, stability: 'stable' as const });

const SKU_HTML = `<!doctype html>
<html><body>
  <div class="sku-subtitle">Midnight 64GB</div>
  <div class="sku-price">$19.99</div>
  <div class="sku-list"></div>
  <script>
    const skus = [
      { label: 'Midnight', subtitle: 'Midnight 64GB', price: '$19.99', soldOut: false },
      { label: 'Crimson', subtitle: 'Crimson 64GB', price: '$24.99', soldOut: true },
      { label: 'Glacier', subtitle: 'Glacier 128GB', price: '$22.50', soldOut: false },
    ];
    function render(selected) {
      const cur = skus[selected];
      document.querySelector('.sku-subtitle').textContent = cur.subtitle;
      document.querySelector('.sku-price').textContent = cur.price;
      const list = document.querySelector('.sku-list');
      // Intentionally replace DOM nodes on every click to test anti-stale-DOM re-resolution
      list.innerHTML = '';
      skus.forEach((s, i) => {
        const btn = document.createElement('button');
        btn.className = s.soldOut ? 'sku-color sold-out' : 'sku-color';
        if (s.soldOut) btn.disabled = true;
        btn.textContent = s.label;
        btn.addEventListener('click', () => render(i));
        list.appendChild(btn);
      });
    }
    render(0);
  </script>
</body></html>`;

const SKU_NONE_HTML = `<!doctype html>
<html><body>
  <div class="sku-subtitle">Standard Edition</div>
  <div class="sku-price">$15.00</div>
</body></html>`;

const TABS_HTML = `<!doctype html>
<html><body>
  <div class="tabs">
    <button class="tab-btn" data-tab="0">Overview</button>
    <button class="tab-btn" data-tab="1">Specs</button>
    <button class="tab-btn" data-tab="2">Warranty</button>
  </div>
  <div class="tab-panel">Fast NVMe SSD</div>
  <script>
    const panels = ['Fast NVMe SSD', '7000 MB/s read', '5 years limited'];
    document.querySelectorAll('.tab-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.querySelector('.tab-panel').textContent = panels[Number(btn.dataset.tab)];
      });
    });
  </script>
</body></html>`;

const YC_HTML = `<!doctype html>
<html><body style="margin:0;padding:16px">
  <div id="results" style="min-height:1400px"></div>
  <script>
    const allCompanies = [
      { name: 'YouShift', collapsed: ['Product Engineer'], full: ['Product Engineer'] },
      { name: 'Domu', collapsed: ['VP Eng'], full: ['VP Eng', 'Backend Eng', 'Senior Eng'] },
      { name: 'Latent', collapsed: ['Staff Eng'], full: ['Staff Eng'] },
      { name: 'Bravi', collapsed: ['Founding Eng'], full: ['Founding Eng', 'ML Eng'] },
    ];
    let shown = 2;
    const expanded = new Set();
    window.__seeAllClicks = [];
    function render() {
      const root = document.getElementById('results');
      root.innerHTML = '';
      allCompanies.slice(0, shown).forEach((co) => {
        const card = document.createElement('div');
        card.className = 'co-card';
        card.style.minHeight = '450px';
        const h2 = document.createElement('h2');
        h2.className = 'co-name';
        h2.textContent = co.name;
        card.appendChild(h2);
        const jobs = expanded.has(co.name) ? co.full : co.collapsed;
        jobs.forEach((j) => {
          const row = document.createElement('div');
          row.className = 'job-row';
          row.innerHTML = '<span class="job-title"></span>';
          row.querySelector('.job-title').textContent = j;
          card.appendChild(row);
        });
        if (!expanded.has(co.name) && co.full.length > co.collapsed.length) {
          const btn = document.createElement('button');
          btn.className = 'see-all';
          btn.textContent = 'See all jobs';
          btn.addEventListener('click', () => {
            window.__seeAllClicks.push(co.name);
            expanded.add(co.name);
            render();
          });
          card.appendChild(btn);
        }
        root.appendChild(card);
      });
    }
    render();
    window.addEventListener('scroll', () => {
      if (shown < allCompanies.length && window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 40) {
        shown = allCompanies.length;
        render();
      }
    });
  </script>
</body></html>`;

let server: Server;
let baseUrl: string;

test.beforeAll(async () => {
  server = createServer((req, res) => {
    const url = req.url ?? '/';
    res.setHeader('content-type', 'text/html; charset=utf-8');
    if (url.startsWith('/sku-none')) res.end(SKU_NONE_HTML);
    else if (url.startsWith('/sku')) res.end(SKU_HTML);
    else if (url.startsWith('/tabs')) res.end(TABS_HTML);
    else if (url.startsWith('/yc')) res.end(YC_HTML);
    else {
      res.statusCode = 404;
      res.end('not found');
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${addr.port}`;
});

test.afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

test('scrapes interactive SKU options (skipping disabled) and falls back cleanly on no-options page', async ({ scoop }) => {
  const recipe: RecipeInput = {
    schemaVersion: 3,
    name: 'sku-e2e',
    url: `${baseUrl}/{path}`,
    vars: [{ name: 'path', type: 'string', raw: true }],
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
            optional: false,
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
                  { kind: 'click', target: { ref: '$color' }, window: 'same', optional: false },
                  { kind: 'wait', target: { selectors: [css('.sku-price')] }, window: 'same', optional: false },
                  { kind: 'extract', table: 'variants' },
                ],
              },
            ],
          },
        ],
        else: [{ kind: 'extract', table: 'default-variant' }],
      },
    ],
  };

  await scoop.writeRecipe(recipe);

  const res1 = await scoop.run(['run', 'sku-e2e', '--var', 'path=sku', '--no-notify']);
  expect(res1.code, res1.stderr).toBe(0);
  const out1 = JSON.parse(res1.stdout) as { variants: Array<Record<string, unknown>> };
  expect(out1.variants).toEqual([
    { _page: 1, _index: 0, idx: 0, color: 'Midnight', subtitle: 'Midnight 64GB', price: 19.99 },
    { _page: 1, _index: 1, idx: 2, color: 'Glacier', subtitle: 'Glacier 128GB', price: 22.5 },
  ]);

  const res2 = await scoop.run(['run', 'sku-e2e', '--var', 'path=sku-none', '--no-notify']);
  expect(res2.code, res2.stderr).toBe(0);
  const out2 = JSON.parse(res2.stdout) as { 'default-variant': Array<Record<string, unknown>> };
  expect(out2['default-variant']).toEqual([
    { _page: 1, _index: 0, subtitle: 'Standard Edition', price: 15 },
  ]);
});

test('scrapes single-panel tabs via click $tab and extract', async ({ scoop }) => {
  const recipe: RecipeInput = {
    schemaVersion: 3,
    name: 'tabs-e2e',
    url: `${baseUrl}/tabs`,
    lists: [{ name: 'tabs', selectors: [css('.tab-btn')] }],
    tables: [
      {
        name: 'tab-contents',
        fields: [
          { name: 'tab_idx', type: 'number', value: '{ti}' },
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
        optional: false,
        do: [
          { kind: 'click', target: { ref: '$tab' }, window: 'same', optional: false },
          { kind: 'extract', table: 'tab-contents' },
        ],
      },
    ],
  };

  await scoop.writeRecipe(recipe);
  const res = await scoop.run(['run', 'tabs-e2e', '--no-notify']);
  expect(res.code, res.stderr).toBe(0);
  const rows = JSON.parse(res.stdout) as Array<Record<string, unknown>>;
  expect(rows).toEqual([
    { _page: 1, _index: 0, tab_idx: 0, tab_name: 'Overview', content: 'Fast NVMe SSD' },
    { _page: 1, _index: 1, tab_idx: 1, tab_name: 'Specs', content: '7000 MB/s read' },
    { _page: 1, _index: 2, tab_idx: 2, tab_name: 'Warranty', content: '5 years limited' },
  ]);
});

test('scrapes nested company -> jobs cards with See all jobs expansion and infinite scroll', async ({ scoop }) => {
  const recipe: RecipeInput = {
    schemaVersion: 3,
    name: 'yc-e2e',
    url: `${baseUrl}/yc`,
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
        stopRules: [],
        delayMs: 0,
        timeoutMs: 1500,
        driving: 'companies',
        do: [
          {
            kind: 'each',
            list: 'companies',
            as: 'company',
            index: 'ci',
            optional: false,
            do: [
              {
                kind: 'if',
                condition: { kind: 'exists', target: { selectors: [css('.see-all')] }, within: '$company' },
                then: [{ kind: 'click', target: { selectors: [css('.see-all')], within: '$company' }, window: 'same', optional: false }],
              },
              {
                kind: 'each',
                list: 'jobs',
                within: '$company',
                as: 'job',
                optional: false,
                do: [{ kind: 'extract', table: 'jobs-out' }],
              },
            ],
          },
        ],
      },
    ],
  };

  await scoop.writeRecipe(recipe);
  const res = await scoop.run(['run', 'yc-e2e', '--no-notify']);
  expect(res.code, res.stderr).toBe(0);
  const rows = JSON.parse(res.stdout) as Array<Record<string, unknown>>;
  expect(rows.map((r) => [r.ci, r.company, r.job])).toEqual([
    [0, 'YouShift', 'Product Engineer'],
    [1, 'Domu', 'VP Eng'],
    [1, 'Domu', 'Backend Eng'],
    [1, 'Domu', 'Senior Eng'],
    [2, 'Latent', 'Staff Eng'],
    [3, 'Bravi', 'Founding Eng'],
    [3, 'Bravi', 'ML Eng'],
  ]);
});
