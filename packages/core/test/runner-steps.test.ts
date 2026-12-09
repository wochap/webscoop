import { describe, expect, it } from 'vitest';
import {
  annotate,
  descendantsOf,
  fingerprint,
  loadRecipe,
  recordEvents,
  RunEmitter,
  Runner,
  type Recipe,
  type RecipeInput,
  type RunOptions,
  type SerializedElement,
} from '../src';
import { FakeBrowser, h, iframe, type FakePage } from '../src/testing';
import { catalog, cards, css, PAGE, recipe, recipe as recipe_ } from './helpers';

const LOGIN = 'https://shop.test/login';
const RESULTS = 'https://shop.test/search?q=mouse';

const consent = (id = 'accept', cls = 'consent'): SerializedElement =>
  h('html', {}, h('body', {}, h('div', { id: 'modal' }, h('button', { id, class: cls }, 'Accept all'))));

/** A catalog hidden behind a consent modal until its button is clicked. */
const gated = (id = 'accept', cls = 'consent'): FakePage => ({
  dom: consent(id, cls),
  on: { click: (el) => (el?.attrs.id === id ? catalog(cards(3)) : undefined) },
});

type StepInput = NonNullable<RecipeInput['flows']>[number]['steps'][number];

function withSteps(steps: StepInput[], extra: Partial<RecipeInput> = {}): Recipe {
  return loadRecipe(recipeInput(steps, extra));
}

function setup(pages: Record<string, FakePage>, recipe: Recipe, extra: Partial<RunOptions> = {}) {
  const browser = new FakeBrowser(pages);
  const emitter = new RunEmitter();
  const log = recordEvents(emitter);
  const runner = new Runner({ recipe, browser, profileDir: '/p', emitter, ...extra });
  return { browser, log, runner };
}

describe('runner steps', () => {
  it('runs a called flow between navigating and extracting', async () => {
    const t = setup({ [PAGE]: gated() }, withSteps([{ kind: 'click', target: { selectors: [css('#accept')] } }]));
    const result = await t.runner.run();
    expect(result.ok).toBe(true);
    expect(result.rows).toHaveLength(3);
    expect(t.runner.states).toEqual(['idle', 'opening', 'navigating', 'stepping', 'extracting', 'done']);
    expect(t.log.sequence()).toEqual([
      'browser.started',
      'run.start',
      'page.loaded',
      'flow.started',
      'step.started',
      'step.replayed',
      'flow.done',
      'field.resolved',
      'row.emitted',
      'page.done',
      'pagination.stopped',
      'run.done',
      'browser.closed',
    ]);
    expect(t.log.of('step.replayed')[0]).toMatchObject({ page: 1, step: { flow: 'setup', index: 0, kind: 'click', outcome: 'ok' } });
    expect(t.log.of('flow.started')).toEqual([{ flow: 'setup', kind: 'called', page: 1 }]);
    expect(t.log.of('flow.done')).toEqual([{ flow: 'setup', kind: 'called', page: 1, outcome: 'ok' }]);
    expect(result.report.steps).toEqual([expect.objectContaining({ flow: 'setup', index: 0, page: 1, outcome: 'ok' })]);
    expect(result.report.flows).toEqual([{ name: 'setup', kind: 'called', page: 1, outcome: 'ok', steps: result.report.steps }]);
  });

  it('runs no flow with flows disabled, so the gate hides every field', async () => {
    const t = setup({ [PAGE]: gated() }, withSteps([{ kind: 'click', target: { selectors: [css('#accept')] } }]), { flows: { enabled: false } });
    const result = await t.runner.run();
    expect(result).toMatchObject({ ok: false, reason: 'missing-required' });
    expect(t.runner.states).not.toContain('stepping');
    expect(t.browser.clicks).toEqual([]);
    expect(t.log.of('step.replayed')).toEqual([]);
  });

  it('fails with missing-required naming a required step whose target is gone', async () => {
    const t = setup({ [PAGE]: { dom: catalog(cards(2)) } }, withSteps([{ kind: 'click', target: { selectors: [css('#accept')] } }]));
    const result = await t.runner.run();
    expect(result).toMatchObject({ ok: false, reason: 'missing-required', fields: ['setup:0'] });
    expect(result.report.steps[0]).toMatchObject({ outcome: 'failed' });
    expect(result.report.flows[0]).toMatchObject({ name: 'setup', outcome: 'failed' });
  });

  it('skips an optional step, reports it, and extracts', async () => {
    const t = setup({ [PAGE]: { dom: catalog(cards(2)) } }, withSteps([{ kind: 'click', target: { selectors: [css('#accept')] }, optional: true }]));
    const result = await t.runner.run();
    expect(result.ok).toBe(true);
    expect(t.log.of('step.skipped')).toEqual([{ page: 1, step: expect.objectContaining({ index: 0, outcome: 'skipped' }) }]);
    expect(result.report.steps[0]!.outcome).toBe('skipped');
  });

  it('fails with invalid-input before opening the browser when a step variable has no value', async () => {
    const recipe = loadRecipe(
      recipeInput([{ kind: 'fill', target: { selectors: [css('input')] }, value: '{q}' }], { vars: [{ name: 'q', type: 'string' }] }),
    );
    const t = setup({ [PAGE]: { dom: catalog(cards(2)) } }, recipe);
    const result = await t.runner.run();
    expect(result).toMatchObject({ ok: false, reason: 'invalid-input', fields: ['q'] });
    expect(t.browser.openedProfiles).toEqual([]);
  });

  it('extracts the page a search step navigated to and re-checks guards there', async () => {
    const form = h('html', {}, h('body', {}, h('input', { name: 'q' })));
    const loginForm = h('html', {}, h('body', {}, h('form', {}, h('input', { name: 'password', type: 'password' }))));
    const recipe = loadRecipe(
      recipeInput(
        [
          { kind: 'fill', target: { selectors: [css('input[name="q"]')] }, value: '{q}' },
          { kind: 'press', value: 'Enter' },
        ],
        { vars: [{ name: 'q', type: 'string' }] },
      ),
    );
    const t = setup(
      {
        [PAGE]: { dom: form, on: { press: (el) => ({ redirect: `/search?q=${el?.attrs.value}` }) } },
        [RESULTS]: { dom: loginForm, redirect: LOGIN },
        [LOGIN]: { dom: loginForm },
      },
      recipe,
      { vars: { q: 'mouse' }, guards: { enabled: true, timeoutMs: 5_000, pollMs: 1 } },
    );
    t.log.stop();
    const events = recordEvents(t.runner.emitter);
    t.runner.emitter.on('guard.raised', () =>
      void Promise.resolve().then(async () => {
        t.browser.setPage(RESULTS, catalog(cards(2)));
        await t.browser.sessions.at(-1)!.goto(RESULTS, { timeoutMs: 1000 });
      }),
    );
    const result = await t.runner.run();
    expect(result.ok).toBe(true);
    expect(result.rows).toHaveLength(2);
    expect(result.report.finalUrl).toBe(RESULTS);
    expect(t.runner.states).toEqual(['idle', 'opening', 'navigating', 'stepping', 'guarded', 'stepping', 'extracting', 'done']);
    expect(events.sequence().indexOf('guard.cleared')).toBeLessThan(events.sequence().indexOf('field.resolved'));
    expect(result.report.pages[0]!.url).toBe(RESULTS);
  });

  it('runs a flow inside the paginate block once per page and a flow before it once', async () => {
    const page = (n: number) => `${PAGE}?page=${n}`;
    const tabbed = (n: number): FakePage => ({
      dom: h('html', {}, h('body', {}, h('button', { id: 'accept' }, 'A'), h('button', { id: 'tab' }, 'Products'))),
      on: { click: (el) => (el?.attrs.id === 'tab' ? catalog(cards(2, (i) => ({ title: `P${n}-${i}` }))) : undefined) },
    });
    const recipe = loadRecipe(
      recipe_({
        url: `${PAGE}?page=1`,
        vars: [],
        flows: [
          { name: 'setup', steps: [{ kind: 'click', target: { selectors: [css('#accept')] }, optional: true }] },
          { name: 'products-tab', steps: [{ kind: 'click', target: { selectors: [css('#tab')] } }] },
        ],
        steps: [{ kind: 'call', flow: 'setup' }, { kind: 'paginate', mode: 'url', param: { name: 'page', start: 1, step: 1 }, limit: 3, do: [{ kind: 'call', flow: 'products-tab' }, { kind: 'extract', table: 'items' }] }],
      }),
    );
    const t = setup({ [page(1)]: tabbed(1), [page(2)]: tabbed(2), [page(3)]: tabbed(3) }, recipe);
    const result = await t.runner.run();
    expect(result.ok).toBe(true);
    expect(result.rows).toHaveLength(6);
    expect(t.log.of('step.replayed').map((e) => [e.page, e.step.flow])).toEqual([
      [1, 'setup'],
      [1, 'products-tab'],
      [2, 'products-tab'],
      [3, 'products-tab'],
    ]);
  });

  it('heals a renamed consent button, counts it, and writes the step target back', async () => {
    const recorded = annotate(consent().children[0] as SerializedElement);
    const button = descendantsOf(recorded).find((n) => n.tag === 'button')!;
    const saved: Recipe[] = [];
    const recipe = withSteps([
      { kind: 'click', target: { selectors: [css('#accept')], fingerprint: fingerprint(button) } },
      { kind: 'wait', value: '1' },
    ]);
    const t = setup({ [PAGE]: gated('x7f3a', 'k2') }, recipe, { saveRecipe: async (r) => (saved.push(r), '/recipes/shop.json') });
    const result = await t.runner.run();
    expect(result.ok).toBe(true);
    expect(result.report.steps.map((s) => s.outcome)).toEqual(['healed', 'ok']);
    expect(result.report.healed).toBe(1);
    expect(t.log.of('field.healed')[0]).toMatchObject({ target: 'setup:0' });
    expect(saved).toHaveLength(1);
    expect((saved[0]!.flows[0]!.steps[0] as { target: { selectors: unknown[] } }).target.selectors[0]).not.toEqual(css('#accept'));
    expect(saved[0]!.flows[0]!.steps[1]).toEqual(recipe.flows[0]!.steps[1]);
  });
});

function recipeInput(steps: StepInput[], extra: Partial<RecipeInput> = {}): RecipeInput {
  return recipe({ url: PAGE, vars: [], flows: [{ name: 'setup', steps }], steps: [{ kind: 'call', flow: 'setup' }, { kind: 'extract', table: 'items' }], ...extra });
}

describe('runner download steps', () => {
  const EXPORT = 'https://docs.test/d/1Qi/export/pdf';
  const deck = (steps: StepInput[], extra: Partial<RecipeInput> = {}): Recipe =>
    loadRecipe({ schemaVersion: 3, name: 'deck', url: 'https://docs.test/d/{id}/export/pdf', vars: [{ name: 'id', type: 'string' }], flows: [{ name: 'fetch', steps }], steps: [{ kind: 'call', flow: 'fetch' }], ...extra });
  const exportPage: FakePage = { dom: h('html', {}), download: { name: 'deck.pdf', bytes: 2048 } };

  it('takes the download the recipe URL started with a targetless step, saved under the step value', async () => {
    const t = setup({ [EXPORT]: exportPage }, deck([{ kind: 'download', value: '{id}.pdf' }]), { vars: { id: '1Qi' }, openOptions: { downloadDir: '/dl' }, guards: { enabled: true, timeoutMs: 0 } });
    const result = await t.runner.run();
    expect(result.ok).toBe(true);
    expect(t.log.of('guard.raised')).toEqual([]);
    expect(t.log.of('download.saved')).toEqual([{ page: 1, file: '/dl/1Qi.pdf', name: '1Qi.pdf', url: EXPORT, bytes: 2048, step: { flow: 'fetch', index: 0 } }]);
    expect(result.report.steps[0]).toMatchObject({ kind: 'download', outcome: 'ok', download: { file: '/dl/1Qi.pdf' } });
    expect(result.report.downloads).toHaveLength(1);
    expect([...t.browser.files.keys()]).toEqual(['/dl/1Qi.pdf']);
  });

  it('clicks a download target and takes the download the click started, keeping an existing file', async () => {
    const page: FakePage = {
      dom: catalog(cards(2)),
      on: { click: (el) => (el?.attrs.id === 'export' ? { download: { url: '/report.pdf', name: 'report.pdf', bytes: 10 } } : undefined) },
    };
    page.dom.children.push(h('button', { id: 'export' }, 'Export PDF'));
    const t = setup({ [PAGE]: page }, withSteps([{ kind: 'download', target: { selectors: [css('#export')] } }]), { openOptions: { downloadDir: '/dl' } });
    t.browser.files.set('/dl/report.pdf', 1);
    const result = await t.runner.run();
    expect(result.ok).toBe(true);
    expect(result.rows).toHaveLength(2);
    expect(t.log.of('download.saved')).toEqual([expect.objectContaining({ file: '/dl/report (1).pdf', url: 'https://shop.test/report.pdf', step: { flow: 'setup', index: 0 } })]);
    expect(t.browser.files.get('/dl/report.pdf')).toBe(1);
  });

  it('fails a required download step that sees no download, naming the step', async () => {
    const t = setup({ [PAGE]: { dom: catalog(cards(1)) } }, withSteps([{ kind: 'download' }]), { timeoutMs: 50 });
    const result = await t.runner.run();
    expect(result).toMatchObject({ ok: false, reason: 'missing-required', fields: ['setup:0'] });
    if (!result.ok) expect(result.message).toMatch(/step setup\.1 \(download\) of flow "setup" saw no download/);
  });

  it('skips an optional download step that sees no download', async () => {
    const t = setup({ [PAGE]: { dom: catalog(cards(1)) } }, withSteps([{ kind: 'download', optional: true }]), { timeoutMs: 50 });
    const result = await t.runner.run();
    expect(result.ok).toBe(true);
    expect(result.report.steps[0]).toMatchObject({ outcome: 'skipped' });
  });

  it('fails a download whose value resolves to a name with a slash', async () => {
    const t = setup({ [EXPORT]: exportPage }, deck([{ kind: 'download', value: 'a/{id}.pdf' }]), { vars: { id: '1Qi' } });
    const result = await t.runner.run();
    expect(result).toMatchObject({ ok: false, reason: 'missing-required' });
    if (!result.ok) expect(result.message).toContain('"a/{id}.pdf"');
  });
});

describe('runner steps inside an iframe', () => {
  /** A catalog shown once a button inside `iframe#app` is clicked. */
  const framedGate = (): FakePage => ({
    dom: h('html', {}, h('body', {}, iframe({ id: 'app' }, h('html', {}, h('body', {}, h('button', { id: 'go' }, 'Show')))))),
    on: { click: (el) => (el?.attrs.id === 'go' ? catalog(cards(3)) : undefined) },
  });
  const target = { selectors: [css('#go')], frame: { selectors: [{ strategy: 'id' as const, value: 'app', stability: 'stable' as const }] } };

  it('clicks a required step target inside the iframe and reports the frame', async () => {
    const t = setup({ [PAGE]: framedGate() }, withSteps([{ kind: 'click', target }]));
    const result = await t.runner.run();
    expect(result.ok).toBe(true);
    expect(result.rows).toHaveLength(3);
    expect(t.browser.clicks).toEqual(['id=app >> nth=0 >> frame >> css=#go >> nth=0']);
    expect(result.report.steps[0]).toMatchObject({ outcome: 'ok', frame: { candidateIndex: 0 } });
  });

  it('fails a required step with missing-required when the iframe is missing, and skips an optional one', async () => {
    const page = { dom: catalog(cards(2)) };
    const required = await setup({ [PAGE]: page }, withSteps([{ kind: 'click', target }])).runner.run();
    expect(required).toMatchObject({ ok: false, reason: 'missing-required', fields: ['setup:0'] });
    expect(required.report.steps[0]).toMatchObject({ outcome: 'failed', frame: { outcome: { kind: 'unresolved' } } });
    const optional = await setup({ [PAGE]: page }, withSteps([{ kind: 'click', target, optional: true }])).runner.run();
    expect(optional.ok).toBe(true);
    expect(optional.report.steps[0]).toMatchObject({ outcome: 'skipped' });
  });
});

describe('per-step timeoutMs and optional await-user', () => {
  it('honors per-step timeoutMs on a wait step instead of the run navigation timeout', async () => {
    const t = setup(
      { [PAGE]: { dom: catalog(cards(1)) } },
      withSteps([{ kind: 'wait', target: { selectors: [css('#never-appears')] }, timeoutMs: 40 }]),
      { timeoutMs: 30_000 },
    );
    const start = Date.now();
    const result = await t.runner.run();
    const elapsed = Date.now() - start;
    expect(result).toMatchObject({ ok: false, reason: 'missing-required', fields: ['setup:0'] });
    if (!result.ok) expect(result.message).toContain('within 40 ms');
    expect(elapsed).toBeLessThan(2000);
  });

  it('skips an optional await-user step on timeout when guards are enabled', async () => {
    const t = setup(
      { [PAGE]: { dom: catalog(cards(2)) } },
      withSteps([{ kind: 'await-user', target: { selectors: [css('#never-appears')] }, until: 'appears', optional: true, timeoutMs: 30 }]),
      { guards: { enabled: true, timeoutMs: 30_000, pollMs: 5 } },
    );
    const result = await t.runner.run();
    expect(result.ok).toBe(true);
    expect(result.rows).toHaveLength(2);
    expect(result.report.steps[0]).toMatchObject({ kind: 'await-user', outcome: 'skipped' });
  });
});

describe('extended wait modes (appears, disappears, networkidle, response)', () => {
  it('completes wait until disappears when a spinner is detached or CSS-hidden', async () => {
    const spinner = h('div', { class: 'search-spinner', style: '' }, 'Loading...');
    const dom = catalog(cards(2));
    dom.children.push(spinner);
    const t = setup(
      { [PAGE]: { dom } },
      withSteps([{ kind: 'wait', until: 'disappears', target: { selectors: [css('.search-spinner')] }, timeoutMs: 2000 }]),
    );
    setTimeout(() => {
      spinner.attrs.style = 'display: none';
    }, 30);
    const result = await t.runner.run();
    expect(result.ok).toBe(true);
    expect(result.report.steps[0]).toMatchObject({ kind: 'wait', outcome: 'ok' });

    // Also completes when opacity: 0
    const spinner2 = h('div', { class: 'search-spinner', style: 'opacity: 0' }, 'Loading...');
    const dom2 = catalog(cards(2));
    dom2.children.push(spinner2);
    const t2 = setup(
      { [PAGE]: { dom: dom2 } },
      withSteps([{ kind: 'wait', until: 'disappears', target: { selectors: [css('.search-spinner')] }, timeoutMs: 200 }]),
    );
    const r2 = await t2.runner.run();
    expect(r2.ok).toBe(true);
  });

  it('waits until an initially hidden element becomes visible for wait until appears', async () => {
    const results = h('div', { class: 'results-ready', style: 'display: none' }, 'Ready');
    const dom = catalog(cards(1));
    dom.children.push(results);
    const t = setup(
      { [PAGE]: { dom } },
      withSteps([{ kind: 'wait', until: 'appears', target: { selectors: [css('.results-ready')] }, timeoutMs: 1000 }]),
    );
    setTimeout(() => {
      results.attrs.style = '';
    }, 30);
    const result = await t.runner.run();
    expect(result.ok).toBe(true);
    expect(result.report.steps[0]).toMatchObject({ kind: 'wait', outcome: 'ok' });
  });

  it('waits for networkidle and skips when optional on timeout', async () => {
    const ok = await setup(
      { [PAGE]: { dom: catalog(cards(2)), networkIdleDelayMs: 20 } },
      withSteps([{ kind: 'wait', until: 'networkidle', timeoutMs: 500 }]),
    ).runner.run();
    expect(ok.ok).toBe(true);
    expect(ok.report.steps[0]).toMatchObject({ kind: 'wait', outcome: 'ok' });

    const skipped = await setup(
      { [PAGE]: { dom: catalog(cards(2)), networkIdleDelayMs: 500 } },
      withSteps([{ kind: 'wait', until: 'networkidle', timeoutMs: 30, optional: true }]),
    ).runner.run();
    expect(skipped.ok).toBe(true);
    expect(skipped.report.steps[0]).toMatchObject({ kind: 'wait', outcome: 'skipped' });
  });

  it('waits for a response URL matching regex and skips optional on timeout', async () => {
    const t = setup(
      { [PAGE]: { dom: catalog(cards(2)) } },
      withSteps([{ kind: 'wait', until: 'response', value: '/api/search\\?q=', timeoutMs: 1000 }]),
    );
    setTimeout(() => {
      const s = t.browser.sessions.at(-1)!;
      s.emitRequest({ url: 'https://shop.test/api/search?q=mouse', status: 200, mime: 'application/json' });
    }, 30);
    const ok = await t.runner.run();
    expect(ok.ok).toBe(true);
    expect(ok.report.steps[0]).toMatchObject({ kind: 'wait', outcome: 'ok' });

    const skipped = await setup(
      { [PAGE]: { dom: catalog(cards(2)) } },
      withSteps([{ kind: 'wait', until: 'response', value: '/api/never', timeoutMs: 30, optional: true }]),
    ).runner.run();
    expect(skipped.ok).toBe(true);
    expect(skipped.report.steps[0]).toMatchObject({ kind: 'wait', outcome: 'skipped' });
  });
});
