import { describe, expect, it } from 'vitest';
import { loadRecipe, RunEmitter, runRecipe, type Recipe } from '../src';
import { FakeBrowser, h } from '../src/testing';

const detailRecipe = loadRecipe({
  schemaVersion: 3,
  name: 'job-detail',
  url: 'https://work.test/jobs/{id}',
  vars: [{ name: 'id', type: 'string' }],
  fields: [
    { name: 'salary', type: 'text', selectors: [{ strategy: 'css', value: '.salary', stability: 'stable' }] },
    { name: 'remote', type: 'text', selectors: [{ strategy: 'css', value: '.remote', stability: 'stable' }] },
  ],
  steps: [{ kind: 'extract', table: 'items' }],
});

const reviewsRecipe = loadRecipe({
  schemaVersion: 3,
  name: 'job-reviews',
  url: 'https://work.test/jobs/{id}/reviews',
  vars: [{ name: 'id', type: 'string' }],
  item: { selectors: [{ strategy: 'css', value: '.review', stability: 'stable' }] },
  fields: [{ name: 'text', type: 'text', selectors: [{ strategy: 'css', value: 'p', stability: 'stable' }] }],
  steps: [{ kind: 'extract', table: 'items' }],
});

const multiTableRecipe = loadRecipe({
  schemaVersion: 3,
  name: 'job-full',
  url: 'https://work.test/jobs/{id}',
  vars: [{ name: 'id', type: 'string' }],
  tables: [
    {
      name: 'summary',
      fields: [{ name: 'salary', type: 'text', selectors: [{ strategy: 'css', value: '.salary', stability: 'stable' }] }],
    },
    {
      name: 'tags',
      item: { selectors: [{ strategy: 'css', value: '.tag', stability: 'stable' }] },
      fields: [{ name: 'label', type: 'text', selectors: [{ strategy: 'css', value: 'span', stability: 'stable' }] }],
    },
  ],
  steps: [{ kind: 'extract', table: 'summary' }, { kind: 'extract', table: 'tags' }],
});

describe('sub-recipe runner execution', () => {
  it('runs paginated list -> detail with sibling overrideUrl, skips URL-only vars, skips duplicates, and reuses one detail tab', async () => {
    const parent = loadRecipe({
      schemaVersion: 3,
      name: 'jobs-list',
      url: 'https://work.test/list?p=1',
      vars: [],
      item: { selectors: [{ strategy: 'css', value: '.card', stability: 'stable' }] },
      fields: [
        { name: 'title', type: 'text', key: true, selectors: [{ strategy: 'css', value: 'h3', stability: 'stable' }] },
        { name: 'job_url', type: 'url', selectors: [{ strategy: 'css', value: 'a.job', stability: 'stable' }] },
        { name: 'details', type: 'recipe', recipe: 'job-detail', overrideUrl: { field: 'job_url' } },
      ],
      steps: [
        { kind: 'paginate',
            mode: 'next',
            target: { selectors: [{ strategy: 'css', value: 'a.next', stability: 'stable' }] },
            limit: 2,
            do: [{ kind: 'extract', table: 'items' }],
          },
      ],
    });

    let detailHits = 0;
    const browser = new FakeBrowser({
      'https://work.test/list?p=1': {
        dom: h(
          'html',
          {},
          h(
            'body',
            {},
            h('div', { class: 'card' }, h('h3', {}, 'Job A'), h('a', { class: 'job', href: '/jobs/1' }, 'Open')),
            h('div', { class: 'card' }, h('h3', {}, 'Job B'), h('a', { class: 'job', href: '/jobs/2' }, 'Open')),
            h('a', { class: 'next', href: '/list?p=2' }, 'Next'),
          ),
        ),
      },
      'https://work.test/list?p=2': {
        dom: h(
          'html',
          {},
          h(
            'body',
            {},
            // Job B is a duplicate of page 1 — should NOT trigger detail fetch!
            h('div', { class: 'card' }, h('h3', {}, 'Job B'), h('a', { class: 'job', href: '/jobs/2' }, 'Open')),
            h('div', { class: 'card' }, h('h3', {}, 'Job C'), h('a', { class: 'job', href: '/jobs/3' }, 'Open')),
          ),
        ),
      },
      'https://work.test/jobs/1': {
        dom: h('html', {}, h('body', {}, h('span', { class: 'salary' }, '$180k'), h('span', { class: 'remote' }, 'yes'))),
      },
      'https://work.test/jobs/2': {
        dom: h('html', {}, h('body', {}, h('span', { class: 'salary' }, '$200k'), h('span', { class: 'remote' }, 'no'))),
      },
      'https://work.test/jobs/3': {
        dom: h('html', {}, h('body', {}, h('span', { class: 'salary' }, '$220k'), h('span', { class: 'remote' }, 'yes'))),
      },
    });

    const openSpy = browser.open.bind(browser);
    let opens = 0;
    const visitedDetailUrls: string[] = [];
    browser.open = async (...args) => {
      opens++;
      const s = await openSpy(...args);
      if (opens > 1) {
        const origGoto = s.goto.bind(s);
        s.goto = async (url, opts) => {
          visitedDetailUrls.push(url);
          return origGoto(url, opts);
        };
      }
      return s;
    };

    const events: string[] = [];
    const emitter = new RunEmitter();
    emitter.on('row.emitted', (e) => events.push(`row:${e.page}:${String(e.row.title)}`));
    emitter.on('page.advanced', (e) => events.push(`advance:${e.page}`));

    const store = new Map<string, Recipe>([['job-detail', detailRecipe]]);
    const res = await runRecipe({
      recipe: parent,
      browser,
      profileDir: '/tmp/p',
      emitter,
      loadRecipe: async (n) => store.get(n) ?? null,
    });

    expect(res.ok).toBe(true);
    expect(visitedDetailUrls).toEqual(['https://work.test/jobs/1', 'https://work.test/jobs/2', 'https://work.test/jobs/3']); // Job B on page 2 was deduplicated before sub-recipe run
    expect(opens).toBe(2); // 1 parent tab + 1 reused detail tab
    expect(res.rows).toHaveLength(3);
    expect(res.rows[0]?.details).toEqual({ salary: '$180k', remote: 'yes' });
    expect(res.rows[1]?.details).toEqual({ salary: '$200k', remote: 'no' });
    expect(res.rows[2]?.details).toEqual({ salary: '$220k', remote: 'yes' });
    // Streaming order: page 1 rows emitted BEFORE advancing to page 2
    expect(events).toEqual(['row:1:Job A', 'row:1:Job B', 'advance:2', 'row:2:Job C']);
  });

  it('supports overrideUrl: "element", array output, multi-table output, and page-scoped tables', async () => {
    const parent = loadRecipe({
      schemaVersion: 3,
      name: 'single-page-parent',
      url: 'https://work.test/featured',
      vars: [],
      fields: [
        {
          name: 'reviews',
          type: 'recipe',
          recipe: 'job-reviews',
          overrideUrl: 'element',
          selectors: [{ strategy: 'css', value: 'a.reviews', stability: 'stable' }],
        },
        {
          name: 'full',
          type: 'recipe',
          recipe: 'job-full',
          overrideUrl: 'element',
          selectors: [{ strategy: 'css', value: 'a.full', stability: 'stable' }],
        },
      ],
      steps: [{ kind: 'extract', table: 'items' }],
    });

    const browser = new FakeBrowser({
      'https://work.test/featured': {
        dom: h(
          'html',
          {},
          h('body', {}, h('a', { class: 'reviews', href: '/jobs/9/reviews' }, 'Reviews'), h('a', { class: 'full', href: '/jobs/9' }, 'Full')),
        ),
      },
      'https://work.test/jobs/9/reviews': {
        dom: h('html', {}, h('body', {}, h('div', { class: 'review' }, h('p', {}, 'Great')), h('div', { class: 'review' }, h('p', {}, 'Fast')))),
      },
      'https://work.test/jobs/9': {
        dom: h(
          'html',
          {},
          h('body', {}, h('span', { class: 'salary' }, '$190k'), h('div', { class: 'tag' }, h('span', {}, 'ts')), h('div', { class: 'tag' }, h('span', {}, 'nix'))),
        ),
      },
    });

    const store = new Map<string, Recipe>([
      ['job-reviews', reviewsRecipe],
      ['job-full', multiTableRecipe],
    ]);
    const res = await runRecipe({
      recipe: parent,
      browser,
      profileDir: '/tmp/p',
      loadRecipe: async (n) => store.get(n) ?? null,
    });

    expect(res.ok).toBe(true);
    expect(res.rows).toHaveLength(1);
    expect(res.rows[0]?.reviews).toEqual([{ text: 'Great' }, { text: 'Fast' }]);
    expect(res.rows[0]?.full).toEqual({ summary: { salary: '$190k' }, tags: [{ label: 'ts' }, { label: 'nix' }] });
  });

  it('supports var-driven SPA sub-recipe clicking a parameterized {title} selector', async () => {
    const child = loadRecipe({
      schemaVersion: 3,
      name: 'spa-modal',
      url: 'https://spa.test/{region}',
      vars: [
        { name: 'region', type: 'string' },
        { name: 'title', type: 'string' },
      ],
      fields: [{ name: 'desc', type: 'text', selectors: [{ strategy: 'css', value: '.desc', stability: 'stable' }] }],
      flows: [
        {
          name: 'open',
          steps: [{ kind: 'click', target: { selectors: [{ strategy: 'role', value: 'link|{title}', stability: 'stable' }] } }],
        },
      ],
      steps: [{ kind: 'call', flow: 'open' }, { kind: 'extract', table: 'items' }],
    });

    const parent = loadRecipe({
      schemaVersion: 3,
      name: 'spa-list',
      url: 'https://spa.test/list',
      vars: [{ name: 'region', type: 'string', default: 'us-west' }],
      item: { selectors: [{ strategy: 'css', value: '.item', stability: 'stable' }] },
      fields: [
        { name: 'title', type: 'text', selectors: [{ strategy: 'css', value: 'span', stability: 'stable' }] },
        {
          name: 'modal',
          type: 'recipe',
          recipe: 'spa-modal',
          vars: { title: { field: 'title' }, region: { var: 'region' } },
        },
      ],
      steps: [{ kind: 'extract', table: 'items' }],
    });

    const browser = new FakeBrowser({
      'https://spa.test/list': {
        dom: h('html', {}, h('body', {}, h('div', { class: 'item' }, h('span', {}, 'Alpha Role')))),
      },
      'https://spa.test/us-west': {
        dom: h('html', {}, h('body', {}, h('a', { href: '/us-west/alpha' }, 'Alpha Role'))),
      },
      'https://spa.test/us-west/alpha': {
        dom: h('html', {}, h('body', {}, h('p', { class: 'desc' }, 'Modal body for Alpha'))),
      },
    });

    const res = await runRecipe({
      recipe: parent,
      browser,
      profileDir: '/tmp/p',
      loadRecipe: async (n) => (n === 'spa-modal' ? child : null),
    });

    expect(res.ok).toBe(true);
    expect(res.rows).toHaveLength(1);
    expect(res.rows[0]?.modal).toEqual({ desc: 'Modal body for Alpha' });
  });

  it('handles optional: true (null) vs optional: false (drop row) on sub-recipe failure and enforces cycle/depth guards', async () => {
    const parentOpt = loadRecipe({
      schemaVersion: 3,
      name: 'opt-list',
      url: 'https://work.test/list',
      vars: [],
      item: { selectors: [{ strategy: 'css', value: '.card', stability: 'stable' }] },
      fields: [
        { name: 'title', type: 'text', selectors: [{ strategy: 'css', value: 'h3', stability: 'stable' }] },
        { name: 'job_url', type: 'url', selectors: [{ strategy: 'css', value: 'a', stability: 'stable' }] },
        { name: 'details', type: 'recipe', recipe: 'job-detail', overrideUrl: { field: 'job_url' }, optional: true },
      ],
      steps: [{ kind: 'extract', table: 'items' }],
    });

    const parentReq = loadRecipe({
      ...parentOpt,
      name: 'req-list',
      fields: [
        { name: 'title', type: 'text', selectors: [{ strategy: 'css', value: 'h3', stability: 'stable' }] },
        { name: 'job_url', type: 'url', selectors: [{ strategy: 'css', value: 'a', stability: 'stable' }] },
        { name: 'details', type: 'recipe', recipe: 'job-detail', overrideUrl: { field: 'job_url' }, optional: false },
      ],
    });

    const pages = {
      'https://work.test/list': {
        dom: h(
          'html',
          {},
          h(
            'body',
            {},
            h('div', { class: 'card' }, h('h3', {}, 'Good'), h('a', { href: '/jobs/1' }, '1')),
            h('div', { class: 'card' }, h('h3', {}, 'Broken'), h('a', { href: '/jobs/404' }, '404')),
          ),
        ),
      },
      'https://work.test/jobs/1': {
        dom: h('html', {}, h('body', {}, h('span', { class: 'salary' }, '$150k'), h('span', { class: 'remote' }, 'yes'))),
      },
    };

    const optRes = await runRecipe({
      recipe: parentOpt,
      browser: new FakeBrowser(pages),
      profileDir: '/tmp/p',
      loadRecipe: async () => detailRecipe,
    });
    expect(optRes.ok).toBe(true);
    expect(optRes.rows).toHaveLength(2);
    expect(optRes.rows[0]?.details).toEqual({ salary: '$150k', remote: 'yes' });
    expect(optRes.rows[1]?.details).toBeNull();

    const reqRes = await runRecipe({
      recipe: parentReq,
      browser: new FakeBrowser(pages),
      profileDir: '/tmp/p',
      loadRecipe: async () => detailRecipe,
    });
    expect(reqRes.ok).toBe(true);
    expect(reqRes.rows).toHaveLength(1);
    expect(reqRes.rows[0]?.title).toBe('Good');

    // Runtime cycle check
    const cycleRes = await runRecipe({
      recipe: parentOpt,
      browser: new FakeBrowser(pages),
      profileDir: '/tmp/p',
      callStack: ['opt-list'],
    });
    expect(cycleRes.ok).toBe(false);
    if (!cycleRes.ok) expect(cycleRes.message).toContain('opt-list -> opt-list');

    // Runtime depth cap check
    const depthRes = await runRecipe({
      recipe: parentOpt,
      browser: new FakeBrowser(pages),
      profileDir: '/tmp/p',
      callStack: ['r1', 'r2', 'r3'],
      maxDepth: 2,
    });
    expect(depthRes.ok).toBe(false);
    if (!depthRes.ok) expect(depthRes.message).toContain('depth exceeded maximum of 2');
  });
});
