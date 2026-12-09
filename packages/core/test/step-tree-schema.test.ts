import { describe, expect, it } from 'vitest';
import {
  SCHEMA_VERSION,
  VERSION_1_GUIDANCE,
  VERSION_2_GUIDANCE,
  drivingTarget,
  hasAgentStep,
  hasDownloadStep,
  loadRecipe,
  nonUrlRecipeVariables,
  paginateOf,
  recipeJsonSchema,
  saveRecipe,
  validateRecipe,
  walkSteps,
} from '../src';

const cand = (value: string, strategy: 'css' | 'role' = 'css') => ({
  strategy,
  value,
  stability: 'stable' as const,
});

function baseRecipe(overrides: Record<string, unknown> = {}) {
  return {
    schemaVersion: 3,
    name: 'test-recipe',
    url: 'https://example.com',
    tables: [
      {
        name: 'items',
        fields: [{ name: 'title', type: 'text', selectors: [cand('h1')] }],
      },
    ],
    steps: [{ kind: 'extract', table: 'items' }],
    ...overrides,
  };
}

describe('schema v3, reusable lists, and step-tree validation', () => {
  it('uses schemaVersion 3 and rejects v1/v2 with rewrite guidance', () => {
    expect(SCHEMA_VERSION).toBe(3);
    expect(() => loadRecipe({ schemaVersion: 1, name: 'old', url: 'https://example.com' }, 'old.json')).toThrow(VERSION_1_GUIDANCE);
    expect(() => loadRecipe({ schemaVersion: 2, name: 'v2', url: 'https://example.com', sequence: [] }, 'v2.json')).toThrow(VERSION_2_GUIDANCE);
    expect(() => loadRecipe({ schemaVersion: 9, name: 'v9', url: 'https://example.com' }, 'v9.json')).toThrow('unsupported schemaVersion 9, expected 3');
  });

  it('rejects legacy top-level sequence and pagination keys', () => {
    const res = validateRecipe(baseRecipe({ sequence: [{ extract: 'items' }], pagination: { kind: 'next' } }));
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.errors.some((e) => e.path === '$.sequence')).toBe(true);
      expect(res.errors.some((e) => e.path === '$.pagination')).toBe(true);
    }
  });

  it('validates AliExpress SKU options recipe with named lists, if/else, each, $var self, and {index} value', () => {
    const doc = {
      schemaVersion: 3,
      name: 'aliexpress-sku',
      url: 'https://example.com/item/{id}',
      vars: [{ name: 'id', type: 'string' }],
      lists: [
        { name: 'sku-colors', selectors: [cand('.sku-color')], exclude: [cand('.hidden')] },
      ],
      tables: [
        {
          name: 'variants',
          fields: [
            { name: 'idx', type: 'number', value: '{ci}' },
            { name: 'color', type: 'text', scope: 'color', self: true },
            { name: 'price', type: 'number', scope: 'page', selectors: [cand('.sku-price')] },
          ],
        },
        {
          name: 'fallback-variant',
          fields: [
            { name: 'price', type: 'number', scope: 'page', selectors: [cand('.sku-price')] },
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
                    { kind: 'wait', target: { selectors: [cand('.sku-price')] } },
                    { kind: 'extract', table: 'variants' },
                  ],
                },
              ],
            },
          ],
          else: [{ kind: 'extract', table: 'fallback-variant' }],
        },
      ],
    };

    const recipe = loadRecipe(doc, 'aliexpress.json');
    expect(recipe.lists).toHaveLength(1);
    expect(recipe.steps).toHaveLength(1);
    expect(walkSteps(recipe.steps).length).toBeGreaterThanOrEqual(7);
    // Loop index {ci} is not treated as a recipe var
    expect([...nonUrlRecipeVariables(recipe)]).toEqual([]);

    // Round-trip via saveRecipe
    const saved = saveRecipe(recipe);
    const reloaded = loadRecipe(saved, 'saved.json');
    expect(reloaded.lists).toEqual(recipe.lists);
    expect(reloaded.steps).toEqual(recipe.steps);
  });

  it('omits empty lists and flows on saveRecipe', () => {
    const recipe = loadRecipe(baseRecipe());
    const parsed = JSON.parse(saveRecipe(recipe));
    expect(parsed.lists).toBeUndefined();
    expect(parsed.flows).toBeUndefined();
  });

  it('validates YC nested paginate (scroll, driving: companies) -> each $company -> if within $company -> each $job within $company', () => {
    const doc = {
      schemaVersion: 3,
      name: 'yc-jobs',
      url: 'https://example.com/companies',
      lists: [
        { name: 'companies', within: [cand('#results')], selectors: [cand(':scope > .co-card')] },
        { name: 'jobs', selectors: [cand('.job-row')] },
      ],
      tables: [
        {
          name: 'jobs-out',
          fields: [
            { name: 'company_idx', type: 'number', value: '{ci}' },
            { name: 'company', type: 'text', scope: 'company', selectors: [cand('.co-name')] },
            { name: 'job_title', type: 'text', scope: 'job', selectors: [cand('.job-title')] },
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
                  condition: { kind: 'exists', target: { selectors: [cand('.see-all')] }, within: '$company' },
                  then: [
                    { kind: 'click', target: { selectors: [cand('.see-all')], within: '$company' } },
                    { kind: 'wait', value: '300' },
                  ],
                },
                {
                  kind: 'each',
                  list: 'jobs',
                  within: '$company',
                  as: 'job',
                  optional: true,
                  do: [{ kind: 'extract', table: 'jobs-out' }],
                },
              ],
            },
          ],
        },
      ],
    };

    const recipe = loadRecipe(doc);
    const pag = paginateOf(recipe);
    expect(pag?.mode).toBe('scroll');
    expect(drivingTarget(pag!, recipe.lists, recipe.tables!)).toEqual({ kind: 'list', name: 'companies' });
  });

  it('rejects duplicate list names, unknown list refs, and table with both list and item', () => {
    const res = validateRecipe(
      baseRecipe({
        lists: [
          { name: 'dup', selectors: [cand('.a')] },
          { name: 'dup', selectors: [cand('.b')] },
        ],
        tables: [
          {
            name: 'items',
            list: 'missing-list',
            item: { selectors: [cand('.x')] },
            fields: [{ name: 'title', type: 'text', selectors: [cand('h1')] }],
          },
        ],
      }),
    );
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.errors.some((e) => e.message.includes('duplicate list name "dup"'))).toBe(true);
      expect(res.errors.some((e) => e.message.includes('cannot declare both list and item'))).toBe(true);
      expect(res.errors.some((e) => e.message.includes('unknown list "missing-list"'))).toBe(true);
    }
  });

  it('rejects out-of-scope $var in target.ref, target.within, each.within, if condition, and extract table fields', () => {
    const res = validateRecipe({
      schemaVersion: 3,
      name: 'bad-scope',
      url: 'https://example.com',
      lists: [{ name: 'jobs', selectors: [cand('.job')] }],
      tables: [
        {
          name: 'out',
          fields: [{ name: 'co', type: 'text', scope: 'company', selectors: [cand('.co')] }],
        },
      ],
      steps: [
        { kind: 'click', target: { ref: '$opt' } },
        { kind: 'click', target: { selectors: [cand('.btn')], within: '$company' } },
        { kind: 'each', list: 'jobs', within: '$company', as: 'job', do: [{ kind: 'extract', table: 'out' }] },
      ],
    });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.errors.some((e) => e.message.includes('$opt'))).toBe(true);
      expect(res.errors.some((e) => e.message.includes('$company') && e.path.includes('within'))).toBe(true);
      expect(res.errors.some((e) => e.message.includes('requires loop variable "$company"'))).toBe(true);
    }
  });

  it('rejects variable shadowing in nested each', () => {
    const res = validateRecipe({
      schemaVersion: 3,
      name: 'shadow',
      url: 'https://example.com',
      vars: [{ name: 'query', type: 'string' }],
      lists: [{ name: 'rows', selectors: [cand('.row')] }],
      tables: [{ name: 'out', fields: [{ name: 't', type: 'text', selectors: [cand('h1')] }] }],
      steps: [
        {
          kind: 'each',
          list: 'rows',
          as: 'row',
          index: 'query',
          do: [
            {
              kind: 'each',
              list: 'rows',
              as: 'row',
              do: [{ kind: 'extract', table: 'out' }],
            },
          ],
        },
      ],
    });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.errors.some((e) => e.message.includes('"query" shadows'))).toBe(true);
      expect(res.errors.some((e) => e.message.includes('"row" shadows'))).toBe(true);
    }
  });

  it('rejects calling a reactive flow and detects call cycles', () => {
    const res = validateRecipe({
      schemaVersion: 3,
      name: 'cycles',
      url: 'https://example.com',
      tables: [{ name: 'out', fields: [{ name: 't', type: 'text', selectors: [cand('h1')] }] }],
      flows: [
        { name: 'a', steps: [{ kind: 'call', flow: 'b' }] },
        { name: 'b', steps: [{ kind: 'call', flow: 'a' }] },
        { name: 'popup', trigger: { appears: { selectors: [cand('.modal')] } }, steps: [{ kind: 'click', target: { selectors: [cand('.close')] } }] },
      ],
      steps: [
        { kind: 'call', flow: 'a' },
        { kind: 'call', flow: 'popup' },
        { kind: 'extract', table: 'out' },
      ],
    });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.errors.some((e) => e.message.includes('cyclic flow call detected'))).toBe(true);
      expect(res.errors.some((e) => e.message.includes('reactive and cannot be called'))).toBe(true);
    }
  });

  it('rejects self: true on page scope and generates JSON schema without throwing', () => {
    const res = validateRecipe(
      baseRecipe({
        tables: [{ name: 'items', fields: [{ name: 'x', type: 'text', scope: 'page', self: true }] }],
      }),
    );
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.errors.some((e) => e.message.includes('self: true'))).toBe(true);
    }
    const jsonSchema = recipeJsonSchema();
    expect(jsonSchema).toBeTruthy();
  });

  it('detects download and agent steps recursively inside nested control flow', () => {
    const doc = baseRecipe({
      steps: [
        {
          kind: 'if',
          condition: { kind: 'exists', target: { selectors: [cand('.dl')] } },
          then: [
            { kind: 'download', value: 'file.pdf' },
            { kind: 'agent', goal: 'finish' },
            { kind: 'extract', table: 'items' },
          ],
        },
      ],
    });
    expect(hasDownloadStep(doc)).toBe(true);
    expect(hasAgentStep(doc)).toBe(true);
  });
});
