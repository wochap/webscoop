import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { annotate, descendantsOf, loadRecipe, refForNode, runFlow, RunWindows, TimeoutError, xpathFor, type RequestEvent, type SelectorCandidate, type SerializedElement, type Session } from '@webscoop/core';
import { FakeBrowser } from '@webscoop/core/testing';
import { dataset, startPlayground, type Playground } from '@webscoop/playground';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PlaywrightBrowser, SharedBrowser } from '../src';
import { loadDriver, PlaywrightSession, type Driver } from '../src/playwright-browser';

const hasDisplay = Boolean(process.env.WAYLAND_DISPLAY || process.env.DISPLAY);
const hasPatchright = await loadDriver('patchright').then(
  () => true,
  () => false,
);
const drivers: Driver[] = hasPatchright ? ['playwright', 'patchright'] : ['playwright'];

const c = (strategy: SelectorCandidate['strategy'], value: string): SelectorCandidate => ({
  strategy,
  value,
  stability: 'medium',
});

describe('PlaywrightSession snapshot errors', () => {
  it('names the call when a host snapshot fails', async () => {
    const page = {
      on() {},
      evaluate: async () => {
        throw new Error('Execution context was destroyed');
      },
    };
    const session = new PlaywrightSession({} as never, page as never);
    const error = await session.snapshot().catch((e: unknown) => e as Error);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toMatch(/^snapshot: /);
    expect((error as Error).message).toContain('Execution context was destroyed');
  });
});

describe.skipIf(!hasDisplay)('PlaywrightBrowser title (integration)', () => {
  it('sets the document title before the first navigation', async () => {
    const profileDir = await mkdtemp(join(tmpdir(), 'webscoop-browser-'));
    const session = await new PlaywrightBrowser({ executablePath: process.env.WEBSCOOP_CHROMIUM || undefined }).open(profileDir);
    try {
      await session.setTitle('webscoop');
      const page = (session as unknown as { page: import('playwright').Page }).page;
      expect(page.url()).toBe('about:blank');
      expect(await page.evaluate(() => document.title)).toBe('webscoop');
    } finally {
      await session.close();
      await rm(profileDir, { recursive: true, force: true });
    }
  });
});

describe.skipIf(!hasDisplay).each(drivers)('PlaywrightBrowser (integration, %s)', (driver) => {
  let playground: Playground;
  let profileDir: string;
  let session: Session;

  beforeAll(async () => {
    playground = await startPlayground({ port: 0 });
    profileDir = await mkdtemp(join(tmpdir(), 'webscoop-browser-'));
    const browser = new PlaywrightBrowser({ driver, executablePath: process.env.WEBSCOOP_CHROMIUM || undefined });
    session = await browser.open(profileDir);
  });

  afterAll(async () => {
    await session?.close();
    await playground?.stop();
    if (profileDir) await rm(profileDir, { recursive: true, force: true });
  });

  const catalog = () => `${playground.url}/catalog?tier=0`;

  async function texts(candidate: SelectorCandidate, within?: Parameters<Session['resolve']>[1]) {
    const refs = await session.resolve(candidate, within);
    return Promise.all(refs.map(async (r) => (await session.read(r, { mode: 'text' })).trim()));
  }

  it('opens the playground without advertising automation', async () => {
    const info = await session.goto(catalog(), { timeoutMs: 10_000 });
    expect(info.status).toBe(200);
    expect(info.url).toBe(catalog());
    const page = (session as unknown as { page: import('playwright').Page }).page;
    expect(await page.evaluate(() => navigator.webdriver)).toBe(false);
  });

  it('reads the visible page text and brings the window to the front', async () => {
    await session.goto(catalog(), { timeoutMs: 10_000 });
    const text = await session.pageText();
    expect(text).toContain(dataset[0]!.title);
    expect(text).not.toMatch(/\s{2}/);
    expect(text.length).toBeLessThanOrEqual(4000);
    await session.focus();
  });

  it('waits for a slow page within the timeout', async () => {
    const info = await session.goto(`${playground.url}/catalog?tier=0&delayMs=1500`, { timeoutMs: 10_000 });
    expect(info.status).toBe(200);
  });

  it('treats load as ready on a page that never goes network idle', async () => {
    const server: Server = createServer((req, res) => {
      if (req.url === '/hang') return; // never answers
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end('<!doctype html><title>busy</title><p id="ready">ready</p><script>fetch("/hang")</script>');
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    try {
      const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
      const started = Date.now();
      const info = await session.goto(url, { timeoutMs: 30_000 });
      expect(Date.now() - started).toBeLessThan(5000);
      expect(info.status).toBe(200);
      expect(await texts(c('id', 'ready'))).toEqual(['ready']);
    } finally {
      server.closeAllConnections();
      await new Promise((done) => server.close(done));
    }
  });

  it('snapshots a document nested 300 elements deep', async () => {
    const depth = 300;
    const html = `${'<div>'.repeat(depth - 1)}<div id="innermost">deep</div>${'</div>'.repeat(depth - 1)}`;
    await session.goto(`data:text/html,${encodeURIComponent(html)}`, { timeoutMs: 10_000 });
    const doc = (await session.snapshot()) as SerializedElement;
    let node = doc.children.find((child): child is SerializedElement => child.type === 'element' && child.tag === 'body')!;
    let divs = 0;
    for (;;) {
      const next = node.children.find((child): child is SerializedElement => child.type === 'element');
      if (!next) break;
      node = next;
      if (node.tag === 'div') divs++;
    }
    expect(divs).toBe(depth);
    expect(node.attrs.id).toBe('innermost');
    expect(node.children).toEqual([{ type: 'text', text: 'deep' }]);
    const [outer] = await session.resolve(c('xpath', '/html/body/div'));
    const sub = (await session.snapshot(outer)) as SerializedElement;
    expect(sub.tag).toBe('div');
  });

  it('fails with a TimeoutError when the page is slower than the timeout', async () => {
    await expect(
      session.goto(`${playground.url}/catalog?tier=0&delayMs=1500`, { timeoutMs: 100 }),
    ).rejects.toBeInstanceOf(TimeoutError);
  });

  it('resolves the tier 0 title by role, testid, css, and xpath', async () => {
    await session.goto(catalog(), { timeoutMs: 10_000 });
    const first = dataset[0]!.title;
    expect(await texts(c('role', `heading|${first}`))).toEqual([first]);
    expect(await session.resolve(c('testid', 'product-card'))).toHaveLength(24);
    expect(await texts(c('css', 'article.product-card h2.product-title'))).toHaveLength(24);
    expect(await texts(c('xpath', `//h2[text()='${first}']`))).toEqual([first]);
    expect(await texts(c('id', 'product-p02'))).toHaveLength(1);
    expect(await texts(c('text', dataset[2]!.title))).toEqual([dataset[2]!.title]);
  });

  it('resolves a bare role and a class candidate, inside a list parent too', async () => {
    await session.goto(catalog(), { timeoutMs: 10_000 });
    const [list] = await session.resolve(c('role', 'list'));
    expect(list).toBeDefined();
    expect(await session.resolve(c('role', 'listitem'))).toHaveLength(24);
    expect(await session.resolve(c('role', 'listitem'), list)).toHaveLength(24);
    expect(await texts(c('class', 'ul.product-list h2.product-title'))).toHaveLength(24);
    expect(await texts(c('class', 'h2.product-title'), (await session.resolve(c('role', 'listitem')))[1])).toEqual([dataset[1]!.title]);
  });

  it('scopes a field inside one container and reads attributes and html', async () => {
    await session.goto(catalog(), { timeoutMs: 10_000 });
    const cards = await session.resolve(c('testid', 'product-card'));
    const third = cards[2]!;
    expect(await texts(c('role', 'heading'), third)).toEqual([dataset[2]!.title]);
    expect(await texts(c('xpath', '//h2'), third)).toEqual([dataset[2]!.title]);
    const [link] = await session.resolve(c('css', 'a'), third);
    expect(await session.read(link!, { attr: 'href', mode: 'text' })).toBe(dataset[2]!.url);
    const [price] = await session.resolve(c('testid', 'price'), third);
    expect(await session.read(price!, { mode: 'html' })).toBe('$34.50');
    expect(await session.read(price!, { mode: 'outer' })).toBe('<p class="product-price" data-testid="price">$34.50</p>');
    expect(await session.same(cards[0]!, cards[0]!)).toBe(true);
    expect(await session.same(cards[0]!, cards[1]!)).toBe(false);
  });

  it('produces a snapshot the FakeBrowser resolves the same way', async () => {
    await session.goto(catalog(), { timeoutMs: 10_000 });
    const snapshot = (await session.snapshot()) as SerializedElement;
    expect(snapshot.tag).toBe('html');
    const fake = await new FakeBrowser({ [catalog()]: snapshot }).open('/fake');
    await fake.goto(catalog(), { timeoutMs: 1000 });
    const candidates = [
      c('role', `heading|${dataset[0]!.title}`),
      c('testid', 'price'),
      c('css', 'a.product-link'),
      c('xpath', '//ul/li[5]//h2'),
      c('text', dataset[7]!.title),
      c('role', 'listitem'),
      c('class', 'article.product-card h2.product-title'),
    ];
    for (const candidate of candidates) {
      const live = await texts(candidate);
      const fakeRefs = await fake.resolve(candidate);
      const offline = await Promise.all(fakeRefs.map(async (r) => (await fake.read(r, { mode: 'text' })).trim()));
      expect(offline, `${candidate.strategy}=${candidate.value}`).toEqual(live);
    }
    const [card] = await session.resolve(c('testid', 'product-card'));
    const sub = (await session.snapshot(card)) as SerializedElement;
    expect(sub.attrs['data-testid']).toBe('product-card');
  });

  it('scopes css combinators strictly inside the scope element, and a leading // xpath below it, like the FakeBrowser', async () => {
    const results = `${playground.url}/results`;
    await session.goto(results, { timeoutMs: 10_000 });
    const fake = await new FakeBrowser({ [results]: (await session.snapshot()) as SerializedElement }).open('/fake');
    await fake.goto(results, { timeoutMs: 1000 });
    const cases: [SelectorCandidate, number][] = [
      // A combinator never reaches the scope element or its ancestors.
      [c('css', 'div.main div.Mjj4Yd'), 0],
      [c('css', 'div#rso > div'), 0],
      [c('css', 'div > div.Mjj4Yd'), 8],
      [c('class', 'div.Mjj4Yd'), 8],
      // `:scope` anchors a combinator at the scope element itself.
      [c('css', ':scope > div > div'), 9],
      [c('css', 'div > div'), 69],
      [c('css', ':scope > div'), 3],
      // A leading `//` becomes `.//`: it searches below the scope, never from the document root.
      [c('xpath', "//div[@id='rso']/div[1]/div[1]"), 0],
      [c('xpath', "//div[@class='Mjj4Yd']"), 8],
      [c('xpath', './div[1]/div[1]'), 1],
    ];
    const [rso] = await session.resolve(c('id', 'rso'));
    const [fakeRso] = await fake.resolve(c('id', 'rso'));
    for (const [candidate, expected] of cases) {
      const label = `${candidate.strategy}=${candidate.value}`;
      expect((await session.resolve(candidate, rso)).length, label).toBe(expected);
      expect((await fake.resolve(candidate, fakeRso)).length, `fake ${label}`).toBe(expected);
    }
  });

  it('matches a result link by role and its long name regardless of whitespace', async () => {
    await session.goto(`${playground.url}/results`, { timeoutMs: 10_000 });
    const p = dataset[0]!;
    const crumbs = `› catalog › ${p.category.toLowerCase()} › ${p.url.split('/').pop()}`;
    // The page inspector's name drops the space before the breadcrumb; Playwright's keeps it.
    const inspected = `${p.title} Playground Shop https://shop.playground.example${crumbs}`;
    expect(inspected.length).toBeGreaterThan(80);
    expect(await session.resolve(c('role', `link|${inspected}`))).toHaveLength(1);
    expect(await session.resolve(c('role', `link|${p.title} Playground Shop https://shop.playground.example ${crumbs}`))).toHaveLength(1);
    expect(await session.resolve(c('role', `link|${p.title}`))).toHaveLength(0);
  });

  it('measures every element in snapshots, and positional xpaths address the same element', async () => {
    await session.goto(catalog(), { timeoutMs: 10_000 });
    const root = annotate((await session.snapshot()) as SerializedElement);
    const cards = descendantsOf(root).filter((n) => n.attrs['data-testid'] === 'product-card');
    expect(cards).toHaveLength(24);
    for (const card of cards) {
      expect(card.bbox!.w).toBeGreaterThan(0);
      expect(card.bbox!.h).toBeGreaterThan(0);
    }
    const prices = descendantsOf(root).filter((n) => n.attrs['data-testid'] === 'price');
    const byXpath = await refForNode(session, prices[6]!);
    const byTestid = (await session.resolve(c('testid', 'price')))[6]!;
    expect(xpathFor(prices[6]!)).toBe('/html[1]/body[1]/main[1]/ul[1]/li[7]/article[1]/p[1]');
    expect(await session.same(byXpath!, byTestid)).toBe(true);

    const fake = await new FakeBrowser({ [catalog()]: (await session.snapshot()) as SerializedElement }).open('/fake');
    await fake.goto(catalog(), { timeoutMs: 1000 });
    const fakeRef = await refForNode(fake, prices[6]!);
    expect(await fake.read(fakeRef!, { mode: 'text' })).toBe(await session.read(byXpath!, { mode: 'text' }));

    const [card] = await session.resolve(c('testid', 'product-card'));
    const sub = annotate((await session.snapshot(card)) as SerializedElement);
    const title = descendantsOf(sub).find((n) => n.tag === 'h2')!;
    expect(xpathFor(title)).toBe('./h2[1]');
    expect((await session.read((await refForNode(session, title, card))!, { mode: 'text' })).trim()).toBe(dataset[0]!.title);
  });

  it('clicks the playground Next link and settles on page 2', async () => {
    const first = `${playground.url}/catalog?paginate=url&tier=0`;
    await session.goto(first, { timeoutMs: 10_000 });
    const [next] = await session.resolve(c('role', 'link|Next'));
    await session.click(next!);
    const info = await session.settle({ timeoutMs: 10_000, previousUrl: first });
    expect(info.url).toBe(`${playground.url}/catalog?paginate=url&tier=0&page=2`);
    expect(info.status).toBe(200);
    expect(await session.url()).toBe(info.url);
    expect(await texts(c('testid', 'product-card'))).toHaveLength(8);
    expect((await texts(c('role', 'heading')))[1]).toBe(dataset[8]!.title);
  });

  it('settles after a click that redirects back to the same URL', async () => {
    const url = `${playground.url}/catalog?paginate=next&tier=0`;
    await session.goto(url, { timeoutMs: 10_000 });
    await session.click((await session.resolve(c('role', 'link|Next')))[0]!);
    const info = await session.settle({ timeoutMs: 10_000, previousUrl: url });
    expect(info.url).toBe(url);
    expect((await texts(c('role', 'heading')))[1]).toBe(dataset[8]!.title);
  });

  it('settles after an in-page hash link click even when background requests never go idle', async () => {
    const server: Server = createServer((req, res) => {
      if (req.url === '/hang') return; // never answers
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(
        '<!doctype html><title>busy</title><a href="#nav-specification">Specifications</a><section id="nav-specification">Specs</section><script>fetch("/hang")</script>',
      );
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    try {
      const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
      await session.goto(url, { timeoutMs: 10_000 });
      const [link] = await session.resolve(c('role', 'link|Specifications'));
      await session.click(link!);
      const started = Date.now();
      const info = await session.settle({ timeoutMs: 5_000, previousUrl: url });
      expect(Date.now() - started).toBeLessThan(4_000);
      expect(info.url).toBe(`${url}#nav-specification`);
    } finally {
      server.closeAllConnections();
      await new Promise((done) => server.close(done));
    }
  });

  it('grows the list on a load-more click and on scrolling to the bottom', async () => {
    await session.goto(`${playground.url}/catalog?paginate=more&tier=1`, { timeoutMs: 10_000 });
    const cards = () => session.resolve(c('role', 'article'));
    expect(await cards()).toHaveLength(8);
    await session.click((await session.resolve(c('role', 'button|Load more')))[0]!);
    await expect.poll(async () => (await cards()).length).toBe(16);

    await session.goto(`${playground.url}/catalog?paginate=scroll&tier=0`, { timeoutMs: 10_000 });
    expect(await cards()).toHaveLength(8);
    await session.scrollToBottom();
    await expect.poll(async () => (await cards()).length).toBe(16);
    const settled = await session.settle({ timeoutMs: 10_000 });
    expect(settled.url).toBe(`${playground.url}/catalog?paginate=scroll&tier=0`);
  });

  it('scrolls a specific overflow container element to the bottom and triggers its scroll listener', async () => {
    const page = (session as unknown as { page: import('playwright').Page }).page;
    await page.setContent(`<!doctype html>
      <html>
        <body style="margin:0;height:400px;">
          <div id="feed" style="height:120px;overflow-y:auto;">
            <div class="row" style="height:80px;">Row 1</div>
            <div class="row" style="height:80px;">Row 2</div>
            <div class="row" style="height:80px;">Row 3</div>
          </div>
          <script>
            const feed = document.getElementById('feed');
            let loaded = false;
            feed.addEventListener('scroll', () => {
              if (!loaded && feed.scrollTop + feed.clientHeight >= feed.scrollHeight - 2) {
                loaded = true;
                for (let i = 4; i <= 6; i++) {
                  const d = document.createElement('div');
                  d.className = 'row';
                  d.style.height = '80px';
                  d.textContent = 'Row ' + i;
                  feed.appendChild(d);
                }
              }
            });
          </script>
        </body>
      </html>`);
    const rows = () => session.resolve(c('css', '.row'));
    expect(await rows()).toHaveLength(3);
    const [feed] = await session.resolve(c('css', '#feed'));
    await session.scrollToBottom(feed!);
    await expect.poll(async () => (await rows()).length).toBe(6);
    expect(await page.evaluate(() => document.getElementById('feed')!.scrollTop)).toBeGreaterThan(0);
  });

  it('fills the playground search form and submits it with Enter', async () => {
    const url = `${playground.url}/catalog?gate=search&tier=0`;
    await session.goto(url, { timeoutMs: 10_000 });
    expect(await session.resolve(c('testid', 'product-card'))).toHaveLength(0);
    const [input] = await session.resolve(c('css', 'input[name="q"]'));
    await session.fill(input!, 'mouse');
    await session.press('Enter', input);
    const info = await session.settle({ timeoutMs: 10_000, previousUrl: url });
    expect(new URL(info.url).searchParams.get('q')).toBe('mouse');
    const titles = await texts(c('css', '.product-title'));
    expect(titles.length).toBeGreaterThan(0);
    for (const title of titles) expect(title.toLowerCase()).toContain('mouse');
    const [kept] = await session.resolve(c('css', 'input[name="q"]'));
    const page = (session as unknown as { page: import('playwright').Page }).page;
    expect(await page.locator('input[name="q"]').inputValue()).toBe('mouse');
    expect(kept).toBeDefined();
  });

  it('selects an option by value or label and fails fast on a missing one', async () => {
    await session.goto(catalog(), { timeoutMs: 10_000 });
    const page = (session as unknown as { page: import('playwright').Page }).page;
    await page.evaluate(() => {
      document.body.insertAdjacentHTML('beforeend', '<select id="sort"><option value="a">Name</option><option value="p">Price</option></select>');
    });
    const [select] = await session.resolve(c('id', 'sort'));
    await session.fill(select!, 'Price');
    expect(await page.locator('#sort').inputValue()).toBe('p');
    await session.fill(select!, 'a');
    expect(await page.locator('#sort').inputValue()).toBe('a');
    await expect(session.fill(select!, 'Rating')).rejects.toThrow(/no option/);
  });

  const html = (body: string) => `data:text/html,${encodeURIComponent(`<!doctype html><body>${body}</body>`)}`;

  it('fails a stale read at once, naming the element', async () => {
    await session.goto(html('<p id="gone">bye</p><p id="stays">hi</p>'), { timeoutMs: 10_000 });
    const [ref] = await session.resolve(c('id', 'gone'));
    const page = (session as unknown as { page: import('playwright').Page }).page;
    await page.evaluate(() => document.getElementById('gone')!.remove());
    const started = Date.now();
    await expect(session.read(ref!, { mode: 'text' })).rejects.toThrow(`element gone: ${ref!.description}`);
    expect(Date.now() - started).toBeLessThan(1000);
    expect(await session.read(ref!, { attr: 'id', mode: 'text' }).catch(() => 'missed')).toBe('missed');
  });

  it('compares the same element, different elements, and a missing element', async () => {
    await session.goto(catalog(), { timeoutMs: 10_000 });
    const cards = await session.resolve(c('testid', 'product-card'));
    const [byId] = await session.resolve(c('id', 'product-p02'));
    expect(await session.same(cards[1]!, cards[1]!)).toBe(true);
    expect(await session.same(cards[0]!, cards[1]!)).toBe(false);
    const page = (session as unknown as { page: import('playwright').Page }).page;
    await page.evaluate(() => document.getElementById('product-p02')!.remove());
    expect(await session.same(byId!, cards[0]!)).toBe(false);
    expect(await session.same(cards[0]!, byId!)).toBe(false);
  });

  it('measures an element the same as boundingBox', async () => {
    await session.goto(catalog(), { timeoutMs: 10_000 });
    const [card] = await session.resolve(c('testid', 'product-card'));
    const page = (session as unknown as { page: import('playwright').Page }).page;
    const box = (await page.locator('[data-testid="product-card"]').first().boundingBox())!;
    expect(await (session as PlaywrightSession).geometry(card!)).toEqual({ x: box.x, y: box.y, w: box.width, h: box.height });
  });

  const bigList = (extra = '') =>
    html(`<ul>${Array.from({ length: 200 }, (_, i) => `<li class="item"><span class="name">Item ${i}</span> <span class="price">$${i}</span></li>`).join('')}</ul>${extra}`);

  it('ignores matches inside a closed shadow root', async () => {
    await session.goto(bigList('<div id="host"></div><script>document.getElementById("host").attachShadow({ mode: "closed" }).innerHTML = \'<span class="price">$999</span>\';</script>'), {
      timeoutMs: 10_000,
    });
    expect(await session.resolve(c('css', '.price'))).toHaveLength(200);
  });

  it('resolves a 200-item list and reads two fields in 10 items quickly', async () => {
    await session.goto(bigList(), { timeoutMs: 10_000 });
    const started = Date.now();
    const items = await session.resolve(c('css', 'li.item'));
    expect(items).toHaveLength(200);
    for (const item of items.slice(0, 10)) {
      for (const field of ['.name', '.price']) {
        const [ref] = await session.resolve(c('css', field), item);
        await session.read(ref!, { mode: 'text' });
      }
    }
    expect(Date.now() - started).toBeLessThan(500);
  });

  it('resolves role, text, and css candidates inside the fifth container', async () => {
    await session.goto(catalog(), { timeoutMs: 10_000 });
    const fifth = (await session.resolve(c('role', 'listitem')))[4]!;
    expect(await texts(c('role', 'heading'), fifth)).toEqual([dataset[4]!.title]);
    expect(await texts(c('text', dataset[4]!.title), fifth)).toEqual([dataset[4]!.title]);
    expect(await texts(c('css', 'h2.product-title'), fifth)).toEqual([dataset[4]!.title]);
  });
});

/** A page whose same-origin iframe sits 300 px from the left edge, with a button that marks a click. */
async function framedServer(): Promise<{ url: string; close(): Promise<void> }> {
  const server: Server = createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html' });
    if (req.url === '/inner') {
      res.end('<!doctype html><body style="margin:0"><h1 class="title">Inner</h1><p class="note">Hello</p><input id="q"><button id="go" style="margin:200px 0 0 40px" onclick="document.body.dataset.clicked=\'yes\'">Go</button></body>');
      return;
    }
    res.end('<!doctype html><body style="margin:0"><h1 class="title">Top</h1><div style="margin-left:300px"><iframe id="app" src="/inner" style="width:600px;height:500px;border:0"></iframe></div><div id="plain"></div></body>');
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`,
    close: async () => {
      server.closeAllConnections();
      await new Promise((done) => server.close(done));
    },
  };
}

describe.skipIf(!hasDisplay).each([false, true])('PlaywrightSession iframes (integration, humanize %s)', (humanize) => {
  let profileDir: string;
  let session: PlaywrightSession;
  let site: Awaited<ReturnType<typeof framedServer>>;

  beforeAll(async () => {
    process.env.WEBSCOOP_HUMANIZE_SPEED = '20';
    site = await framedServer();
    profileDir = await mkdtemp(join(tmpdir(), 'webscoop-browser-'));
    session = (await new PlaywrightBrowser({ executablePath: process.env.WEBSCOOP_CHROMIUM || undefined }).open(profileDir, { humanize })) as PlaywrightSession;
  });

  afterAll(async () => {
    await session?.close();
    await site?.close();
    if (profileDir) await rm(profileDir, { recursive: true, force: true });
  });

  it('returns the frame root of a same-origin iframe, and null for an element that is not one', async () => {
    await session.goto(site.url, { timeoutMs: 10_000 });
    const [frame] = await session.resolve(c('id', 'app'));
    expect(await session.frameRoot(frame!)).not.toBeNull();
    const [plain] = await session.resolve(c('id', 'plain'));
    expect(await session.frameRoot(plain!)).toBeNull();
  });

  it('resolves every strategy, reads, compares, snapshots, and types inside the iframe', async () => {
    await session.goto(site.url, { timeoutMs: 10_000 });
    const root = (await session.frameRoot((await session.resolve(c('id', 'app')))[0]!))!;
    const read = async (candidate: SelectorCandidate) => {
      const refs = await session.resolve(candidate, root);
      return Promise.all(refs.map(async (r) => (await session.read(r, { mode: 'text' })).trim()));
    };
    expect(await read(c('css', '.title'))).toEqual(['Inner']);
    expect(await read(c('class', '.note'))).toEqual(['Hello']);
    expect(await read(c('role', 'heading|Inner'))).toEqual(['Inner']);
    expect(await read(c('text', 'Hello'))).toEqual(['Hello']);
    expect(await read(c('id', 'go'))).toEqual(['Go']);
    expect(await read(c('xpath', '/html[1]/body[1]/p[1]'))).toEqual(['Hello']);
    expect(await read(c('xpath', '//h1'))).toEqual(['Inner']);
    const [a] = await session.resolve(c('css', '.note'), root);
    const [b] = await session.resolve(c('text', 'Hello'), root);
    expect(await session.same(a!, b!)).toBe(true);
    const snapshot = await session.snapshot(root);
    const node = descendantsOf(annotate(snapshot as SerializedElement)).find((n) => n.tag === 'p')!;
    expect(await session.read((await refForNode(session, node, root))!, { mode: 'text' })).toBe('Hello');
    const [input] = await session.resolve(c('id', 'q'), root);
    await session.fill(input!, 'abc');
    await session.press('Enter', input!);
    await session.hover(a!);
    expect(await session.read(input!, { attr: 'id', mode: 'text' })).toBe('q');
  });

  it('clicks a button inside an iframe offset 300 pixels, and measures it in page coordinates', async () => {
    await session.goto(site.url, { timeoutMs: 10_000 });
    const root = (await session.frameRoot((await session.resolve(c('id', 'app')))[0]!))!;
    const [button] = await session.resolve(c('id', 'go'), root);
    expect((await session.geometry(button!)).x).toBeGreaterThanOrEqual(340);
    await session.click(button!);
    const [body] = await session.resolve(c('css', 'body'), root);
    expect(await session.read(body!, { attr: 'data-clicked', mode: 'text' })).toBe('yes');
  });
});

describe.skipIf(!hasDisplay)('PlaywrightSession popups (integration)', () => {
  let server: Server;
  let base: string;
  beforeAll(async () => {
    server = createServer((req, res) => {
      res.setHeader('content-type', 'text/html');
      if (req.url === '/popup') res.end('<title>popup</title><input id="user"><button id="again" onclick="window.open(\'/inner\', \'inner\', \'width=400,height=400\')">again</button>');
      else if (req.url === '/inner') res.end('<title>inner</title><p id="deep">deep</p>');
      else res.end('<title>main</title><button id="open" onclick="window.open(\'/popup\', \'login\', \'width=500,height=600\')">open</button>');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

  const openPopups = async (session: Session) => {
    const popups: Session[] = [];
    session.onPopup((popup) => popups.push(popup));
    await session.goto(`${base}/`, { timeoutMs: 10_000 });
    await session.click((await session.resolve(c('id', 'open')))[0]!);
    await expect.poll(() => popups.length).toBe(1);
    const popup = popups[0]!;
    await popup.settle({ timeoutMs: 10_000 });
    expect(await popup.url()).toBe(`${base}/popup`);
    await popup.fill((await popup.resolve(c('id', 'user')))[0]!, 'u');
    await popup.click((await popup.resolve(c('id', 'again')))[0]!);
    await expect.poll(() => popups.length).toBe(2);
    await popups[1]!.settle({ timeoutMs: 10_000 });
    expect(await popups[1]!.resolve(c('id', 'deep'))).toHaveLength(1);
    await popup.close();
    expect(popup.isClosed()).toBe(true);
    expect(session.isClosed()).toBe(false);
  };

  it('reports popups and popups of popups of a standalone session', async () => {
    const profileDir = await mkdtemp(join(tmpdir(), 'webscoop-browser-'));
    const session = await new PlaywrightBrowser({ executablePath: process.env.WEBSCOOP_CHROMIUM || undefined }).open(profileDir);
    try {
      await openPopups(session);
    } finally {
      await session.close();
      await rm(profileDir, { recursive: true, force: true });
    }
  });

  it('reports popups of a shared browser tab', async () => {
    const profileDir = await mkdtemp(join(tmpdir(), 'webscoop-browser-'));
    const shared = await SharedBrowser.launch({ executablePath: process.env.WEBSCOOP_CHROMIUM || undefined }, profileDir);
    try {
      const session = await shared.newSession();
      await openPopups(session);
      await session.close();
    } finally {
      await shared.close();
      await rm(profileDir, { recursive: true, force: true });
    }
  });
});

describe.skipIf(!hasDisplay)('PlaywrightSession downloads (integration)', () => {
  let server: Server;
  let base: string;
  const body = 'a,b\n1,2\n';
  beforeAll(async () => {
    server = createServer((req, res) => {
      if (req.url === '/file.csv') {
        res.setHeader('content-type', 'text/csv');
        res.setHeader('content-disposition', 'attachment; filename="report.csv"');
        res.end(body);
        return;
      }
      res.setHeader('content-type', 'text/html');
      res.end('<title>main</title><a id="get" href="/file.csv">get</a>');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

  it('saves clicked downloads with the collision rule, and treats a downloading goto as a download', async () => {
    const profileDir = await mkdtemp(join(tmpdir(), 'webscoop-browser-'));
    const downloadDir = await mkdtemp(join(tmpdir(), 'webscoop-downloads-'));
    const session = await new PlaywrightBrowser({ executablePath: process.env.WEBSCOOP_CHROMIUM || undefined }).open(profileDir, { downloadDir });
    try {
      await session.goto(`${base}/`, { timeoutMs: 10_000 });
      const saved: string[] = [];
      session.onDownload((d) => saved.push(d.name));
      let mark = session.downloadMark();
      await session.click((await session.resolve(c('id', 'get')))[0]!);
      const settled = await session.settle({ timeoutMs: 10_000 });
      expect(settled.download).toBe(true);
      const first = await session.nextDownload({ since: mark, timeoutMs: 10_000 });
      expect(first).toMatchObject({ name: 'report.csv', file: join(downloadDir, 'report.csv'), url: `${base}/file.csv`, bytes: body.length });
      expect(await readFile(first.file, 'utf8')).toBe(body);

      mark = session.downloadMark();
      await session.click((await session.resolve(c('id', 'get')))[0]!);
      const second = await session.nextDownload({ since: mark, timeoutMs: 10_000 });
      expect(second.name).toBe('report (1).csv');

      const info = await session.goto(`${base}/file.csv`, { timeoutMs: 10_000 });
      expect(info).toMatchObject({ url: `${base}/`, download: true });
      const third = await session.nextDownload({ since: 0, timeoutMs: 10_000, name: 'named.csv' });
      expect(third.file).toBe(join(downloadDir, 'named.csv'));
      expect(await readFile(third.file, 'utf8')).toBe(body);
      expect(saved).toEqual(['report.csv', 'report (1).csv', 'report (2).csv']);
      expect((await readdir(downloadDir)).sort()).toEqual(['named.csv', 'report (1).csv', 'report.csv']);
    } finally {
      await session.close();
      await rm(profileDir, { recursive: true, force: true });
      await rm(downloadDir, { recursive: true, force: true });
    }
  });
});

describe.skipIf(!hasDisplay)('PlaywrightSession requests (integration)', () => {
  let server: Server;
  let port: number;
  beforeAll(async () => {
    server = createServer((req, res) => {
      const url = req.url ?? '/';
      if (url.endsWith('.m3u8')) {
        res.setHeader('content-type', 'application/vnd.apple.mpegurl; charset=utf-8');
        res.end('#EXTM3U');
        return;
      }
      res.setHeader('content-type', 'text/html');
      if (url === '/player') res.end(`<script>fetch('/frame.m3u8'); fetch('data:text/plain,x');</script>`);
      else if (url === '/popup') res.end(`<title>popup</title><script>fetch('/popup.m3u8')</script>`);
      else res.end(`<title>main</title><iframe src="http://localhost:${port}/player"></iframe><button id="open" onclick="window.open('/popup', 'p', 'width=400,height=400')">open</button>`);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = (server.address() as AddressInfo).port;
  });
  afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

  const watch = (session: Session) => {
    const events: RequestEvent[] = [];
    session.onRequest((e) => events.push(e));
    const seen = (suffix: string) => events.find((e) => e.type === 'request' && e.url.endsWith(suffix)) as Extract<RequestEvent, { type: 'request' }> | undefined;
    return { events, seen };
  };

  it('sees requests from a cross-origin iframe and from a popup, with their responses', async () => {
    const profileDir = await mkdtemp(join(tmpdir(), 'webscoop-browser-'));
    const session = await new PlaywrightBrowser({ executablePath: process.env.WEBSCOOP_CHROMIUM || undefined }).open(profileDir);
    try {
      const { events, seen } = watch(session);
      await session.goto(`http://127.0.0.1:${port}/`, { timeoutMs: 10_000 });
      await expect.poll(() => seen('/frame.m3u8')).toBeDefined();
      const frame = seen('/frame.m3u8')!;
      expect(frame).toMatchObject({ method: 'GET', frameUrl: `http://localhost:${port}/player`, window: 'main', resourceType: 'fetch' });
      await expect.poll(() => events.find((e) => e.type === 'update' && e.id === frame.id)).toMatchObject({ status: 200, mime: 'application/vnd.apple.mpegurl', failed: false });
      expect(events.some((e) => e.type === 'request' && e.url.startsWith('data:'))).toBe(false);
      await session.click((await session.resolve(c('id', 'open')))[0]!);
      await expect.poll(() => seen('/popup.m3u8')).toMatchObject({ window: 'popup', frameUrl: `http://127.0.0.1:${port}/popup` });
    } finally {
      await session.close();
      await rm(profileDir, { recursive: true, force: true });
    }
  }, 30_000);

  it('keeps only its own tab in a shared browser', async () => {
    const profileDir = await mkdtemp(join(tmpdir(), 'webscoop-browser-'));
    const shared = await SharedBrowser.launch({ executablePath: process.env.WEBSCOOP_CHROMIUM || undefined }, profileDir);
    try {
      const a = await shared.newSession();
      const b = await shared.newSession();
      const seenA = watch(a);
      await b.goto(`http://127.0.0.1:${port}/popup`, { timeoutMs: 10_000 });
      await a.goto(`http://127.0.0.1:${port}/`, { timeoutMs: 10_000 });
      await expect.poll(() => seenA.seen('/frame.m3u8')).toBeDefined();
      await a.click((await a.resolve(c('id', 'open')))[0]!);
      await expect.poll(() => seenA.events.filter((e) => e.type === 'request' && e.url.endsWith('/popup.m3u8')).length).toBe(1);
      await a.close();
      await b.close();
    } finally {
      await shared.close();
      await rm(profileDir, { recursive: true, force: true });
    }
  }, 30_000);
});

describe.skipIf(!hasDisplay)('PlaywrightSession wait primitives (integration)', () => {
  let server: Server;
  let base: string;
  beforeAll(async () => {
    server = createServer((req, res) => {
      if (req.url?.startsWith('/api/search')) {
        setTimeout(() => {
          res.setHeader('content-type', 'application/json');
          res.end(JSON.stringify({ ok: true }));
        }, 200);
        return;
      }
      res.setHeader('content-type', 'text/html');
      res.end(`<!doctype html><html><body>
        <button id="search">Search</button>
        <div class="search-spinner" style="display:none">Loading...</div>
        <div class="ghost" style="opacity:0">Invisible</div>
        <div class="results" style="display:none">Done</div>
        <script>
          document.getElementById('search').addEventListener('click', () => {
            const sp = document.querySelector('.search-spinner');
            const out = document.querySelector('.results');
            sp.style.display = 'block';
            out.style.display = 'none';
            fetch('/api/search?q=test').then(() => {
              sp.style.display = 'none';
              out.style.display = 'block';
            });
          });
        </script>
      </body></html>`);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

  it('checks visibility (including opacity: 0), waits for disappearing spinner via runFlow, and supports waitForResponse and waitForNetworkIdle', async () => {
    const profileDir = await mkdtemp(join(tmpdir(), 'webscoop-browser-'));
    const session = await new PlaywrightBrowser({ executablePath: process.env.WEBSCOOP_CHROMIUM || undefined }).open(profileDir);
    try {
      await session.goto(`${base}/`, { timeoutMs: 10_000 });
      expect(await session.isVisible!((await session.resolve(c('css', '.search-spinner')))[0]!)).toBe(false);
      expect(await session.isVisible!((await session.resolve(c('css', '.ghost')))[0]!)).toBe(false);
      expect(await session.isVisible!((await session.resolve(c('id', 'search')))[0]!)).toBe(true);

      const recipe = loadRecipe({
        schemaVersion: 3,
        name: 'spinner-test',
        url: `${base}/`,
        flows: [
          {
            name: 'search',
            steps: [
              { kind: 'click', target: { selectors: [c('id', 'search')] } },
              { kind: 'wait', until: 'disappears', target: { selectors: [c('css', '.search-spinner')] }, timeoutMs: 5_000 },
              { kind: 'wait', until: 'appears', target: { selectors: [c('css', '.results')] }, timeoutMs: 5_000 },
            ],
          },
        ],
        steps: [{ kind: 'call', flow: 'search' }],
      });
      const result = await runFlow(recipe, recipe.flows[0]!, session, {
        page: 1,
        windows: new RunWindows(session),
        timeoutMs: 10_000,
        cache: new Map(),
      });
      expect(result.steps.map((s) => s.outcome)).toEqual(['ok', 'ok', 'ok']);

      const waitResp = session.waitForResponse!('/api/search\\?q=', 5_000);
      await session.click((await session.resolve(c('id', 'search')))[0]!);
      await waitResp;
      await session.waitForNetworkIdle!(5_000);

      // Click passes through an overlapping <webscoop-drawer> host, restores pointer-events,
      // and still rejects a real page overlay covering the target.
      const page = (session as unknown as { page: import('playwright').Page }).page;
      await page.evaluate(() => {
        const drawer = document.createElement('webscoop-drawer');
        const shadow = drawer.attachShadow({ mode: 'closed' });
        const panel = document.createElement('div');
        panel.style.cssText = 'position:fixed;inset:0;z-index:2147483647;background:rgba(0,0,0,0.5)';
        shadow.appendChild(panel);
        document.documentElement.appendChild(drawer);
      });
      const waitThroughDrawer = session.waitForResponse!('/api/search\\?q=', 5_000);
      await session.click((await session.resolve(c('id', 'search')))[0]!);
      await waitThroughDrawer;
      expect(await page.evaluate(() => getComputedStyle(document.querySelector('webscoop-drawer')!).pointerEvents)).not.toBe('none');

      await page.evaluate(() => {
        const blocker = document.createElement('div');
        blocker.id = 'blocker';
        blocker.style.cssText = 'position:fixed;inset:0;z-index:9999;background:rgba(0,0,0,0.2)';
        document.body.appendChild(blocker);
      });
      await expect(session.click((await session.resolve(c('id', 'search')))[0]!)).rejects.toThrow(/click failed: target covered by <div#blocker>/);
    } finally {
      await session.close();
      await rm(profileDir, { recursive: true, force: true });
    }
  }, 30_000);

  it('emulates focus and visibility on background tabs in SharedBrowser and on popups', async () => {
    const profileDir = await mkdtemp(join(tmpdir(), 'webscoop-focus-'));
    const shared = await SharedBrowser.launch({ executablePath: process.env.WEBSCOOP_CHROMIUM || undefined }, profileDir);
    try {
      const tab1 = await shared.newSession();
      const tab2 = await shared.newSession();
      try {
        await tab1.goto(`${base}/`, { timeoutMs: 10_000 });
        await tab2.goto(`${base}/`, { timeoutMs: 10_000 });
        // Bring tab2 to front so tab1 is a non-active background tab.
        await tab2.focus();
        const page1 = (tab1 as unknown as { page: import('playwright').Page }).page;
        const bgState = await page1.evaluate(() => ({
          visibilityState: document.visibilityState,
          hidden: document.hidden,
          hasFocus: document.hasFocus(),
        }));
        expect(bgState).toEqual({ visibilityState: 'visible', hidden: false, hasFocus: true });

        // Open a popup from tab1 and verify it also reports visible and focused.
        let popupSession: Session | undefined;
        const popupReady = new Promise<Session>((resolve) => {
          tab1.onPopup((p) => {
            popupSession = p;
            resolve(p);
          });
        });
        await page1.evaluate((url) => {
          window.open(url, '_blank');
        }, `${base}/`);
        const popup = await popupReady;
        await popup.settle({ timeoutMs: 10_000 });
        // Focus tab2 so the popup is also in the background.
        await tab2.focus();
        const popupPage = (popup as unknown as { page: import('playwright').Page }).page;
        await expect
          .poll(() =>
            popupPage.evaluate(() => ({
              visibilityState: document.visibilityState,
              hidden: document.hidden,
              hasFocus: document.hasFocus(),
            })),
          )
          .toEqual({ visibilityState: 'visible', hidden: false, hasFocus: true });
        await popupSession?.close();
      } finally {
        await tab1.close();
        await tab2.close();
      }
    } finally {
      await shared.close();
      await rm(profileDir, { recursive: true, force: true });
    }
  }, 30_000);
});
