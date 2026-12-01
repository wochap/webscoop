import { describe, expect, it } from 'vitest';
import type { SelectorCandidate, Session } from '../src';
import { FakeBrowser, h, iframe, type FakeSession } from '../src/testing';
import { catalog, cards, PAGE } from './helpers';

async function open(dom = catalog(cards(3))): Promise<Session> {
  const session = await new FakeBrowser({ [PAGE]: dom }).open('/profile');
  await session.goto(PAGE, { timeoutMs: 1000 });
  return session;
}

const c = (strategy: SelectorCandidate['strategy'], value: string): SelectorCandidate => ({
  strategy,
  value,
  stability: 'medium',
});

async function texts(session: Session, candidate: SelectorCandidate) {
  const refs = await session.resolve(candidate);
  return Promise.all(refs.map((r) => session.read(r, { mode: 'text' })));
}

describe('FakeBrowser strategies', () => {
  it('resolves role with and without a name', async () => {
    const session = await open();
    expect(await texts(session, c('role', 'heading|Product 2'))).toEqual(['Product 2']);
    expect(await texts(session, c('role', 'heading'))).toHaveLength(4);
    expect(await texts(session, c('role', 'link|View details'))).toHaveLength(3);
  });

  it('resolves testid, id, and exact text', async () => {
    const session = await open();
    expect(await session.resolve(c('testid', 'product-card'))).toHaveLength(3);
    expect(await texts(session, c('id', 'p1'))).toEqual(['Product 2$2.00View details']);
    expect(await texts(session, c('text', 'Product 3'))).toEqual(['Product 3']);
    expect(await session.resolve(c('text', 'Product'))).toHaveLength(0);
  });

  it('resolves css selectors', async () => {
    const session = await open();
    expect(await texts(session, c('css', 'li:first-child h2.product-title'))).toEqual(['Product 1']);
    expect(await texts(session, c('css', 'ul > li > article [data-testid="price"]'))).toEqual([
      '$1.00',
      '$2.00',
      '$3.00',
    ]);
    expect(await session.resolve(c('css', 'a[href^="/p/"], h1'))).toHaveLength(4);
    expect(await texts(session, c('css', 'li:nth-of-type(2) h2'))).toEqual(['Product 2']);
  });

  it('resolves xpath, absolute and scoped', async () => {
    const session = await open();
    expect(await texts(session, c('xpath', '//ul/li[2]//h2'))).toEqual(['Product 2']);
    expect(await texts(session, c('xpath', "//a[@class='product-link' and contains(@href, '/2')]"))).toEqual([
      'View details',
    ]);
    expect(await texts(session, c('xpath', "//h2[text()='Product 1']"))).toEqual(['Product 1']);
    const [second] = await session.resolve(c('testid', 'product-card'));
    const scoped = await session.resolve(c('xpath', '//h2'), second);
    expect(await session.read(scoped[0]!, { mode: 'text' })).toBe('Product 1');
    expect(scoped).toHaveLength(1);
  });

  it('scopes resolution inside a container and reads attributes and html', async () => {
    const session = await open();
    const containers = await session.resolve(c('testid', 'product-card'));
    const [link] = await session.resolve(c('css', 'a'), containers[2]);
    expect(await session.read(link!, { attr: 'href', mode: 'text' })).toBe('/p/2');
    expect(await session.read(link!, { attr: 'missing', mode: 'text' })).toBe('');
    const [title] = await session.resolve(c('css', 'h2'), containers[0]);
    expect(await session.read(title!, { mode: 'html' })).toBe('Product 1');
    expect(await session.read(title!, { mode: 'outer' })).toBe('<h2 class="product-title">Product 1</h2>');
    expect(await session.same(containers[0]!, containers[0]!)).toBe(true);
    expect(await session.same(containers[0]!, containers[1]!)).toBe(false);
  });

  it('times out navigation slower than the timeout', async () => {
    const browser = new FakeBrowser({ [PAGE]: { dom: h('html'), delayMs: 500 } });
    const session = await browser.open('/p');
    await expect(session.goto(PAGE, { timeoutMs: 100 })).rejects.toThrow(/timed out/);
  });
});

describe('FakeBrowser actions', () => {
  const pager = (n: number, next?: string) =>
    h('html', {}, h('body', {}, h('p', { class: 'page' }, `page ${n}`), next ? h('a', { class: 'next', href: next }, 'Next') : h('span', {}, 'end')));

  it('follows a link on click and loads the page on settle', async () => {
    const browser = new FakeBrowser({
      'https://shop.test/list?page=1': pager(1, '/list?page=2'),
      'https://shop.test/list?page=2': { dom: pager(2), title: 'Two' },
    });
    const session = await browser.open('/p');
    await session.goto('https://shop.test/list?page=1', { timeoutMs: 1000 });
    const [next] = await session.resolve(c('css', 'a.next'));
    const before = await session.url();
    await session.click(next!);
    const info = await session.settle({ timeoutMs: 1000, previousUrl: before });
    expect(info).toEqual({ url: 'https://shop.test/list?page=2', title: 'Two', status: 200 });
    expect(await session.url()).toBe('https://shop.test/list?page=2');
    expect(await texts(session, c('css', 'p.page'))).toEqual(['page 2']);
    expect(browser.visited).toEqual(['https://shop.test/list?page=1', 'https://shop.test/list?page=2']);
    expect(browser.clicks).toEqual(['css=a.next >> nth=0']);
  });

  it('times out settling on a slow page', async () => {
    const browser = new FakeBrowser({
      'https://shop.test/a': pager(1, '/b'),
      'https://shop.test/b': { dom: pager(2), delayMs: 5000 },
    });
    const session = await browser.open('/p');
    await session.goto('https://shop.test/a', { timeoutMs: 1000 });
    await session.click((await session.resolve(c('css', 'a.next')))[0]!);
    await expect(session.settle({ timeoutMs: 100 })).rejects.toThrow('timed out');
  });

  it('grows the item count on load-more clicks and scrolls, step by step', async () => {
    const render = (count: number) => catalog(cards(count));
    const browser = new FakeBrowser({ [PAGE]: { dom: render(8), render, more: [16, 24], scroll: [16] } });
    const session = await browser.open('/p');
    await session.goto(PAGE, { timeoutMs: 1000 });
    const count = async () => (await session.resolve(c('testid', 'product-card'))).length;
    expect(await count()).toBe(8);
    const button = (await session.resolve(c('css', 'h1')))[0]!;
    await session.click(button);
    expect(await count()).toBe(16);
    await session.click(button);
    expect(await count()).toBe(24);
    await session.click(button);
    expect(await count()).toBe(24);
    expect(await session.settle({ timeoutMs: 1000 })).toMatchObject({ url: PAGE });

    await session.goto(PAGE, { timeoutMs: 1000 });
    expect(await count()).toBe(8);
    await session.scrollToBottom();
    expect(await count()).toBe(16);
    await session.scrollToBottom();
    expect(await count()).toBe(16);
  });
});

describe('FakeBrowser page text and focus', () => {
  it('reads the body text without scripts and hidden elements, whitespace collapsed', async () => {
    const dom = h('html', {}, h('head', {}, h('title', {}, 'Ignored')), h('body', {}, h('h1', {}, 'Verify  you'), h('script', {}, 'var x = 1;'), h('p', { hidden: '' }, 'secret'), h('p', {}, 'are human')));
    const session = await open(dom);
    expect(await session.pageText()).toBe('Verify you are human');
  });

  it('caps the text and counts focus calls', async () => {
    const session = await open(h('html', {}, h('body', {}, 'x'.repeat(5000))));
    expect((await session.pageText()).length).toBe(4000);
    await session.focus();
    expect((session as unknown as { focused: number }).focused).toBe(1);
  });

  it('records titles set before the first navigation', async () => {
    const opened = (await new FakeBrowser({}).open('/p')) as FakeSession;
    await opened.setTitle('webscoop');
    expect(opened.titles).toEqual(['webscoop']);
    await opened.close();
    await expect(opened.setTitle('again')).rejects.toThrow('closed');
  });
});

describe('FakeBrowser page actions', () => {
  const modal = () =>
    h('html', {}, h('body', {}, h('div', { id: 'modal' }, h('button', { id: 'accept' }, 'Accept all')), h('ul', { id: 'list' })));
  const revealed = () => h('html', {}, h('body', {}, h('ul', { id: 'list' }, h('li', {}, 'Mouse'), h('li', {}, 'Keyboard'))));

  it('drops a modal when its button is clicked', async () => {
    const browser = new FakeBrowser({ [PAGE]: { dom: modal(), on: { click: (el) => (el?.attrs.id === 'accept' ? revealed() : undefined) } } });
    const session = await browser.open('/p');
    await session.goto(PAGE, { timeoutMs: 1000 });
    expect(await session.resolve(c('css', 'li'))).toHaveLength(0);
    await session.click((await session.resolve(c('id', 'accept')))[0]!);
    expect(await session.resolve(c('id', 'modal'))).toHaveLength(0);
    expect(await texts(session, c('css', 'li'))).toEqual(['Mouse', 'Keyboard']);
    expect(browser.clicks).toHaveLength(1);
  });

  it('fills, selects, and presses, navigating on a redirect', async () => {
    const form = h(
      'html',
      {},
      h('body', {}, h('input', { name: 'q' }), h('select', { id: 'sort' }, h('option', { value: 'a' }, 'Name'), h('option', { value: 'p' }, 'Price'))),
    );
    const browser = new FakeBrowser({
      [PAGE]: { dom: form, on: { press: (el, key) => (key === 'Enter' && el?.attrs.name === 'q' ? { redirect: `/search?q=${el.attrs.value}` } : undefined) } },
      'https://shop.test/search?q=mouse': revealed(),
    });
    const session = await browser.open('/p');
    await session.goto(PAGE, { timeoutMs: 1000 });
    const [input] = await session.resolve(c('css', 'input'));
    await session.fill(input!, 'mouse');
    expect(await session.read(input!, { attr: 'value', mode: 'text' })).toBe('mouse');
    const [select] = await session.resolve(c('id', 'sort'));
    await session.fill(select!, 'Price');
    await expect(session.fill(select!, 'Rating')).rejects.toThrow(/no option/);
    await session.press('Enter');
    const info = await session.settle({ timeoutMs: 1000, previousUrl: PAGE });
    expect(info.url).toBe('https://shop.test/search?q=mouse');
    expect(browser.actions.map((a) => `${a.kind}:${a.value}`)).toEqual(['fill:mouse', 'select:Price', 'press:Enter']);
  });

  it('swaps in a late DOM after its delay', async () => {
    const browser = new FakeBrowser({ [PAGE]: { dom: modal(), later: { afterMs: 30, dom: revealed() } } });
    const session = await browser.open('/p');
    await session.goto(PAGE, { timeoutMs: 1000 });
    expect(await session.resolve(c('css', 'li'))).toHaveLength(0);
    await new Promise((r) => setTimeout(r, 40));
    expect(await session.resolve(c('css', 'li'))).toHaveLength(2);
  });
});

describe('FakeBrowser iframes', () => {
  const page = () =>
    h('html', {}, h('body', {}, h('h1', { class: 'title' }, 'Top'), iframe({ id: 'app' }, h('html', {}, h('body', {}, h('h1', { class: 'title' }, 'Inner'), h('p', { class: 'note' }, 'Hello'))))));

  it('keeps unscoped lookups, the document xpath, snapshots, and page text out of the iframe', async () => {
    const session = await open(page());
    expect(await texts(session, c('css', '.title'))).toEqual(['Top']);
    expect(await session.resolve(c('xpath', '//p'))).toHaveLength(0);
    expect(JSON.stringify(await session.snapshot())).not.toContain('Inner');
    expect(await session.pageText()).not.toContain('Inner');
  });

  it('returns the iframe document root, and null for an element that is not an iframe', async () => {
    const session = await open(page());
    const [frame] = await session.resolve(c('id', 'app'));
    const root = (await session.frameRoot(frame!))!;
    expect(root).not.toBeNull();
    expect(await session.frameRoot((await session.resolve(c('css', 'h1')))[0]!)).toBeNull();
    const inner = await session.resolve(c('css', '.title'), root);
    expect(await session.read(inner[0]!, { mode: 'text' })).toBe('Inner');
    const [byPath] = await session.resolve(c('xpath', '/html[1]/body[1]/p[1]'), root);
    expect(await session.read(byPath!, { mode: 'text' })).toBe('Hello');
    expect((await session.snapshot(root)).type).toBe('element');
    expect(JSON.stringify(await session.snapshot(root))).toContain('Inner');
  });
});

describe('FakeBrowser popups', () => {
  const MAIN = 'https://shop.test/';
  const POPUP = 'https://shop.test/login';
  const OTHER = 'https://shop.test/other';

  it('opens a popup from a scripted click, reports it to the opener and its window listeners, and closes it from the page', async () => {
    const browser = new FakeBrowser({
      [MAIN]: { dom: h('html', {}, h('body', {}, h('button', { id: 'open' }, 'Log in'))), on: { click: () => ({ popup: '/login' }) } },
      [POPUP]: {
        dom: h('html', {}, h('body', {}, h('button', { id: 'again' }, 'Again'), h('button', { id: 'done' }, 'Done'))),
        on: { click: (el) => (el?.attrs.id === 'done' ? { close: true } : { popup: '/other' }) },
      },
      [OTHER]: { dom: h('html', {}, h('body', {}, h('p', {}, 'deep'))) },
    });
    const session = await browser.open('/p');
    await session.goto(MAIN, { timeoutMs: 1000 });
    const popups: string[] = [];
    const windows: string[] = [];
    session.onPopup(async (p) => popups.push(await p.url()));
    session.onWindow((w) => windows.push(`${w.id}<${w.opener}`));
    await session.click((await session.resolve({ strategy: 'id', value: 'open', stability: 'stable' }))[0]!);
    const popup = browser.popups[0]!;
    expect(popup.windowId).toBe('popup-1');
    await popup.click((await popup.resolve({ strategy: 'id', value: 'again', stability: 'stable' }))[0]!);
    await Promise.resolve();
    expect(popups).toEqual([POPUP, OTHER]);
    expect(windows).toEqual(['popup-1<main', 'popup-2<popup-1']);
    expect(browser.openSessions).toBe(3);
    await popup.click((await popup.resolve({ strategy: 'id', value: 'done', stability: 'stable' }))[0]!);
    await Promise.resolve();
    expect(popup.isClosed()).toBe(true);
    expect(session.isClosed()).toBe(false);
  });

  it('reports document title and handles evaluate', async () => {
    const browser = new FakeBrowser({
      [MAIN]: { dom: h('html', {}, h('head', {}, h('title', {}, 'Shop Title')), h('body', {}, 'Welcome')), title: 'Shop Title' },
    });
    const session = await browser.open('/p');
    await session.goto(MAIN, { timeoutMs: 1000 });
    expect(await session.title()).toBe('Shop Title');
    await session.setTitle('Updated Title');
    expect(await session.title()).toBe('Updated Title');

    session.nextEvaluateResult = { count: 42, label: 'test' };
    const res = await session.evaluate('return { count: 42, label: "test" }');
    expect(res).toEqual({ count: 42, label: 'test' });
  });
});
