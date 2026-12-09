import { describe, expect, it } from 'vitest';
import { loadRecipe, recipeJsonSchema, saveRecipe, validateRecipe, validateRecipeGraph, type Recipe } from '../src';

function baseRecipe(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schemaVersion: 3,
    name: 'jobs-list',
    url: 'https://work.test/jobs',
    vars: [{ name: 'region', type: 'string', default: 'us-west' }],
    item: { selectors: [{ strategy: 'css', value: '.job-card', stability: 'stable' }] },
    fields: [
      { name: 'title', type: 'text', selectors: [{ strategy: 'css', value: 'h3', stability: 'stable' }] },
      { name: 'job_url', type: 'url', selectors: [{ strategy: 'css', value: 'a.job', stability: 'stable' }] },
    ],
    steps: [{ kind: 'extract', table: 'items' }],
    ...overrides,
  };
}

describe('sub-recipe field schema and validation', () => {
  it('accepts a recipe field overriding URL from a sibling field without selectors', () => {
    const doc = baseRecipe({
      fields: [
        { name: 'job_url', type: 'url', selectors: [{ strategy: 'css', value: 'a.job', stability: 'stable' }] },
        {
          name: 'details',
          type: 'recipe',
          recipe: 'workatastartup-job',
          overrideUrl: { field: 'job_url' },
          vars: { region: { var: 'region' }, mode: 'full' },
          delayMs: 500,
          timeoutMs: 15000,
          optional: true,
        },
      ],
    });
    const result = validateRecipe(doc);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const saved = JSON.parse(saveRecipe(result.recipe)) as Record<string, unknown>;
    expect((saved.fields as Record<string, unknown>[])[1]).toMatchObject({
      name: 'details',
      type: 'recipe',
      recipe: 'workatastartup-job',
      overrideUrl: { field: 'job_url' },
      delayMs: 500,
      timeoutMs: 15000,
      optional: true,
    });
  });

  it('omits delayMs: 0 on save', () => {
    const recipe = loadRecipe(
      baseRecipe({
        fields: [
          { name: 'job_url', type: 'url', selectors: [{ strategy: 'css', value: 'a.job', stability: 'stable' }] },
          { name: 'details', type: 'recipe', recipe: 'workatastartup-job', overrideUrl: { field: 'job_url' }, delayMs: 0 },
        ],
      }),
    );
    const saved = JSON.parse(saveRecipe(recipe)) as Record<string, unknown>;
    expect((saved.fields as Record<string, unknown>[])[1]).not.toHaveProperty('delayMs');
  });

  it('rejects overrideUrl: "element" without selectors', () => {
    const result = validateRecipe(
      baseRecipe({
        fields: [
          { name: 'details', type: 'recipe', recipe: 'workatastartup-job', overrideUrl: 'element' },
        ],
      }),
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.some((e) => e.path.endsWith('.selectors'))).toBe(true);
  });

  it('rejects key: true on a recipe field', () => {
    const result = validateRecipe(
      baseRecipe({
        fields: [
          { name: 'job_url', type: 'url', selectors: [{ strategy: 'css', value: 'a.job', stability: 'stable' }] },
          { name: 'details', type: 'recipe', recipe: 'workatastartup-job', overrideUrl: { field: 'job_url' }, key: true },
        ],
      }),
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.some((e) => e.message.includes('cannot set key: true'))).toBe(true);
  });

  it('rejects recipe-only keys on scalar fields', () => {
    const result = validateRecipe(
      baseRecipe({
        fields: [
          { name: 'title', type: 'text', selectors: [{ strategy: 'css', value: 'h3', stability: 'stable' }], recipe: 'other' },
        ],
      }),
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.some((e) => e.path.endsWith('.recipe'))).toBe(true);
  });

  it('rejects unknown sibling field, recipe-field sibling ref, and undeclared parent var', () => {
    const result = validateRecipe(
      baseRecipe({
        fields: [
          { name: 'job_url', type: 'url', selectors: [{ strategy: 'css', value: 'a.job', stability: 'stable' }] },
          { name: 'first_sub', type: 'recipe', recipe: 'a', overrideUrl: { field: 'job_url' } },
          {
            name: 'second_sub',
            type: 'recipe',
            recipe: 'b',
            overrideUrl: { field: 'first_sub' },
            vars: { x: { field: 'nope' }, y: { var: 'missing_var' } },
          },
        ],
      }),
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.some((e) => e.message.includes('cannot reference recipe field "first_sub"'))).toBe(true);
    expect(result.errors.some((e) => e.message.includes('unknown sibling field "nope"'))).toBe(true);
    expect(result.errors.some((e) => e.message.includes('undeclared parent variable "missing_var"'))).toBe(true);
  });

  it('validates parameterized step target selectors and rejects undeclared, secret, and path vars', () => {
    const ok = validateRecipe(
      baseRecipe({
        vars: [{ name: 'title', type: 'string' }],
        flows: [
          {
            name: 'open',
            steps: [
              { kind: 'click', target: { selectors: [{ strategy: 'role', value: 'link|{title}', stability: 'stable' }] } },
            ],
          },
        ],
        steps: [{ kind: 'call', flow: 'open' }, { kind: 'extract', table: 'items' }],
      }),
    );
    expect(ok.ok).toBe(true);

    const bad = validateRecipe(
      baseRecipe({
        vars: [
          { name: 'api_key', type: 'string', secret: true },
          { name: 'doc', type: 'path' },
        ],
        flows: [
          {
            name: 'open',
            steps: [
              {
                kind: 'click',
                target: {
                  selectors: [
                    { strategy: 'css', value: '[data-k="{api_key}"]', stability: 'stable' },
                    { strategy: 'css', value: '[data-f="{doc}"]', stability: 'stable' },
                    { strategy: 'role', value: 'link|{ghost}', stability: 'stable' },
                  ],
                },
              },
            ],
          },
        ],
        steps: [{ kind: 'call', flow: 'open' }, { kind: 'extract', table: 'items' }],
      }),
    );
    expect(bad.ok).toBe(false);
    if (bad.ok) return;
    expect(bad.errors.some((e) => e.message.includes('secret variable "api_key"'))).toBe(true);
    expect(bad.errors.some((e) => e.message.includes('path variable "doc"'))).toBe(true);
    expect(bad.errors.some((e) => e.message.includes('undeclared variable "ghost"'))).toBe(true);
  });

  it('detects missing targets, self-cycles, and transitive cycles in validateRecipeGraph', async () => {
    const a = loadRecipe(
      baseRecipe({
        name: 'a',
        fields: [
          { name: 'job_url', type: 'url', selectors: [{ strategy: 'css', value: 'a', stability: 'stable' }] },
          { name: 'sub', type: 'recipe', recipe: 'b', overrideUrl: { field: 'job_url' } },
        ],
      }),
    );
    const b = loadRecipe(
      baseRecipe({
        name: 'b',
        fields: [
          { name: 'job_url', type: 'url', selectors: [{ strategy: 'css', value: 'a', stability: 'stable' }] },
          { name: 'back', type: 'recipe', recipe: 'a', overrideUrl: { field: 'job_url' } },
        ],
      }),
    );
    const self = loadRecipe(
      baseRecipe({
        name: 'self',
        fields: [
          { name: 'job_url', type: 'url', selectors: [{ strategy: 'css', value: 'a', stability: 'stable' }] },
          { name: 'loop', type: 'recipe', recipe: 'self', overrideUrl: { field: 'job_url' } },
        ],
      }),
    );
    const missing = loadRecipe(
      baseRecipe({
        name: 'missing',
        fields: [
          { name: 'job_url', type: 'url', selectors: [{ strategy: 'css', value: 'a', stability: 'stable' }] },
          { name: 'gone', type: 'recipe', recipe: 'does-not-exist', overrideUrl: { field: 'job_url' } },
        ],
      }),
    );
    const store = new Map<string, Recipe>([['a', a], ['b', b], ['self', self], ['missing', missing]]);
    const loader = async (name: string) => store.get(name) ?? null;

    const cycleErrors = await validateRecipeGraph(a, loader);
    expect(cycleErrors.some((e) => e.message.includes('a -> b -> a'))).toBe(true);

    const selfErrors = await validateRecipeGraph(self, loader);
    expect(selfErrors.some((e) => e.message.includes('self -> self'))).toBe(true);

    const missingErrors = await validateRecipeGraph(missing, loader);
    expect(missingErrors.some((e) => e.message.includes('does-not-exist'))).toBe(true);
  });

  it('includes recipe field type and properties in recipeJsonSchema()', () => {
    const schema = JSON.stringify(recipeJsonSchema());
    expect(schema).toContain('"recipe"');
    expect(schema).toContain('"overrideUrl"');
    expect(schema).toContain('"delayMs"');
    expect(schema).toContain('"timeoutMs"');
  });
});
