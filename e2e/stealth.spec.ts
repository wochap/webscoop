import { request as httpRequest, createServer, type Server } from 'node:http';
import { connect as netConnect, type AddressInfo } from 'node:net';
import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { RecipeInput } from '@webscoop/core';
import { dataset } from '@webscoop/playground';
import { expect, CHROME, e2eConfig, hasDisplay, test } from './fixtures';
import { callTestHook, type HookState } from './recorder-fixture';

test.skip(!hasDisplay, 'the CLI needs WAYLAND_DISPLAY or DISPLAY');


const field = (name: string, value: string) => ({ name, type: 'text' as const, scope: 'page' as const, selectors: [{ strategy: 'css' as const, value, stability: 'medium' as const }] });

/** A page that prints what the browser reports as its timezone and language. */
const IDENTITY_PAGE = `<!doctype html><html><head><title>identity</title></head><body>
<p id="tz"></p><p id="lang"></p>
<script>
  document.getElementById('tz').textContent = Intl.DateTimeFormat().resolvedOptions().timeZone;
  document.getElementById('lang').textContent = navigator.language;
</script></body></html>`;

async function listen(server: Server): Promise<number> {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return (server.address() as AddressInfo).port;
}

test('the catalog recipe gives the same rows under Patchright with Chrome', async ({ scoop }) => {
  test.skip(!CHROME, 'Google Chrome is not installed');
  await writeFile(join(scoop.home, 'config.json'), `${JSON.stringify(e2eConfig({ browser: { driver: 'patchright' } }))}\n`);
  const result = await scoop.run(['run', 'playground-catalog']);
  expect(result.code, result.stderr).toBe(0);
  const rows = JSON.parse(result.stdout) as { title: string }[];
  expect(rows.map((r) => r.title)).toEqual(dataset.map((p) => p.title));
  expect(existsSync(join(scoop.home, 'profiles', 'playground-catalog@chrome', '.webscoop-browser.json'))).toBe(true);
});

test('the recipe timezone and locale reach the page', async ({ scoop }) => {
  const server = createServer((_req, res) => res.writeHead(200, { 'content-type': 'text/html' }).end(IDENTITY_PAGE));
  const port = await listen(server);
  try {
    const recipe: RecipeInput = {
      schemaVersion: 3,
      steps: [{ kind: 'extract', table: 'items' }],
      name: 'identity',
      url: `http://127.0.0.1:${port}/`,
      fields: [field('tz', '#tz'), field('lang', '#lang')],
      browser: { timezone: 'America/New_York', locale: 'en-US' },
    };
    await scoop.writeRecipe(recipe);
    const result = await scoop.run(['run', 'identity']);
    expect(result.code, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual([{ _page: 1, _index: 0, tz: 'America/New_York', lang: 'en-US' }]);
    recipe.browser = { timezone: 'Asia/Tokyo', locale: 'ja-JP' };
    await scoop.writeRecipe(recipe);
    const tokyo = await scoop.run(['run', 'identity']);
    expect(JSON.parse(tokyo.stdout)).toEqual([{ _page: 1, _index: 0, tz: 'Asia/Tokyo', lang: 'ja-JP' }]);
  } finally {
    server.close();
  }
});

test('a run through --proxy reaches a host only the proxy knows', async ({ scoop }) => {
  const seen: string[] = [];
  const target = scoop.playground.port;
  // Forwards every request, whatever its host, to the playground.
  const proxy = createServer((req, res) => {
    const url = new URL(req.url!);
    seen.push(url.host);
    const upstream = httpRequest({ host: '127.0.0.1', port: target, path: `${url.pathname}${url.search}`, method: req.method, headers: { ...req.headers, host: `127.0.0.1:${target}` } }, (up) => {
      res.writeHead(up.statusCode ?? 502, up.headers);
      up.pipe(res);
    });
    upstream.on('error', () => res.writeHead(502).end());
    req.pipe(upstream);
  });
  proxy.on('connect', (req, socket) => {
    seen.push(req.url!);
    const upstream = netConnect(target, '127.0.0.1', () => socket.write('HTTP/1.1 200 Connection Established\r\n\r\n'));
    upstream.pipe(socket).pipe(upstream);
    upstream.on('error', () => socket.destroy());
  });
  const port = await listen(proxy);
  try {
    const recipe = structuredClone(scoop.recipe);
    recipe.name = 'via-proxy';
    recipe.url = recipe.url.replace('127.0.0.1', 'catalog.proxied.test');
    await scoop.writeRecipe(recipe);
    const result = await scoop.run(['run', 'via-proxy', '--proxy', `http://user:secret@127.0.0.1:${port}`]);
    expect(result.code, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toHaveLength(dataset.length);
    expect(seen.some((host) => host.startsWith('catalog.proxied.test'))).toBe(true);
    expect(result.stderr).toContain(`proxy http://***@127.0.0.1:${port}`);
    expect(result.stderr).not.toContain('secret');
  } finally {
    proxy.close();
  }
});

const MAIN_WORLD_LEAKS = () =>
  ['__webscoopHost', '__webscoopPage', '__webscoopTest', '__webscoopVisuals', '__webscoopCdpSend'].filter((k) => k in window);

for (const driver of ['playwright', 'patchright'] as const) {
  test(`recorder stays out of the main world across load, navigation, popups, and strict CSP (${driver})`, async ({ scoop }) => {
    if (driver === 'patchright') test.skip(!CHROME, 'Google Chrome is not installed');
    if (driver === 'patchright') {
      await writeFile(join(scoop.home, 'config.json'), `${JSON.stringify(e2eConfig({ browser: { driver: 'patchright' } }))}\n`);
    }

    const html = `<!doctype html><html><head><title>strict</title></head><body>
      <h1 id="title">Strict CSP Page</h1>
      <a id="next" href="/page2">Next</a>
      <button id="pop" type="button">Open popup</button>
      <script src="/app.js"></script>
    </body></html>`;
    const server = createServer((req, res) => {
      if (req.url === '/app.js') {
        res.writeHead(200, { 'content-type': 'application/javascript' }).end(`
          window.__violations = [];
          document.addEventListener('securitypolicyviolation', (e) => window.__violations.push(e.violatedDirective));
          document.getElementById('pop')?.addEventListener('click', () => window.open('/popup', '_blank'));
        `);
        return;
      }
      res.writeHead(200, {
        'content-type': 'text/html',
        'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'none'; font-src 'none'",
      });
      res.end(req.url === '/popup' ? '<!doctype html><html><body><h1 id="pop-title">Popup</h1></body></html>' : html);
    });
    const port = await listen(server);
    try {
      const r = await scoop.record([`http://127.0.0.1:${port}/`, '--name', `isolated-${driver}`]);

      // Main world has zero webscoop globals/bindings, zero CSP violations, and unmodified script count.
      expect(await r.page.evaluate(MAIN_WORLD_LEAKS)).toEqual([]);
      expect(await r.page.evaluate(() => document.querySelectorAll('script').length)).toBe(1);
      expect(await r.page.evaluate(() => (window as unknown as { __violations: string[] }).__violations)).toEqual([]);

      // Picking still works on strict CSP.
      const picked = await r.pick('#title');
      expect(picked.host?.selected?.selection.text).toBe('Strict CSP Page');

      // Popup stays isolated too while taking ownership of the panel.
      const [popup] = await Promise.all([r.page.context().waitForEvent('page'), r.page.click('#pop')]);
      await popup.waitForLoadState();
      await expect.poll(async () => (await callTestHook<HookState>(popup, 'state').catch(() => null))?.host?.panelMode ?? null, { timeout: 15_000 }).toBe('owner');
      expect(await popup.evaluate(MAIN_WORLD_LEAKS)).toEqual([]);
      await popup.close();

      // Navigating to /page2 re-attaches the recorder without leaking into main world or rewriting HTML.
      await Promise.all([r.page.waitForURL(/\/page2/), r.page.click('#next')]);
      await r.until((s) => s.host?.url.includes('/page2'));
      expect(await r.page.evaluate(MAIN_WORLD_LEAKS)).toEqual([]);
      expect(await r.page.evaluate(() => document.querySelectorAll('script').length)).toBe(1);

      expect((await r.closeWindow()).code).toBe(0);
    } finally {
      server.close();
    }
  });
}
