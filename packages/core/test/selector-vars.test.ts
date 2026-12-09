import { describe, expect, it, vi } from 'vitest';
import {
  candidatesResolver,
  fuzzyResolver,
  interpolateSelector,
  loadRecipe,
  MissingVariableError,
  runFlow,
  RunWindows,
  type Promotion,
  type RecipeVar,
  type SelectorCandidate,
} from '../src';
import { FakeBrowser, h } from '../src/testing';

describe('interpolateSelector', () => {
  const vars: RecipeVar[] = [
    { name: 'title', type: 'string' },
    { name: 'expr', type: 'string', raw: true },
    { name: 'api_key', type: 'string', secret: true },
  ];

  it('preserves exact text for role and text strategies', () => {
    const cand: SelectorCandidate = { strategy: 'role', value: 'link|{title}', stability: 'stable' };
    expect(interpolateSelector(cand, vars, { title: 'Senior Staff Engineer' }).value).toBe('link|Senior Staff Engineer');
  });

  it('auto-escapes quotes and backslashes for css and class strategies', () => {
    const cand: SelectorCandidate = { strategy: 'css', value: 'a[data-title="{title}"]', stability: 'stable' };
    expect(interpolateSelector(cand, vars, { title: 'Senior "Staff" \\ Eng' }).value).toBe(
      'a[data-title="Senior \\"Staff\\" \\\\ Eng"]',
    );
  });

  it('handles embedded quotes in xpath via concat()', () => {
    const cand: SelectorCandidate = { strategy: 'xpath', value: '//a[text()="{title}"]', stability: 'stable' };
    expect(interpolateSelector(cand, vars, { title: `Bob's "Great" Job` }).value).toBe(
      `//a[text()=concat("Bob's ", '"', "Great", '"', " Job")]`,
    );
  });

  it('substitutes raw variables verbatim', () => {
    const cand: SelectorCandidate = { strategy: 'css', value: 'a{expr}', stability: 'stable' };
    expect(interpolateSelector(cand, vars, { expr: '[data-id="7"]' }).value).toBe('a[data-id="7"]');
  });

  it('rejects secret variables and throws MissingVariableError when unset', () => {
    const secretCand: SelectorCandidate = { strategy: 'css', value: '[data-k="{api_key}"]', stability: 'stable' };
    expect(() => interpolateSelector(secretCand, vars, { api_key: 'shh' })).toThrow(/secret variable "api_key"/);

    const missingCand: SelectorCandidate = { strategy: 'role', value: 'link|{title}', stability: 'stable' };
    expect(() => interpolateSelector(missingCand, vars, {})).toThrow(MissingVariableError);
  });
});

describe('parameterized step target resolution and healing', () => {
  it('promotes the winning {var} template candidate without writing runtime values', async () => {
    const recipe = loadRecipe({
      schemaVersion: 3,
      name: 'spa-modal',
      url: 'https://spa.test/board',
      vars: [{ name: 'title', type: 'string' }],
      fields: [{ name: 'body', type: 'text', selectors: [{ strategy: 'css', value: 'p', stability: 'stable' }] }],
      flows: [
        {
          name: 'open',
          steps: [
            {
              kind: 'click',
              target: {
                selectors: [
                  { strategy: 'css', value: 'a[data-missing="{title}"]', stability: 'stable' },
                  { strategy: 'role', value: 'link|{title}', stability: 'stable' },
                ],
              },
            },
          ],
        },
      ],
      steps: [{ kind: 'call', flow: 'open' }, { kind: 'extract', table: 'items' }],
    });

    const browser = new FakeBrowser({
      'https://spa.test/board': {
        dom: h('html', {}, h('body', {}, h('a', { href: '#m' }, 'Senior Staff Engineer'), h('p', {}, 'Details'))),
      },
      'https://spa.test/board#m': {
        dom: h('html', {}, h('body', {}, h('p', {}, 'Modal Details'))),
      },
    });
    const session = await browser.open('/tmp/profile');
    await session.goto('https://spa.test/board', { timeoutMs: 1000 });
    const promotions: Promotion[] = [];
    const result = await runFlow(recipe, recipe.flows[0]!, session, {
      page: 1,
      windows: new RunWindows(session),
      vars: { title: 'Senior Staff Engineer' },
      timeoutMs: 1000,
      ladder: [candidatesResolver, fuzzyResolver],
      promote: true,
      cache: new Map(),
      onHealed: (p) => promotions.push(p),
    });

    expect(result.steps[0]?.outcome).toBe('healed');
    expect(promotions).toHaveLength(1);
    expect(promotions[0]!.newPrimary).toEqual({ strategy: 'role', value: 'link|{title}', stability: 'stable' });
    expect(promotions[0]!.selectors[0]!.value).toBe('link|{title}');
    expect(JSON.stringify(promotions[0]!.selectors)).not.toContain('Senior Staff Engineer');
  });

  it('skips fuzzy fingerprint matching when parameterized candidates fail', async () => {
    const recipe = loadRecipe({
      schemaVersion: 3,
      name: 'spa-modal',
      url: 'https://spa.test/board',
      vars: [{ name: 'title', type: 'string' }],
      fields: [{ name: 'body', type: 'text', selectors: [{ strategy: 'css', value: 'p', stability: 'stable' }] }],
      flows: [
        {
          name: 'open',
          steps: [
            {
              kind: 'click',
              optional: true,
              target: {
                selectors: [{ strategy: 'role', value: 'link|{title}', stability: 'stable' }],
                fingerprint: {
                  tag: 'a',
                  role: 'link',
                  name: 'Unrelated Link',
                  textSample: 'Unrelated Link',
                  attrs: {},
                  ancestors: ['body'],
                  bbox: { x: 0, y: 0, w: 100, h: 20 },
                },
              },
            },
          ],
        },
      ],
      steps: [{ kind: 'call', flow: 'open' }, { kind: 'extract', table: 'items' }],
    });

    const browser = new FakeBrowser({
      'https://spa.test/board': {
        dom: h('html', {}, h('body', {}, h('a', { href: '#other' }, 'Unrelated Link'), h('p', {}, 'Details'))),
      },
    });
    const session = await browser.open('/tmp/profile');
    await session.goto('https://spa.test/board', { timeoutMs: 1000 });
    const fuzzySpy = vi.spyOn(fuzzyResolver, 'resolve');
    const result = await runFlow(recipe, recipe.flows[0]!, session, {
      page: 1,
      windows: new RunWindows(session),
      vars: { title: 'Nonexistent Role' },
      timeoutMs: 1000,
      ladder: [candidatesResolver, fuzzyResolver],
      cache: new Map(),
    });

    expect(fuzzySpy).not.toHaveBeenCalled();
    expect(result.steps[0]?.outcome).toBe('skipped');
    expect(result.steps[0]?.notes).toContain('fuzzy matching disabled for parameterized target');
    fuzzySpy.mockRestore();
  });
});
