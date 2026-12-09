import { h, iframe } from '../src/testing';
import type { PaginateStep, RecipeInput, SelectorCandidate, Step } from '../src';

export const PAGE = 'https://shop.test/c/electronics';

export interface CardSpec {
  title: string;
  price?: string;
  ad?: boolean;
  /** Leave out the product link. */
  noLink?: boolean;
}

export function card(spec: CardSpec, index: number) {
  return h(
    'article',
    { class: `product-card${spec.ad ? ' ad' : ''}`, 'data-testid': 'product-card', id: `p${index}` },
    h('h2', { class: 'product-title' }, spec.title),
    spec.price !== undefined && h('span', { class: 'product-price', 'data-testid': 'price' }, spec.price),
    !spec.noLink && h('a', { class: 'product-link', href: `/p/${index}` }, 'View details'),
  );
}

export function catalog(cards: CardSpec[], category = 'Electronics') {
  return h(
    'html',
    {},
    h('head', {}, h('title', {}, 'Catalog')),
    h(
      'body',
      {},
      h(
        'main',
        {},
        h('h1', { class: 'category-heading', 'data-testid': 'category' }, category),
        h('ul', {}, cards.map((c, i) => h('li', {}, card(c, i)))),
      ),
    ),
  );
}

export function cards(n: number, extra: (i: number) => Partial<CardSpec> = () => ({})): CardSpec[] {
  return Array.from({ length: n }, (_, i) => ({ title: `Product ${i + 1}`, price: `$${i + 1}.00`, ...extra(i) }));
}

export const css = (value: string): SelectorCandidate => ({ strategy: 'css', value, stability: 'medium' });
export const testid = (value: string): SelectorCandidate => ({ strategy: 'testid', value, stability: 'stable' });

/** The steps that extract every table once, in order. */
export function extractAll(input: Pick<RecipeInput, 'tables' | 'fields'>): Step[] {
  if (input.tables) return input.tables.map((t) => ({ kind: 'extract', table: t.name }));
  return input.fields ? [{ kind: 'extract', table: 'items' }] : [];
}

/** The input with steps extracting every table, unless it has steps. */
export function sequenced(input: Omit<RecipeInput, 'steps'> & { steps?: RecipeInput['steps'] }): RecipeInput {
  return { ...input, steps: input.steps ?? extractAll(input) } as RecipeInput;
}

type PaginateInput = Omit<Partial<PaginateStep>, 'kind' | 'mode' | 'do'> & {
  mode: PaginateStep['mode'];
  do?: Step[];
};

/** A step tree with one paginate step, extracting `items` (or the given steps) on every page. */
export function paged(settings: PaginateInput, before: Step[] = []): Step[] {
  return [
    ...before,
    {
      kind: 'paginate',
      limit: 1,
      stopRules: [],
      delayMs: 0,
      do: [{ kind: 'extract', table: 'items' }],
      ...settings,
    },
  ];
}

export function recipe(overrides: Partial<RecipeInput> = {}): RecipeInput {
  return sequenced({
    schemaVersion: 3,
    name: 'shop',
    url: 'https://shop.test/c/{category}',
    vars: [{ name: 'category', type: 'string', default: 'electronics' }],
    item: { selectors: [testid('product-card')] },
    fields: [
      { name: 'title', type: 'text', scope: 'item', selectors: [css('h2')] },
      { name: 'price', type: 'number', scope: 'item', selectors: [testid('price')] },
      { name: 'url', type: 'url', scope: 'item', selectors: [css('a.product-link')] },
      { name: 'category', type: 'text', scope: 'page', selectors: [testid('category')] },
    ],
    ...overrides,
  });
}

/** A category page with a heading, a product list, and a block of questions. */
export function mixedPage(products: CardSpec[], questions: string[], category = 'Electronics') {
  return h(
    'html',
    {},
    h('head', {}, h('title', {}, 'Catalog')),
    h(
      'body',
      {},
      h(
        'main',
        {},
        h('h1', { class: 'category-heading', 'data-testid': 'category' }, category),
        h('ul', {}, products.map((c, i) => h('li', {}, card(c, i)))),
        h(
          'section',
          { class: 'questions' },
          questions.map((q, i) => h('div', { class: 'question', 'data-testid': 'question', id: `q${i}` }, h('h3', {}, q))),
        ),
      ),
    ),
  );
}

/** Tables `page` (the heading), `products` (cards, keyed by url), and `questions`; scopes left to their defaults. */
export function tablesRecipe(overrides: Partial<RecipeInput> = {}): RecipeInput {
  const { item: _item, fields: _fields, steps: _steps, ...rest } = recipe();
  return sequenced({
    ...rest,
    tables: [
      { name: 'page', fields: [{ name: 'heading', type: 'text', selectors: [testid('category')] }] },
      {
        name: 'products',
        item: { selectors: [testid('product-card')] },
        fields: [
          { name: 'title', type: 'text', selectors: [css('h2')] },
          { name: 'url', type: 'url', selectors: [css('a.product-link')], key: true },
        ],
      },
      { name: 'questions', item: { selectors: [testid('question')] }, fields: [{ name: 'title', type: 'text', selectors: [css('h3')] }] },
    ],
    ...overrides,
  });
}

export const frameId = (value: string): SelectorCandidate => ({ strategy: 'id', value, stability: 'stable' });

/** A top page whose same-origin `iframe#<id>` holds the catalog; the top page has a heading of its own. */
export function framedCatalog(products: CardSpec[], id = 'app') {
  return h('html', {}, h('body', {}, h('h1', { 'data-testid': 'category' }, 'Top'), iframe({ id, src: '/inner' }, catalog(products))));
}
