import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { draftFromRecipe, draftToRecipe, isReactive, loadRecipe, maxRetriesOf, paginationOf, RecipeError, recipeJsonSchema, saveRecipe, tablesOf, validateRecipe, type RecipeInput } from '../src';
import { tablesRecipe } from './helpers';

const referencePath = fileURLToPath(new URL('../../cli/fixtures/playground-catalog.json', import.meta.url));

function base(overrides: Partial<RecipeInput> = {}): RecipeInput {
  return {
    schemaVersion: 3,
    name: 'shop',
    url: 'https://example.com/c/{category}',
    vars: [{ name: 'category', type: 'string' }],
    fields: [
      {
        name: 'title',
        type: 'text',
        scope: 'page',
        selectors: [{ strategy: 'css', value: 'h1', stability: 'medium' }],
      },
    ],
    steps: [{ kind: 'extract', table: 'items' }],
    ...overrides,
  };
}

function errorsOf(input: unknown) {
  const result = validateRecipe(input);
  expect(result.ok).toBe(false);
  return result.errors;
}

describe('recipe versioning', () => {
  it('loads a valid version 2 recipe', () => {
    const recipe = loadRecipe(JSON.stringify(base()), '/r/shop.json');
    expect(recipe.name).toBe('shop');
  });

  it('rejects a version 1 recipe with rewrite guidance, naming the file', () => {
    const v1 = { ...base(), schemaVersion: 1, steps: [{ kind: 'click', target: { selectors: [{ strategy: 'css', value: 'b', stability: 'medium' }] } }] };
    const error = (() => {
      try {
        loadRecipe(v1, '/r/shop.json');
      } catch (e) {
        return e as Error;
      }
      return null;
    })();
    expect(error).toBeInstanceOf(RecipeError);
    expect(error!.message).toContain('/r/shop.json');
    expect(error!.message).toMatch(/reusable flows/);
    expect(error!.message).toMatch(/type and select steps into fill/);
    expect(error!.message).toMatch(/paginate/);
  });

  it('rejects top level sequence and pagination in version 3, naming the key', () => {
    const errors = errorsOf({ ...base(), sequence: [], pagination: { kind: 'none' } });
    expect(errors.map((e) => e.path)).toEqual(['$.sequence', '$.pagination']);
    expect(errors[1]!.message).toContain('paginate');
  });

  it('rejects an unknown version, naming the file and the value', () => {
    expect(() => loadRecipe({ ...base(), schemaVersion: 7 }, '/r/shop.json')).toThrowError(
      /\/r\/shop\.json.*7/,
    );
  });

  it('rejects a missing version', () => {
    const { schemaVersion: _, ...rest } = base();
    expect(() => loadRecipe(rest, '/r/shop.json')).toThrowError(/\/r\/shop\.json.*missing/);
  });

  it('reports invalid JSON with the file', () => {
    expect(() => loadRecipe('{ nope', '/r/bad.json')).toThrowError(/\/r\/bad\.json: invalid JSON/);
  });
});

describe('identity and URL template', () => {
  it('accepts declared variables', () => {
    const result = validateRecipe(
      base({
        url: 'https://example.com/c/{category}?page={n}',
        vars: [
          { name: 'category', type: 'string' },
          { name: 'n', type: 'string', default: '1' },
        ],
      }),
    );
    expect(result.ok).toBe(true);
  });

  it('rejects an undeclared variable and names it', () => {
    const errors = errorsOf(base({ vars: [] }));
    expect(errors).toHaveLength(1);
    expect(errors[0]!.path).toBe('$.url');
    expect(errors[0]!.message).toContain('category');
  });

  it('accepts secret and path variables', () => {
    const result = validateRecipe(
      base({
        vars: [
          { name: 'category', type: 'string' },
          { name: 'pass', type: 'string', secret: true },
          { name: 'video', type: 'path', default: '~/clips/demo.mp4' },
        ],
      }),
    );
    expect(result.ok).toBe(true);
  });

  it('rejects a secret with a default and names it', () => {
    const errors = errorsOf(base({ vars: [{ name: 'category', type: 'string' }, { name: 'pass', type: 'string', secret: true, default: 'x' }] }));
    expect(errors).toHaveLength(1);
    expect(errors[0]!.message).toContain('pass');
  });

  it('rejects a secret in the url template', () => {
    const errors = errorsOf(base({ vars: [{ name: 'category', type: 'string', secret: true }] }));
    expect(errors).toHaveLength(1);
    expect(errors[0]!.path).toBe('$.url');
    expect(errors[0]!.message).toContain('secret');
  });

  it('checks raw variables and refuses the {+name} syntax', () => {
    expect(validateRecipe(base({ url: 'https://example.com/c/{category}', vars: [{ name: 'category', type: 'string', raw: true }] })).ok).toBe(true);
    const secret = errorsOf(base({ vars: [{ name: 'category', type: 'string' }, { name: 'token', type: 'string', secret: true, raw: true }] }));
    expect(secret.some((e) => e.message.includes('token'))).toBe(true);
    const path = errorsOf(base({ vars: [{ name: 'category', type: 'string' }, { name: 'video', type: 'path', raw: true }] }));
    expect(path.some((e) => e.message.includes('video'))).toBe(true);
    expect(errorsOf(base({ url: 'https://example.com/c/{+category}' })).length).toBeGreaterThan(0);
  });


  it('rejects a name that is not kebab-case', () => {
    const errors = errorsOf(base({ name: 'My Shop' }));
    expect(errors[0]!.path).toBe('$.name');
  });
});

describe('item container', () => {
  const itemField = {
    name: 'title',
    type: 'text' as const,
    scope: 'item' as const,
    selectors: [{ strategy: 'css' as const, value: 'h2', stability: 'medium' as const }],
  };

  it('accepts item fields with an item block and exclusions', () => {
    const result = validateRecipe(
      base({
        item: {
          selectors: [{ strategy: 'testid', value: 'card', stability: 'stable' }],
          exclude: [{ strategy: 'css', value: '.ad', stability: 'medium' }],
        },
        fields: [itemField],
      }),
    );
    expect(result.ok).toBe(true);
  });

  it('accepts a list parent with its fingerprint and keeps it through load', () => {
    const within = [
      { strategy: 'role' as const, value: 'list', stability: 'stable' as const },
      { strategy: 'css' as const, value: 'ul.product-list', stability: 'medium' as const },
    ];
    const withinFingerprint = { tag: 'ul', role: 'list', textSample: '', attrs: {}, ancestors: ['main'], bbox: { x: 0, y: 0, w: 0, h: 0 } };
    const recipe = loadRecipe(
      base({
        item: { selectors: [{ strategy: 'role', value: 'listitem', stability: 'stable' }], within, withinFingerprint },
        fields: [itemField],
      }),
    );
    expect(recipe.item!.within).toEqual(within);
    expect(recipe.item!.withinFingerprint).toEqual(withinFingerprint);
  });

  it('rejects an empty list parent', () => {
    const errors = errorsOf(base({ item: { selectors: [{ strategy: 'testid', value: 'card', stability: 'stable' }], within: [] }, fields: [itemField] }));
    expect(errors[0]!.path).toBe('$.item.within');
  });

  it('leaves within absent on a recipe without one', () => {
    const recipe = loadRecipe(base({ item: { selectors: [{ strategy: 'testid', value: 'card', stability: 'stable' }] }, fields: [itemField] }));
    expect(recipe.item).toEqual({ selectors: [{ strategy: 'testid', value: 'card', stability: 'stable' }] });
    expect('within' in recipe.item!).toBe(false);
  });

  it('rejects an item scoped field without an item block, naming the field', () => {
    const errors = errorsOf(base({ fields: [itemField] }));
    expect(errors).toHaveLength(1);
    expect(errors[0]!.path).toBe('$.fields[0].scope');
    expect(errors[0]!.message).toContain('title');
  });
});

describe('fields', () => {
  const field = (name: string, extra: Record<string, unknown> = {}) => ({
    name,
    type: 'text',
    scope: 'page',
    selectors: [{ strategy: 'css', value: 'x', stability: 'fragile' }],
    ...extra,
  });

  it('requires at least one field', () => {
    const errors = errorsOf(base({ fields: [] }));
    expect(errors[0]!.path).toBe('$.fields');
  });

  it('defaults optional to false', () => {
    const recipe = loadRecipe(base());
    expect(recipe.fields![0]!.optional).toBe(false);
  });

  it('defaults fallback to false and leaves it out on save', () => {
    const recipe = loadRecipe(base());
    expect(recipe.fields![0]!.fallback).toBe(false);
    const saved = JSON.parse(saveRecipe(recipe));
    expect(saved.fields[0]).not.toHaveProperty('fallback');
    expect(loadRecipe(saved).fields![0]!.fallback).toBe(false);
  });

  it('keeps fallback true through a round-trip', () => {
    const recipe = loadRecipe(base({ fields: [field('a', { fallback: true })] as RecipeInput['fields'] }));
    expect(recipe.fields![0]!.fallback).toBe(true);
    const once = saveRecipe(recipe);
    expect(JSON.parse(once).fields[0].fallback).toBe(true);
    expect(saveRecipe(loadRecipe(once))).toBe(once);
  });

  it('leaves false fallback out of table fields on save', () => {
    const saved = JSON.parse(saveRecipe(loadRecipe(tablesRecipe())));
    for (const table of saved.tables) for (const f of table.fields) expect(f).not.toHaveProperty('fallback');
  });

  it('defaults hover to false and leaves it out on save', () => {
    const recipe = loadRecipe(base());
    expect(recipe.fields![0]!.hover).toBe(false);
    const saved = JSON.parse(saveRecipe(recipe));
    expect(saved.fields[0]).not.toHaveProperty('hover');
    for (const table of JSON.parse(saveRecipe(loadRecipe(tablesRecipe()))).tables) for (const f of table.fields) expect(f).not.toHaveProperty('hover');
  });

  it('keeps hover true through a round-trip, with the other flags', () => {
    const recipe = loadRecipe(base({ fields: [field('a', { hover: true, fallback: true, optional: true })] as RecipeInput['fields'] }));
    expect(recipe.fields![0]!.hover).toBe(true);
    const once = saveRecipe(recipe);
    expect(JSON.parse(once).fields[0]).toMatchObject({ hover: true, fallback: true, optional: true });
    expect(saveRecipe(loadRecipe(once))).toBe(once);
  });

  it('rejects a hover flag that is not a boolean, naming it', () => {
    const errors = errorsOf(base({ fields: [field('a', { hover: 'yes' })] as unknown as RecipeInput['fields'] }));
    expect(errors).toHaveLength(1);
    expect(errors[0]!.path).toBe('$.fields[0].hover');
  });

  it('rejects duplicate field names, naming the field', () => {
    const errors = errorsOf(base({ fields: [field('price'), field('price')] as RecipeInput['fields'] }));
    expect(errors).toHaveLength(1);
    expect(errors[0]!.path).toBe('$.fields[1].name');
    expect(errors[0]!.message).toContain('price');
  });

  it('rejects two dedup keys', () => {
    const errors = errorsOf(
      base({ fields: [field('a', { key: true }), field('b', { key: true })] as RecipeInput['fields'] }),
    );
    expect(errors).toHaveLength(1);
    expect(errors[0]!.path).toBe('$.fields[1].key');
  });

  it('rejects an empty selector list', () => {
    const errors = errorsOf(base({ fields: [field('a', { selectors: [] })] as RecipeInput['fields'] }));
    expect(errors[0]!.path).toBe('$.fields[0].selectors');
  });
});

describe('tables', () => {
  const table = (name: string, extra: Record<string, unknown> = {}) => ({
    name,
    fields: [{ name: 'title', type: 'text', selectors: [{ strategy: 'css', value: 'h1', stability: 'medium' }] }],
    ...extra,
  });
  const withTables = (tables: unknown[]): RecipeInput => {
    const { fields: _fields, ...rest } = base();
    const names = tables.flatMap((t) => (typeof (t as { name?: unknown }).name === 'string' ? [(t as { name: string }).name] : []));
    return { ...rest, tables, steps: [...new Set(names)].map((table) => ({ kind: 'extract', table })) } as RecipeInput;
  };

  it('accepts a page table and a list table, with scopes defaulting from the table', () => {
    const recipe = loadRecipe(tablesRecipe());
    const [page, products, questions] = tablesOf(recipe);
    expect([page!.name, products!.name, questions!.name]).toEqual(['page', 'products', 'questions']);
    expect(page!.item).toBeUndefined();
    expect(page!.fields[0]!.scope).toBe('page');
    expect(products!.fields.map((f) => f.scope)).toEqual(['item', 'item']);
    expect(recipe.fields).toBeUndefined();
  });

  it('reads the shorthand as one table named items', () => {
    const recipe = loadRecipe(base());
    expect(tablesOf(recipe)).toEqual([{ name: 'items', fields: recipe.fields }]);
    expect(recipe.tables).toBeUndefined();
  });

  it('accepts a single table in the tables form', () => {
    expect(validateRecipe(withTables([table('results')])).ok).toBe(true);
  });

  it('defaults scope to item in a table with an item block, and to page in the shorthand without one', () => {
    const recipe = loadRecipe(withTables([table('results', { item: { selectors: [{ strategy: 'css', value: 'li', stability: 'medium' }] } })]));
    expect(tablesOf(recipe)[0]!.fields[0]!.scope).toBe('item');
    const { scope: _scope, ...unscoped } = base().fields![0]!;
    expect(loadRecipe(base({ fields: [unscoped] })).fields![0]!.scope).toBe('page');
  });

  it('rejects tables together with top level fields, naming both', () => {
    const errors = errorsOf({ ...base(), tables: [table('results')], steps: [{ kind: 'extract', table: 'results' }] });
    expect(errors).toHaveLength(1);
    expect(errors[0]!.path).toBe('$.tables');
    expect(errors[0]!.message).toMatch(/tables.*fields/);
  });

  it('accepts a recipe with neither tables nor fields that only runs flows', () => {
    const { fields: _fields, ...bare } = base();
    const flows = [{ name: 'submit', steps: [{ kind: 'click', target: { selectors: [{ strategy: 'css', value: 'button', stability: 'medium' }] } }] }];
    const recipe = loadRecipe({ ...bare, flows, steps: [{ kind: 'call', flow: 'submit' }] });
    expect(tablesOf(recipe)).toEqual([]);
  });

  it('rejects duplicate table names, naming the table', () => {
    const errors = errorsOf(withTables([table('results'), table('results')]));
    expect(errors).toHaveLength(1);
    expect(errors[0]!.path).toBe('$.tables[1].name');
    expect(errors[0]!.message).toContain('results');
  });

  it('rejects an item scoped field in a table without an item block, naming the table and the field', () => {
    const errors = errorsOf(
      withTables([table('page', { fields: [{ name: 'heading', type: 'text', scope: 'item', selectors: [{ strategy: 'css', value: 'h1', stability: 'medium' }] }] })]),
    );
    expect(errors).toHaveLength(1);
    expect(errors[0]!.path).toBe('$.tables[0].fields[0].scope');
    expect(errors[0]!.message).toContain('"page"');
    expect(errors[0]!.message).toContain('"heading"');
  });

  it('accepts a framed table and a framed shorthand, and reads the shorthand frame into its table', () => {
    const frame = { selectors: [{ strategy: 'id' as const, value: 'iframeApplication', stability: 'stable' as const }] };
    const item = { selectors: [{ strategy: 'css', value: 'li', stability: 'medium' }] };
    expect(validateRecipe(withTables([table('results', { frame, item })])).ok).toBe(true);
    const recipe = loadRecipe(base({ frame }));
    expect(tablesOf(recipe)[0]!.frame).toEqual(frame);
  });

  it('rejects a frame inside a frame, naming the table', () => {
    const frame = { selectors: [{ strategy: 'id', value: 'outer', stability: 'stable' }], frame: { selectors: [{ strategy: 'id', value: 'inner', stability: 'stable' }] } };
    const errors = errorsOf(withTables([table('results', { frame })]));
    expect(errors).toHaveLength(1);
    expect(errors[0]!.path).toBe('$.tables[0].frame.frame');
    expect(errors[0]!.message).toContain('"results"');
  });

  it('accepts the same field name in two tables', () => {
    expect(validateRecipe(withTables([table('page'), table('products')])).ok).toBe(true);
  });

  it('rejects duplicate field names and two keys within one table', () => {
    const field = (name: string, key = false) => ({ name, type: 'text', selectors: [{ strategy: 'css', value: 'x', stability: 'fragile' }], ...(key ? { key } : {}) });
    const dup = errorsOf(withTables([table('results', { fields: [field('price'), field('price')] })]));
    expect(dup.map((e) => e.path)).toEqual(['$.tables[0].fields[1].name']);
    expect(dup[0]!.message).toContain('price');
    const keys = errorsOf(withTables([table('results', { fields: [field('a', true), field('b', true)] })]));
    expect(keys.map((e) => e.path)).toEqual(['$.tables[0].fields[1].key']);
  });

  it('rejects a table name that is not kebab-case', () => {
    expect(errorsOf(withTables([table('My Table')]))[0]!.path).toBe('$.tables[0].name');
  });
});

describe('selector candidates', () => {
  it('accepts a role candidate with a name', () => {
    const result = validateRecipe(
      base({
        fields: [
          {
            name: 'title',
            type: 'text',
            scope: 'page',
            selectors: [{ strategy: 'role', value: 'heading|Wireless Mouse', stability: 'stable' }],
          },
        ],
      }),
    );
    expect(result.ok).toBe(true);
  });

  it('accepts a class candidate', () => {
    const recipe = loadRecipe(
      base({
        fields: [
          { name: 'price', type: 'text', scope: 'page', selectors: [{ strategy: 'class', value: 'span.price.kXeqYt', stability: 'fragile' }] },
        ],
      }),
    );
    expect(recipe.fields![0]!.selectors[0]).toEqual({ strategy: 'class', value: 'span.price.kXeqYt', stability: 'fragile' });
  });

  it('rejects an unknown strategy and names it', () => {
    const input = base();
    (input.fields![0]!.selectors![0] as { strategy: string }).strategy = 'magic';
    const errors = errorsOf(input);
    expect(errors).toHaveLength(1);
    expect(errors[0]!.path).toBe('$.fields[0].selectors[0].strategy');
    expect(errors[0]!.message).toContain('magic');
  });
});

describe('reserved blocks', () => {
  it('fills defaults when optional blocks are absent', () => {
    const recipe = loadRecipe(base());
    expect(recipe.flows).toEqual([]);
    expect(recipe.guards).toEqual([
      { kind: 'login', enabled: true },
      { kind: 'captcha', enabled: true },
      { kind: 'zero-fields', enabled: true },
    ]);
    expect(recipe.healing).toEqual({ fuzzyThreshold: 0.7, llm: true });
  });

  it('rejects a fuzzy threshold outside 0..1', () => {
    const errors = errorsOf(base({ healing: { fuzzyThreshold: 1.5 } }));
    expect(errors[0]!.path).toBe('$.healing.fuzzyThreshold');
  });

  it('rejects an unknown guard kind', () => {
    const errors = errorsOf(base({ guards: [{ kind: 'paywall' as 'login', enabled: true }] }));
    expect(errors[0]!.path).toBe('$.guards[0].kind');
  });
});

describe('paginate block', () => {
  const next = { selectors: [{ strategy: 'role' as const, value: 'link|Next', stability: 'stable' as const }] };

  it('accepts a url paginate block with defaults filled in', () => {
    const recipe = loadRecipe(
      base({
        url: 'https://example.com/c/{category}?page={n}',
        vars: [
          { name: 'category', type: 'string' },
          { name: 'n', type: 'string', default: '1' },
        ],
        steps: [{ kind: 'paginate', mode: 'url', param: { name: 'n', start: 1, step: 1 }, limit: 3, do: [{ kind: 'extract', table: 'items' }] }],
      }),
    );
    expect(paginationOf(recipe)).toEqual({ kind: 'url', param: { name: 'n', start: 1, step: 1 }, limit: 3, stopRules: [], delayMs: 0 });
  });

  it('reads no paginate block as kind none, one page', () => {
    expect(paginationOf(loadRecipe(base()))).toEqual({ kind: 'none', limit: 1, stopRules: [], delayMs: 0 });
  });

  it('accepts limit "all" and stop rules', () => {
    const result = validateRecipe(base({ steps: [{ kind: 'paginate', mode: 'next', target: next, limit: 'all', stopRules: ['no-new-items', 'target-missing'], do: [{ kind: 'extract', table: 'items' }] }] }));
    expect(result.ok).toBe(true);
  });

  it('rejects next without a target, naming the paginate block', () => {
    const errors = errorsOf(base({ steps: [{ kind: 'paginate', mode: 'next', do: [{ kind: 'extract', table: 'items' }] }] }));
    expect(errors.map((e) => e.path)).toEqual(['$.steps[0].target']);
  });

  it('checks the driving table: known, with a list/item block', () => {
    const item = { selectors: [{ strategy: 'css' as const, value: 'li', stability: 'medium' as const }] };
    const fields = [{ name: 'title', type: 'text' as const, selectors: [{ strategy: 'css' as const, value: 'h2', stability: 'medium' as const }] }];
    const { fields: _f, ...rest } = base();
    const input = (driving: string, inDo: string[]): RecipeInput => ({
      ...rest,
      tables: [{ name: 'page', fields }, { name: 'products', item, fields }],
      steps: [
        ...['page', 'products'].filter((t) => !inDo.includes(t)).map((table) => ({ kind: 'extract' as const, table })),
        { kind: 'paginate' as const, mode: 'scroll' as const, driving, do: inDo.map((table) => ({ kind: 'extract' as const, table })) },
      ],
    });
    expect(validateRecipe(input('products', ['page', 'products'])).ok).toBe(true);
    expect(errorsOf(input('nope', ['page', 'products']))[0]!.message).toContain('not a declared list or table');
    expect(errorsOf(input('page', ['page', 'products']))[0]!.message).toContain('no list or item block');
  });

  it('allows extracting the same table in multiple branches', () => {
    const item = { selectors: [{ strategy: 'css' as const, value: 'li', stability: 'medium' as const }] };
    const fields = [{ name: 'title', type: 'text' as const, selectors: [{ strategy: 'css' as const, value: 'h2', stability: 'medium' as const }] }];
    const { fields: _f, ...rest } = base();
    const res = validateRecipe({
      ...rest,
      tables: [{ name: 'summary', fields }, { name: 'products', item, fields }],
      steps: [{ kind: 'extract', table: 'summary' }, { kind: 'paginate', mode: 'scroll', do: [{ kind: 'extract', table: 'products' }, { kind: 'extract', table: 'summary' }] }],
    });
    expect(res.ok).toBe(true);
  });

  it('round-trips paginate timeoutMs when set and omits it on save when unset', () => {
    const withTimeout = loadRecipe(base({ steps: [{ kind: 'paginate', mode: 'scroll', timeoutMs: 5000, do: [{ kind: 'extract', table: 'items' }] }] }));
    expect(paginationOf(withTimeout).timeoutMs).toBe(5000);
    const savedWith = JSON.parse(saveRecipe(withTimeout)) as { steps: Array<Record<string, unknown>> };
    expect(savedWith.steps[0]!.timeoutMs).toBe(5000);

    const withoutTimeout = loadRecipe(base({ steps: [{ kind: 'paginate', mode: 'scroll', do: [{ kind: 'extract', table: 'items' }] }] }));
    expect(paginationOf(withoutTimeout).timeoutMs).toBeUndefined();
    const savedWithout = JSON.parse(saveRecipe(withoutTimeout)) as { steps: Array<Record<string, unknown>> };
    expect('timeoutMs' in savedWithout.steps[0]!).toBe(false);
  });

  it('rejects non-positive or non-integer paginate timeoutMs', () => {
    for (const bad of [0, -500, 1.5]) {
      const errors = errorsOf(base({ steps: [{ kind: 'paginate', mode: 'scroll', timeoutMs: bad, do: [{ kind: 'extract', table: 'items' }] }] }));
      expect(errors.some((e) => e.path === '$.steps[0].timeoutMs')).toBe(true);
    }
  });
});

describe('flows', () => {
  const accept = { selectors: [{ strategy: 'role' as const, value: 'button|Accept', stability: 'stable' as const }] };
  const login = { selectors: [{ strategy: 'role' as const, value: 'button|Log in', stability: 'stable' as const }] };
  const withFlows = (flows: unknown[], steps: unknown[] = [{ kind: 'extract', table: 'items' }], extra: Partial<RecipeInput> = {}) =>
    ({ ...base(extra), flows, steps }) as RecipeInput;

  it('accepts a called flow and a reactive flow, with the reactive defaults', () => {
    const recipe = loadRecipe(
      withFlows(
        [
          { name: 'reach-report', steps: [{ kind: 'click', target: accept }, { kind: 'wait', value: '100' }, { kind: 'click', target: accept, optional: true }] },
          { name: 'login-wall', trigger: { appears: login }, steps: [{ kind: 'click', target: login }] },
        ],
        [{ kind: 'call', flow: 'reach-report' }, { kind: 'extract', table: 'items' }],
      ),
    );
    expect(recipe.flows.map((f) => isReactive(f))).toEqual([false, true]);
    expect(maxRetriesOf(recipe.flows[1]!)).toBe(2);
    expect(recipe.flows[1]!.recover).toBeUndefined();
    expect(recipe.flows[0]!.steps[0]).toEqual({ kind: 'click', target: accept, window: 'same', optional: false });
  });

  it('rejects duplicate flow names, naming the flow', () => {
    const flow = { name: 'setup', steps: [{ kind: 'click', target: accept }] };
    const errors = errorsOf(withFlows([flow, flow], [{ kind: 'call', flow: 'setup' }, { kind: 'extract', table: 'items' }]));
    expect(errors.map((e) => e.path)).toEqual(['$.flows[1].name']);
    expect(errors[0]!.message).toContain('setup');
  });

  it('rejects maxRetries and recover on a called flow', () => {
    const errors = errorsOf(withFlows([{ name: 'setup', maxRetries: 3, recover: true, steps: [{ kind: 'click', target: accept }] }], [{ kind: 'call', flow: 'setup' }, { kind: 'extract', table: 'items' }]));
    expect(errors.map((e) => e.path)).toEqual(['$.flows[0].maxRetries', '$.flows[0].recover']);
  });

  it('rejects a fill step without a target, naming the flow and the step index', () => {
    const errors = errorsOf(withFlows([{ name: 'search', steps: [{ kind: 'fill', value: 'mouse' }] }], [{ kind: 'call', flow: 'search' }, { kind: 'extract', table: 'items' }]));
    expect(errors).toHaveLength(1);
    expect(errors[0]!.path).toBe('$.flows[0].steps[0].target');
    expect(errors[0]!.message).toContain('"search"');
    expect(errors[0]!.message).toContain('step 1');
  });

  it('applies the per-kind rules', () => {
    const errors = errorsOf(
      withFlows(
        [
          {
            name: 'setup',
            steps: [
              { kind: 'fill', target: accept },
              { kind: 'press' },
              { kind: 'wait', value: 'soon' },
              { kind: 'await-user', target: login },
              { kind: 'click', target: accept, until: 'appears' },
            ],
          },
        ],
        [{ kind: 'call', flow: 'setup' }, { kind: 'extract', table: 'items' }],
      ),
    );
    expect(errors.map((e) => e.path)).toEqual(['$.flows[0].steps[0].value', '$.flows[0].steps[1].value', '$.flows[0].steps[2]', '$.flows[0].steps[3].until', '$.flows[0].steps[4].until']);
  });

  it('accepts await-user with until and a timeout, and popup steps', () => {
    const recipe = loadRecipe(
      withFlows([{ name: 'login', steps: [{ kind: 'click', target: login }, { kind: 'await-user', target: login, until: 'disappears', timeoutMs: 60000, window: 'popup', label: 'Log in to SOL' }] }], [{ kind: 'call', flow: 'login' }, { kind: 'extract', table: 'items' }]),
    );
    expect(recipe.flows[0]!.steps[1]).toMatchObject({ kind: 'await-user', until: 'disappears', timeoutMs: 60000, window: 'popup' });
  });

  it('accepts optional positive timeoutMs on any step kind and rejects non-positive values', () => {
    const steps = [
      { kind: 'wait', target: accept, timeoutMs: 5000 },
      { kind: 'click', target: accept, timeoutMs: 3000 },
      { kind: 'fill', target: accept, value: 'hello', timeoutMs: 4000 },
      { kind: 'press', value: 'Enter', timeoutMs: 2000 },
      { kind: 'download', timeoutMs: 10000 },
      { kind: 'agent', goal: 'Submit form', timeoutMs: 15000 },
      { kind: 'await-user', target: login, until: 'disappears', timeoutMs: 60000 },
    ];
    const recipe = loadRecipe(withFlows([{ name: 'all', steps }], [{ kind: 'call', flow: 'all' }, { kind: 'extract', table: 'items' }]));
    expect(recipe.flows[0]!.steps.map((s) => (s as { timeoutMs?: number }).timeoutMs)).toEqual([5000, 3000, 4000, 2000, 10000, 15000, 60000]);

    for (const bad of [0, -100]) {
      const errors = errorsOf(withFlows([{ name: 'bad', steps: [{ kind: 'click', target: accept, timeoutMs: bad }] }], [{ kind: 'call', flow: 'bad' }, { kind: 'extract', table: 'items' }]));
      expect(errors.map((e) => e.path)).toEqual(['$.flows[0].steps[0].timeoutMs']);
    }
  });

  it('validates all five wait modes and rejects invalid until/target/value/regex combinations', () => {
    const valid = withFlows(
      [
        {
          name: 'waits',
          steps: [
            { kind: 'wait', value: '500' },
            { kind: 'wait', target: accept },
            { kind: 'wait', until: 'appears', target: accept },
            { kind: 'wait', until: 'disappears', target: accept },
            { kind: 'wait', until: 'networkidle' },
            { kind: 'wait', until: 'response', value: '/api/search\\?q=' },
          ],
        },
      ],
      [{ kind: 'call', flow: 'waits' }, { kind: 'extract', table: 'items' }],
    );
    expect(validateRecipe(valid).errors).toEqual([]);
    expect(loadRecipe(valid).flows[0]!.steps.map((s) => (s as { until?: string }).until)).toEqual([undefined, undefined, 'appears', 'disappears', 'networkidle', 'response']);

    // Invalid regex on wait response
    const badRegex = errorsOf(withFlows([{ name: 'w', steps: [{ kind: 'wait', until: 'response', value: '[unclosed' }] }], [{ kind: 'call', flow: 'w' }, { kind: 'extract', table: 'items' }]));
    expect(badRegex.map((e) => e.path)).toEqual(['$.flows[0].steps[0].value']);
    expect(badRegex[0]!.message).toContain('invalid response regex');

    // Mismatched target/value and invalid until on wait / non-wait
    const badCombos = errorsOf(
      withFlows(
        [
          {
            name: 'w',
            steps: [
              { kind: 'wait', until: 'disappears' },
              { kind: 'wait', until: 'networkidle', target: accept },
              { kind: 'wait', until: 'networkidle', value: '500' },
              { kind: 'wait', until: 'response', target: accept, value: '/api' },
              { kind: 'wait', until: 'download' },
              { kind: 'await-user', target: login, until: 'networkidle' },
              { kind: 'agent', goal: 'Go', until: 'response' },
            ],
          },
        ],
        [{ kind: 'call', flow: 'w' }, { kind: 'extract', table: 'items' }],
      ),
    );
    expect(badCombos.map((e) => e.path)).toEqual([
      '$.flows[0].steps[0].target',
      '$.flows[0].steps[1].target',
      '$.flows[0].steps[2].value',
      '$.flows[0].steps[3].target',
      '$.flows[0].steps[4].until',
      '$.flows[0].steps[5].until',
      '$.flows[0].steps[6].until',
    ]);
  });

  it('rejects an undeclared variable in a fill value and names it', () => {
    const errors = errorsOf(withFlows([{ name: 'search', steps: [{ kind: 'fill', target: accept, value: '{query}' }] }], [{ kind: 'call', flow: 'search' }, { kind: 'extract', table: 'items' }]));
    expect(errors).toHaveLength(1);
    expect(errors[0]!.path).toBe('$.flows[0].steps[0].value');
    expect(errors[0]!.message).toContain('query');
  });

  it('accepts a download step with a variable in its value and no target', () => {
    const recipe = loadRecipe(withFlows([{ name: 'fetch', steps: [{ kind: 'download', value: '{category}.pdf' }] }], [{ kind: 'call', flow: 'fetch' }, { kind: 'extract', table: 'items' }]));
    expect(recipe.flows[0]!.steps[0]).toEqual({ kind: 'download', value: '{category}.pdf', window: 'same', optional: false });
  });

  it('rejects an undeclared variable in a download value', () => {
    const errors = errorsOf(withFlows([{ name: 'fetch', steps: [{ kind: 'download', value: '{id}.pdf' }] }], [{ kind: 'call', flow: 'fetch' }, { kind: 'extract', table: 'items' }]));
    expect(errors.map((e) => e.path)).toEqual(['$.flows[0].steps[0].value']);
    expect(errors[0]!.message).toContain('id');
  });

  it('validates an agent step with a goal variable', () => {
    const input = withFlows([{ name: 'grab', steps: [{ kind: 'agent', goal: 'Download the PDF for {title}', until: 'download', maxTurns: 10 }] }], [{ kind: 'call', flow: 'grab' }, { kind: 'extract', table: 'items' }]);
    const result = validateRecipe({ ...input, vars: [{ name: 'title', type: 'string' }, { name: 'category', type: 'string' }] });
    expect(result.errors).toEqual([]);
    const recipe = loadRecipe({ ...input, vars: [{ name: 'title', type: 'string' }, { name: 'category', type: 'string' }] });
    
    expect(recipe.flows[0]!.steps[0]).toMatchObject({ kind: 'agent', goal: 'Download the PDF for {title}', until: 'download', maxTurns: 10 });
  });

  it('rejects an undeclared variable in an agent goal', () => {
    const errors = errorsOf(withFlows([{ name: 'grab', steps: [{ kind: 'agent', goal: 'Find {thing}' }] }], [{ kind: 'call', flow: 'grab' }, { kind: 'extract', table: 'items' }]));
    expect(errors.map((e) => e.path)).toEqual(['$.flows[0].steps[0].goal']);
  });

  it('rejects an agent step with a target and no watching until', () => {
    for (const until of [undefined, 'download']) {
      const errors = errorsOf(withFlows([{ name: 'grab', steps: [{ kind: 'agent', goal: 'Go', target: accept, until }] }], [{ kind: 'call', flow: 'grab' }, { kind: 'extract', table: 'items' }]));
      expect(errors.map((e) => e.path)).toEqual(['$.flows[0].steps[0].target']);
      expect(errors[0]!.message).toContain('step 1 (agent)');
      expect(errors[0]!.message).toContain('an agent step has a target only with until appears or disappears');
    }
  });

  it('validates an agent step with until appears or disappears and a target, scoped to site', () => {
    for (const until of ['appears', 'disappears']) {
      const input = withFlows([{ name: 'send', steps: [{ kind: 'agent', goal: 'Send the contact form', scope: 'site', until, target: accept }] }], [{ kind: 'call', flow: 'send' }, { kind: 'extract', table: 'items' }]);
      expect(validateRecipe(input).errors).toEqual([]);
      expect(loadRecipe(input).flows[0]!.steps[0]).toMatchObject({ scope: 'site', until });
    }
  });

  it('rejects an agent step with until appears or disappears and no target', () => {
    for (const until of ['appears', 'disappears']) {
      const errors = errorsOf(withFlows([{ name: 'grab', steps: [{ kind: 'agent', goal: 'Go', until }] }], [{ kind: 'call', flow: 'grab' }, { kind: 'extract', table: 'items' }]));
      expect(errors.map((e) => e.path)).toEqual(['$.flows[0].steps[0].target']);
      expect(errors[0]!.message).toContain('step 1 (agent)');
      expect(errors[0]!.message).toContain(`needs a target for until ${until}`);
    }
  });

  it('rejects an agent step without a goal', () => {
    const errors = errorsOf(withFlows([{ name: 'grab', steps: [{ kind: 'agent', goal: ' ', until: 'download' }] }], [{ kind: 'call', flow: 'grab' }, { kind: 'extract', table: 'items' }]));
    expect(errors.map((e) => e.path)).toEqual(['$.flows[0].steps[0].goal']);
  });

  it('rejects scope domain on an agent step, naming page and site', () => {
    const errors = errorsOf(withFlows([{ name: 'grab', steps: [{ kind: 'agent', goal: 'Go', scope: 'domain' }] }], [{ kind: 'call', flow: 'grab' }, { kind: 'extract', table: 'items' }]));
    expect(errors.map((e) => e.path)).toEqual(['$.flows[0].steps[0].scope']);
    expect(errors[0]!.message).toContain('page, site');
  });

  it('validates submit stop on an agent step', () => {
    const input = withFlows([{ name: 'grab', steps: [{ kind: 'agent', goal: 'Go', submit: 'stop' }] }], [{ kind: 'call', flow: 'grab' }, { kind: 'extract', table: 'items' }]);
    expect(validateRecipe(input).errors).toEqual([]);
    expect(loadRecipe(input).flows[0]!.steps[0]).toMatchObject({ submit: 'stop' });
  });

  it('rejects submit on a click step, naming the step and submit', () => {
    const errors = errorsOf(withFlows([{ name: 'grab', steps: [{ kind: 'click', target: accept, submit: 'allow' }] }], [{ kind: 'call', flow: 'grab' }, { kind: 'extract', table: 'items' }]));
    expect(errors.map((e) => e.path)).toEqual(['$.flows[0].steps[0].submit']);
    expect(errors[0]!.message).toContain('submit');
    expect(errors[0]!.message).toContain('click');
  });

  it('rejects an unknown submit value, naming ask, allow, and stop', () => {
    const errors = errorsOf(withFlows([{ name: 'grab', steps: [{ kind: 'agent', goal: 'Go', submit: 'maybe' }] }], [{ kind: 'call', flow: 'grab' }, { kind: 'extract', table: 'items' }]));
    expect(errors.map((e) => e.path)).toEqual(['$.flows[0].steps[0].submit']);
    expect(errors[0]!.message).toContain('ask, allow, stop');
  });

  it('rejects goal on a click step, naming the step and goal', () => {
    const errors = errorsOf(withFlows([{ name: 'grab', steps: [{ kind: 'click', target: accept, goal: 'x' }] }], [{ kind: 'call', flow: 'grab' }, { kind: 'extract', table: 'items' }]));
    expect(errors.map((e) => e.path)).toEqual(['$.flows[0].steps[0].goal']);
    expect(errors[0]!.message).toContain('goal');
    expect(errors[0]!.message).toContain('click');
  });

  it('reserves the downloads table name in a recipe with a download step', () => {
    const field = { name: 'title', type: 'text' as const, selectors: [{ strategy: 'css' as const, value: 'h1', stability: 'medium' as const }] };
    const input = { ...base(), fields: undefined, tables: [{ name: 'downloads', fields: [field] }], flows: [{ name: 'fetch', steps: [{ kind: 'download' }] }], steps: [{ kind: 'call', flow: 'fetch' }, { kind: 'extract', table: 'downloads' }] };
    const errors = errorsOf(input);
    expect(errors.map((e) => e.path)).toEqual(['$.tables[0].name']);
    expect(errors[0]!.message).toContain('downloads');
    expect(validateRecipe({ ...input, flows: [{ name: 'fetch', steps: [{ kind: 'click', target: accept }] }] }).ok).toBe(true);
  });

  it('leaves an empty flows list out on save and round-trips flows', () => {
    expect(JSON.parse(saveRecipe(loadRecipe(base()))).flows).toBeUndefined();
    const input = withFlows([{ name: 'search', steps: [{ kind: 'fill', target: accept, value: '{q}', label: 'search' }] }], [{ kind: 'call', flow: 'search' }, { kind: 'extract', table: 'items' }], {
      vars: [{ name: 'category', type: 'string' }, { name: 'q', type: 'string' }],
    });
    const once = saveRecipe(loadRecipe(input));
    expect(saveRecipe(loadRecipe(once))).toBe(once);
    expect(JSON.parse(once).flows[0].steps[0].value).toBe('{q}');
  });
});

describe('sequence', () => {
  const step = { kind: 'click', target: { selectors: [{ strategy: 'css' as const, value: 'button', stability: 'medium' as const }] } };
  const item = { selectors: [{ strategy: 'css' as const, value: 'li', stability: 'medium' as const }] };
  const fields = [{ name: 'title', type: 'text' as const, selectors: [{ strategy: 'css' as const, value: 'h2', stability: 'medium' as const }] }];
  const recipeWith = (steps: unknown[], flows: unknown[] = [{ name: 'reach-report', steps: [step] }, { name: 'open-detail', steps: [step] }]) => {
    const { fields: _f, ...rest } = base();
    return { ...rest, tables: [{ name: 'summary', fields }, { name: 'results', item, fields }], flows, steps } as RecipeInput;
  };

  it('accepts the typical sequence', () => {
    const result = validateRecipe(
      recipeWith([
        { kind: 'call', flow: 'reach-report' },
        { kind: 'extract', table: 'summary' },
        { kind: 'call', flow: 'open-detail' },
        { kind: 'paginate', mode: 'next', target: step.target, driving: 'results', do: [{ kind: 'extract', table: 'results' }] },
      ]),
    );
    expect(result.ok).toBe(true);
  });

  it('rejects a reactive flow in a call step, saying it is reactive', () => {
    const flows = [{ name: 'login-wall', trigger: { appears: step.target }, steps: [step] }];
    const errors = errorsOf(recipeWith([{ kind: 'call', flow: 'login-wall' }, { kind: 'extract', table: 'summary' }, { kind: 'extract', table: 'results' }], flows));
    expect(errors.map((e) => e.path)).toEqual(['$.steps[0].flow']);
    expect(errors[0]!.message).toContain('"login-wall" is reactive');
  });

  it('rejects unknown flows and tables, and unused tables and flows', () => {
    expect(errorsOf(recipeWith([{ kind: 'call', flow: 'nope' }, { kind: 'call', flow: 'reach-report' }, { kind: 'call', flow: 'open-detail' }, { kind: 'extract', table: 'summary' }, { kind: 'extract', table: 'results' }]))[0]!.message).toContain('unknown flow "nope"');
    expect(errorsOf(recipeWith([{ kind: 'call', flow: 'reach-report' }, { kind: 'call', flow: 'open-detail' }, { kind: 'extract', table: 'summary' }, { kind: 'extract', table: 'results' }, { kind: 'extract', table: 'nope' }]))[0]!.message).toContain('unknown table "nope"');
    const unused = errorsOf(recipeWith([{ kind: 'call', flow: 'reach-report' }, { kind: 'extract', table: 'summary' }]));
    expect(unused.map((e) => e.message)).toEqual(['table "results" is never extracted; add an extract step for it', 'reusable flow "open-detail" is never used; add a call step for it or give it a trigger']);
  });

  it('lets a flow appear in more than one block', () => {
    expect(validateRecipe(recipeWith([{ kind: 'call', flow: 'reach-report' }, { kind: 'call', flow: 'open-detail' }, { kind: 'extract', table: 'summary' }, { kind: 'call', flow: 'reach-report' }, { kind: 'extract', table: 'results' }])).ok).toBe(true);
  });

  it('requires a non-empty steps list', () => {
    expect(errorsOf(base({ steps: [] })).map((e) => e.path)).toContain('$.steps');
  });
});

describe('fingerprints and round-trip', () => {
  it('preserves a fingerprint through load and save', () => {
    const fingerprint = {
      tag: 'h2',
      role: 'heading',
      name: 'Wireless Mouse',
      textSample: 'Wireless Mouse',
      attrs: { class: 'product-title', 'data-x': '1' },
      ancestors: ['article', 'li', 'ul', 'main', 'body', 'html'],
      bbox: { x: 1, y: 2.5, w: 300, h: 20 },
    };
    const input = base();
    input.fields![0]!.fingerprint = fingerprint;
    const saved = JSON.parse(saveRecipe(loadRecipe(input)));
    expect(saved.fields[0].fingerprint).toEqual(fingerprint);
  });

  it('rejects more than six ancestors', () => {
    const input = base();
    input.fields![0]!.fingerprint = {
      tag: 'h2',
      textSample: '',
      attrs: {},
      ancestors: ['a', 'b', 'c', 'd', 'e', 'f', 'g'],
      bbox: { x: 0, y: 0, w: 0, h: 0 },
    };
    expect(errorsOf(input)[0]!.path).toBe('$.fields[0].fingerprint.ancestors');
  });

  it('round-trips the reference recipe', () => {
    const text = readFileSync(referencePath, 'utf8');
    const once = saveRecipe(loadRecipe(text, referencePath));
    expect(JSON.parse(once)).toEqual(JSON.parse(text));
    expect(saveRecipe(loadRecipe(once))).toBe(once);
  });
});

describe('error collection', () => {
  it('reports an undeclared variable and an unknown field type together', () => {
    const input = base({ vars: [] });
    (input.fields![0] as { type: string }).type = 'money';
    const errors = errorsOf(input);
    expect(errors).toHaveLength(2);
    expect(new Set(errors.map((e) => e.path))).toEqual(new Set(['$.url', '$.fields[0].type']));
  });

  it('exposes every error on RecipeError', () => {
    const input = base({ vars: [] });
    (input.fields![0] as { type: string }).type = 'money';
    try {
      loadRecipe(input, 'x.json');
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(RecipeError);
      const recipeError = error as RecipeError;
      expect(recipeError.errors).toHaveLength(2);
      expect(recipeError.format()).toContain('$.fields[0].type');
    }
  });
});

describe('recipe browser block', () => {
  it('validates a proxy, timezone, and locale', () => {
    const browser = { proxy: { server: 'http://proxy-b:8080', bypass: ['localhost', '*.lan'] }, timezone: 'Europe/Madrid', locale: 'es-ES', humanize: true };
    const result = validateRecipe(base({ browser }));
    expect(result.ok).toBe(true);
    expect(result.ok && result.recipe.browser).toEqual(browser);
    expect(result.ok && result.recipe.schemaVersion).toBe(3);
  });

  it('accepts a valid profile pin and rejects a path, naming browser.profile', () => {
    const ok = validateRecipe(base({ browser: { profile: 'acme.main_2' } }));
    expect(ok.ok && ok.recipe.browser).toEqual({ profile: 'acme.main_2' });
    expect(errorsOf(base({ browser: { profile: '../other' } })).map((e) => e.path)).toEqual(['$.browser.profile']);
  });

  it('rejects a non-boolean humanize, naming the path', () => {
    const errors = errorsOf(base({ browser: { humanize: 'yes' as unknown as boolean } }));
    expect(errors.map((e) => e.path)).toEqual(['$.browser.humanize']);
  });

  it('accepts download and view for browser.pdf and rejects another value, listing both', () => {
    for (const pdf of ['download', 'view']) expect(validateRecipe(base({ browser: { pdf: pdf as 'view' } })).ok).toBe(true);
    const errors = errorsOf(base({ browser: { pdf: 'open' as unknown as 'view' } }));
    expect(errors.map((e) => e.path)).toEqual(['$.browser.pdf']);
    expect(errors[0]!.message).toMatch(/download.*view/);
  });

  it('rejects credentials in the proxy server, naming the path', () => {
    const errors = errorsOf(base({ browser: { proxy: { server: 'http://user:pass@proxy-b:8080' } } }));
    expect(errors).toHaveLength(1);
    expect(errors[0]!.path).toBe('$.browser.proxy.server');
    expect(errors[0]!.message).toContain('credentials are not allowed in recipes');
  });

  it('rejects an unknown scheme, timezone, and locale', () => {
    const errors = errorsOf(base({ browser: { proxy: { server: 'ftp://proxy:21' }, timezone: 'Mars/Base', locale: 'not a locale' } }));
    expect(errors.map((e) => e.path)).toEqual(['$.browser.proxy.server', '$.browser.timezone', '$.browser.locale']);
    expect(errors[1]!.message).toContain('Mars/Base');
  });

  it('accepts a recipe without the block', () => {
    const result = validateRecipe(base());
    expect(result.ok).toBe(true);
    expect(result.ok && result.recipe.browser).toBeUndefined();
  });

  it('keeps the block through a save', () => {
    const browser = { timezone: 'America/New_York', locale: 'en-US' };
    const saved = JSON.parse(saveRecipe(loadRecipe(JSON.stringify(base({ browser })), '/r/shop.json')));
    expect(saved.browser).toEqual(browser);
  });
});

describe('recipe browser block in the recorder', () => {
  it('survives an edit session', () => {
    const browser = { proxy: { server: 'socks5://127.0.0.1:1080' }, locale: 'en-US' };
    const recipe = loadRecipe(JSON.stringify(base({ browser })), '/r/shop.json');
    expect(draftToRecipe(draftFromRecipe(recipe, { category: 'books' })).browser).toEqual(browser);
  });
});

describe('descriptions', () => {
  const described = (): RecipeInput => {
    const { fields: _fields, ...rest } = base();
    return {
      ...rest,
      steps: [{ kind: 'extract', table: 'results' }],
      description: 'Bing web search results for a query',
      vars: [{ name: 'category', type: 'string', description: 'search terms' }],
      tables: [
        {
          name: 'results',
          description: 'table of search results\none row per organic result',
          fields: [{ name: 'title', type: 'text', selectors: [{ strategy: 'css', value: 'h1', stability: 'medium' }] }],
        },
      ],
    } as RecipeInput;
  };

  it('accepts recipe, table, and variable descriptions and keeps them through a save', () => {
    const result = validateRecipe(described());
    expect(result.ok).toBe(true);
    const saved = JSON.parse(saveRecipe(loadRecipe(JSON.stringify(described()), '/r/shop.json')));
    expect(saved.description).toBe('Bing web search results for a query');
    expect(saved.tables[0].description).toBe('table of search results\none row per organic result');
    expect(saved.vars[0].description).toBe('search terms');
  });

  it('rejects an empty table description, naming the table', () => {
    const input = described();
    input.tables![0]!.description = '';
    expect(errorsOf(input).map((e) => e.path)).toEqual(['$.tables[0].description']);
  });

  it('rejects a multiline variable description, naming the variable', () => {
    const input = described();
    input.vars![0]!.description = 'search\nterms';
    expect(errorsOf(input).map((e) => e.path)).toEqual(['$.vars[0].description']);
  });

  it('rejects a description over the limit', () => {
    expect(errorsOf({ ...described(), description: 'x'.repeat(2001) }).map((e) => e.path)).toEqual(['$.description']);
  });

  it('accepts a recipe without descriptions unchanged', () => {
    const result = validateRecipe(base());
    expect(result.ok).toBe(true);
    expect(result.ok && result.recipe.description).toBeUndefined();
  });
});

describe('recipe captures', () => {
  const capturesOnly = (captures: unknown[]) => ({ schemaVersion: 3, name: 'lesson-video', url: 'https://example.com/v/{id}', vars: [{ name: 'id', type: 'string' }], captures });

  it('loads a captures-only recipe with defaults filled in', () => {
    const result = validateRecipe(capturesOnly([{ name: 'videos', match: '/playlist\\.m3u8(\\?|$)' }]));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.recipe.captures).toEqual([{ name: 'videos', match: '/playlist\\.m3u8(\\?|$)', count: 1, optional: false }]);
    expect(result.recipe.steps).toEqual([]);
  });

  it('still needs steps without captures', () => {
    const errors = errorsOf({ ...base(), steps: undefined, fields: undefined });
    expect(errors.map((e) => e.message)).toContain('steps needs at least one step');
  });

  it('reports an invalid regex naming the capture, match, and the error', () => {
    const errors = errorsOf(capturesOnly([{ name: 'videos', match: '\\.m3u8(\\?|$' }]));
    expect(errors).toHaveLength(1);
    expect(errors[0]!.path).toBe('$.captures[0].match');
    expect(errors[0]!.message).toContain('videos');
    expect(errors[0]!.message).toMatch(/Invalid regular expression|Unterminated group/);
  });

  it('reports duplicate names, a table clash, and the reserved downloads name in one pass', () => {
    const errors = errorsOf({
      ...base(),
      fields: undefined,
      tables: [{ name: 'videos', fields: base().fields }],
      steps: [{ kind: 'extract', table: 'videos' }],
      captures: [
        { name: 'videos', match: 'a' },
        { name: 'downloads', match: 'b' },
        { name: 'subs', match: 'c' },
        { name: 'subs', match: 'd' },
      ],
    });
    const messages = errors.map((e) => e.message).join('\n');
    expect(messages).toContain('capture name "videos" clashes with a table');
    expect(messages).toContain('"downloads" is reserved');
    expect(messages).toContain('duplicate capture name "subs"');
  });

  it('accepts markdown field type and round-trips it on save', () => {
    const input = base({
      fields: [{ name: 'body', type: 'markdown', selectors: [{ strategy: 'css', value: '.body', stability: 'medium' }] }],
    });
    expect(validateRecipe(input).ok).toBe(true);
    const loaded = loadRecipe(input);
    expect(loaded.fields?.[0]?.type).toBe('markdown');
    const saved = JSON.parse(JSON.stringify(loaded));
    expect(loadRecipe(saved).fields?.[0]?.type).toBe('markdown');
  });
});

describe('cli fixtures', () => {
  const dir = fileURLToPath(new URL('../../cli/fixtures/', import.meta.url));
  const names = readdirSync(dir).filter((f) => f.endsWith('.json'));

  it.each(names)('%s validates', (name) => {
    const result = validateRecipe(JSON.parse(readFileSync(`${dir}${name}`, 'utf8')));
    expect(result.errors).toEqual([]);
  });

  it('has the video fixture with its capture', () => {
    const recipe = loadRecipe(readFileSync(`${dir}playground-video.json`, 'utf8'));
    expect(recipe.captures).toEqual([{ name: 'videos', match: '/playlist\\.m3u8(\\?|$)', count: 1, optional: false, description: 'HLS playlist URL' }]);
    expect(recipe.vars.map((v) => v.name)).toEqual(['id', 'port']);
  });
});

describe('tags', () => {
  it('accepts valid kebab-case tags and preserves them on save', () => {
    const recipe = loadRecipe(base({ tags: ['websearch', 'job-listing', 'v2'] }));
    expect(recipe.tags).toEqual(['websearch', 'job-listing', 'v2']);
    const saved = JSON.parse(saveRecipe(recipe));
    expect(saved.tags).toEqual(['websearch', 'job-listing', 'v2']);
    expect(loadRecipe(saved).tags).toEqual(['websearch', 'job-listing', 'v2']);
  });

  it('omits tags on save when absent or empty', () => {
    const withoutTags = JSON.parse(saveRecipe(loadRecipe(base())));
    expect(withoutTags).not.toHaveProperty('tags');

    const emptyTags = JSON.parse(saveRecipe(loadRecipe(base({ tags: [] }))));
    expect(emptyTags).not.toHaveProperty('tags');
  });

  it.each(['job listing', 'WebSearch', 'a_b', 'foo/bar', '-leading', 'trailing-', 'double--dash', ''])(
    'rejects invalid tag %j',
    (bad) => {
      const errors = errorsOf(base({ tags: [bad] }));
      expect(errors.length).toBeGreaterThan(0);
      expect(errors[0]!.path).toBe('$.tags[0]');
    },
  );

  it('rejects duplicate tags naming the tag and duplicate index', () => {
    const errors = errorsOf(base({ tags: ['websearch', 'job-listing', 'websearch'] }));
    expect(errors).toHaveLength(1);
    expect(errors[0]!.path).toBe('$.tags[2]');
    expect(errors[0]!.message).toContain('websearch');
    expect(errors[0]!.message).toContain('$.tags[0]');
  });
});

describe('recipeJsonSchema', () => {
  it('generates a JSON Schema describing schemaVersion 2 recipes and step provenance fields', () => {
    const schema = recipeJsonSchema() as {
      type?: string;
      properties?: Record<string, { type?: string; items?: { type?: string; pattern?: string } }>;
    };
    expect(schema.type).toBe('object');
    expect(schema.properties).toBeDefined();
    for (const key of ['schemaVersion', 'tags', 'lists', 'flows', 'steps', 'tables', 'captures']) {
      expect(schema.properties).toHaveProperty(key);
    }
    expect(schema.properties!.tags?.type).toBe('array');
    expect(schema.properties!.tags?.items?.pattern).toBeTruthy();
    const serialized = JSON.stringify(schema);
    expect(serialized).toContain('"disabled"');
    expect(serialized).toContain('"generatedBy"');
    expect(serialized).toContain('"pickOption"');
  });
});

describe('fill pickOption', () => {
  const target = { selectors: [{ strategy: 'css' as const, value: '#city', stability: 'stable' as const }] };
  const withFlow = (steps: unknown[]) =>
    ({
      ...base(),
      flows: [{ name: 'setup', steps }],
      steps: [{ kind: 'call', flow: 'setup' }, { kind: 'extract', table: 'items' }],
    }) as RecipeInput;

  it('accepts pickOption on fill steps and preserves true on save while omitting false', () => {
    const withTrue = loadRecipe(withFlow([{ kind: 'fill', target, value: 'Lima', pickOption: true }]));
    expect((withTrue.flows[0]!.steps[0] as { pickOption?: boolean }).pickOption).toBe(true);
    expect(JSON.parse(saveRecipe(withTrue)).flows[0].steps[0]).toHaveProperty('pickOption', true);

    const withFalse = loadRecipe(withFlow([{ kind: 'fill', target, value: 'Lima', pickOption: false }]));
    expect(JSON.parse(saveRecipe(withFalse)).flows[0].steps[0]).not.toHaveProperty('pickOption');
  });

  it('rejects pickOption on non-fill steps naming the step and pickOption', () => {
    const errors = errorsOf(withFlow([{ kind: 'click', target, pickOption: true }]));
    expect(errors).toHaveLength(1);
    expect(errors[0]!.path).toBe('$.flows[0].steps[0].pickOption');
    expect(errors[0]!.message).toContain('pickOption');
    expect(errors[0]!.message).toContain('setup');
  });
});
