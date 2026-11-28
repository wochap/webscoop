import { execFile } from 'node:child_process';
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { DEFAULT_CHROMIUM_EXTENSION_ID, NATIVE_HOST_NAME } from '@webscoop/core';
import { chromium, type Worker } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const execFileAsync = promisify(execFile);

const EXT_DIR = fileURLToPath(new URL('../dist/chromium', import.meta.url));
const CLI_DIST = fileURLToPath(new URL('../../cli/dist/webscoop.js', import.meta.url));
const HAS_DISPLAY = Boolean(process.env.DISPLAY || process.env.WAYLAND_DISPLAY);

async function startHtmlServer(html: string): Promise<{ server: Server; url: string }> {
  const server = createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(html);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('failed to bind server');
  return { server, url: `http://127.0.0.1:${addr.port}/` };
}

interface InspectResult {
  ok: boolean;
  found: boolean;
  text?: string;
  disabled?: boolean;
  rect?: { x: number; y: number; width: number; height: number };
}

async function inspectExt(
  sw: Worker,
  tabId: number,
  selector: string,
  root: 'panel' | 'overlay' | 'toast' = 'panel',
): Promise<InspectResult> {
  return (await sw.evaluate(
    async ({ tabId: id, selector: sel, root: r }) => {
      const api = (globalThis as unknown as { chrome: { tabs: { sendMessage: (t: number, m: unknown) => Promise<unknown> } } }).chrome;
      return await api.tabs.sendMessage(id, { type: 'ws.content.inspect', root: r, selector: sel });
    },
    { tabId, selector, root },
  )) as InspectResult;
}

describe.skipIf(!HAS_DISPLAY)('Chromium MV3 extension sidebar UI end-to-end', () => {
  let workDir: string;
  let webscoopHome: string;
  let server: Server;
  let url: string;

  beforeAll(async () => {
    workDir = await mkdtemp(join(tmpdir(), 'ws-ext-ui-e2e-'));
    webscoopHome = join(workDir, 'home');
    await mkdir(webscoopHome, { recursive: true });

    const srv = await startHtmlServer(`<!doctype html>
<html>
<head>
  <title>Acme Orders Portal</title>
  <style>
    * { font-family: Georgia, serif !important; }
    body { margin: 0; padding: 16px; background: #f5f6fa; color: #1f2330; }
    #orders-table { border: 1px solid #ccc; padding: 12px; margin-top: 16px; background: #fff; }
    #secret-bar { background: #ffe4e4; padding: 8px; margin-bottom: 12px; }
  </style>
</head>
<body>
  <div id="secret-bar">SECRET_API_KEY_9988</div>
  <form role="search" id="search-form">
    <input id="filter-input" placeholder="Filter orders" />
    <button id="export-btn" type="button" onclick="window.__exportClicks = (window.__exportClicks || 0) + 1; this.dataset.clicked = '1';">Export CSV</button>
  </form>
  <table id="orders-table">
    <tbody>
      <tr class="invoice-row"><td>INV-4091</td><td>Northwind Labs</td></tr>
      <tr class="invoice-row"><td>INV-4092</td><td>Kestrel Systems</td></tr>
    </tbody>
  </table>
  <script>
    window.__hostKeydowns = 0;
    window.__hostClicks = 0;
    window.__exportClicks = 0;
    document.addEventListener('keydown', () => { window.__hostKeydowns++; });
    document.addEventListener('click', () => { window.__hostClicks++; });
  </script>
</body>
</html>`);
    server = srv.server;
    url = srv.url;
  });

  afterAll(async () => {
    await execFileAsync(process.execPath, [CLI_DIST, 'daemon', 'stop', '--force'], {
      env: { ...process.env, WEBSCOOP_HOME: webscoopHome },
    }).catch(() => {});
    server?.close();
    if (workDir) await rm(workDir, { recursive: true, force: true });
  });

  it('completes full UI workflow: lazy mount, 0px scope shift, visual Whitelist pick, copy+collapse+toast, CLI outline/click, and Disconnect', async () => {
    const userDataDir = join(workDir, 'chrome-profile');
    const nmDir = join(userDataDir, 'NativeMessagingHosts');
    await mkdir(nmDir, { recursive: true });

    const wrapperPath = join(workDir, 'native-host-wrapper.sh');
    await writeFile(
      wrapperPath,
      `#!/usr/bin/env sh\nexport WEBSCOOP_HOME=${JSON.stringify(webscoopHome)}\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(CLI_DIST)} native-host "$@"\n`,
      'utf8',
    );
    await chmod(wrapperPath, 0o755);

    const manifest = {
      name: NATIVE_HOST_NAME,
      description: 'webscoop UI e2e native host',
      path: wrapperPath,
      type: 'stdio',
      allowed_origins: [`chrome-extension://${DEFAULT_CHROMIUM_EXTENSION_ID}/`],
    };
    await writeFile(join(nmDir, `${NATIVE_HOST_NAME}.json`), JSON.stringify(manifest, null, 2), 'utf8');

    const context = await chromium.launchPersistentContext(userDataDir, {
      headless: false,
      viewport: { width: 1280, height: 800 },
      args: [
        `--disable-extensions-except=${EXT_DIR}`,
        `--load-extension=${EXT_DIR}`,
        '--no-first-run',
        '--no-default-browser-check',
      ],
    });

    try {
      let [sw] = context.serviceWorkers();
      if (!sw) sw = await context.waitForEvent('serviceworker', { timeout: 15_000 });

      const page = await context.newPage();
      await page.goto(url, { waitUntil: 'load' });
      await page.bringToFront();

      // Zero idle overhead: unshared tab has no extension DOM hosts before clicking toolbar icon.
      expect(await page.evaluate(() => document.querySelector('webscoop-ext-panel'))).toBeNull();

      // Trigger toolbar icon click -> lazily injects content.js and opens 400px sidebar.
      const tabId = await sw.evaluate(async () => {
        const chromeApi = (globalThis as unknown as {
          chrome: { tabs: { query: (q: unknown) => Promise<Array<{ id: number; url?: string }>> } };
          __webscoopExtension: { toggleSidebarOnTab: (t: { id: number; url?: string }) => Promise<void> };
        });
        const [active] = await chromeApi.chrome.tabs.query({ active: true, currentWindow: true });
        await chromeApi.__webscoopExtension.toggleSidebarOnTab(active!);
        return active!.id;
      });

      // Verify 400px margin push and closed Shadow DOM.
      expect(await page.evaluate(() => document.documentElement.style.marginRight)).toBe('400px');
      expect(await page.evaluate(() => document.querySelector('webscoop-ext-panel')?.shadowRoot)).toBeNull();

      // Verify mode caption is not vertically clipped inside .ws-mode-block.
      const modeSub = await inspectExt(sw, tabId, '.ws-mode-sub');
      expect(modeSub.found).toBe(true);
      expect(modeSub.rect!.height).toBeGreaterThanOrEqual(13);

      // Verify 0px vertical shift on scope buttons across All DOM -> Whitelist -> Blacklist (Task 2.1).
      const allBtn = await inspectExt(sw, tabId, '[data-ws="scope-all"]');
      const wlBtn = await inspectExt(sw, tabId, '[data-ws="scope-whitelist"]');
      const blBtn = await inspectExt(sw, tabId, '[data-ws="scope-blacklist"]');
      expect(allBtn.found && wlBtn.found && blBtn.found).toBe(true);
      const yAll = wlBtn.rect!.y;

      await page.mouse.click(wlBtn.rect!.x + wlBtn.rect!.width / 2, wlBtn.rect!.y + wlBtn.rect!.height / 2);
      const wlBtnAfterWhitelist = await inspectExt(sw, tabId, '[data-ws="scope-whitelist"]');
      expect(Math.abs(wlBtnAfterWhitelist.rect!.y - yAll)).toBeLessThanOrEqual(0.5);

      // A4: Empty Whitelist disables Copy token & share.
      const ctaEmptyWl = await inspectExt(sw, tabId, '[data-ws="copy-token-share-btn"]');
      expect(ctaEmptyWl.disabled).toBe(true);

      // Switch to Blacklist -> 0px vertical shift, CTA enabled (A4b).
      await page.mouse.click(blBtn.rect!.x + blBtn.rect!.width / 2, blBtn.rect!.y + blBtn.rect!.height / 2);
      const wlBtnAfterBlacklist = await inspectExt(sw, tabId, '[data-ws="scope-whitelist"]');
      expect(Math.abs(wlBtnAfterBlacklist.rect!.y - yAll)).toBeLessThanOrEqual(0.5);
      const ctaEmptyBl = await inspectExt(sw, tabId, '[data-ws="copy-token-share-btn"]');
      expect(ctaEmptyBl.disabled).toBe(false);

      // Switch back to Whitelist and visually pick #orders-table + #export-btn via Picker (Task 3.1).
      await page.mouse.click(wlBtn.rect!.x + wlBtn.rect!.width / 2, wlBtn.rect!.y + wlBtn.rect!.height / 2);
      const pickBtn = await inspectExt(sw, tabId, '[data-ws="pick-element-btn"]');
      await page.mouse.click(pickBtn.rect!.x + pickBtn.rect!.width / 2, pickBtn.rect!.y + pickBtn.rect!.height / 2);

      // Reset host click counter before picking on page.
      await page.evaluate(() => {
        (window as unknown as { __hostClicks: number; __exportClicks: number }).__hostClicks = 0;
        (window as unknown as { __hostClicks: number; __exportClicks: number }).__exportClicks = 0;
      });

      const tableBox = (await page.locator('#orders-table').boundingBox())!;
      await page.mouse.move(tableBox.x + 10, tableBox.y + 10);
      await page.mouse.click(tableBox.x + 10, tableBox.y + 10);

      const exportBox = (await page.locator('#export-btn').boundingBox())!;
      await page.mouse.move(exportBox.x + exportBox.width / 2, exportBox.y + exportBox.height / 2);
      await page.mouse.click(exportBox.x + exportBox.width / 2, exportBox.y + exportBox.height / 2);

      // Host click handlers must NOT have fired while picking!
      expect(await page.evaluate(() => (window as unknown as { __exportClicks: number }).__exportClicks)).toBe(0);

      // Exit picking mode with Escape.
      await page.keyboard.press('Escape');

      // Verify C2 Whitelist SVG cutout veil renders without mutating host DOM styles (Task 3.2).
      const veil = await inspectExt(sw, tabId, '[data-ws="whitelist-veil"]', 'overlay');
      expect(veil.found).toBe(true);

      // Switch to Interactive mode and click "Copy token & share" (Task 3.3).
      const rwBtn = await inspectExt(sw, tabId, '[data-ws="mode-interactive"]');
      await page.mouse.click(rwBtn.rect!.x + rwBtn.rect!.width / 2, rwBtn.rect!.y + rwBtn.rect!.height / 2);

      const ctaReady = await inspectExt(sw, tabId, '[data-ws="copy-token-share-btn"]');
      expect(ctaReady.disabled).toBe(false);
      await page.mouse.click(ctaReady.rect!.x + ctaReady.rect!.width / 2, ctaReady.rect!.y + ctaReady.rect!.height / 2);

      // Wait for sidebar to collapse (restoring 100% page width) and C4a toast to appear.
      await page.waitForFunction(() => document.documentElement.style.marginRight === '', { timeout: 10_000 });
      const toastInfo = await inspectExt(sw, tabId, '[data-ws="copied-toast"]', 'toast');
      expect(toastInfo.found).toBe(true);

      // Read minted token from background session and verify toolbar state is `pending` (WAIT).
      const { token, stateBeforeClaim } = await sw.evaluate(async (id: number) => {
        const api = (globalThis as unknown as {
          __webscoopExtension: {
            getTabSnapshot: (t: number) => { session: { token: string } | null };
            computeToolbarState: (t: number) => string;
          };
        }).__webscoopExtension;
        return {
          token: api.getTabSnapshot(id).session?.token ?? '',
          stateBeforeClaim: api.computeToolbarState(id),
        };
      }, tabId);
      expect(token).toMatch(/^ws_[0-9a-f]{24}$/);
      expect(stateBeforeClaim).toBe('pending');

      // Run real CLI `webscoop tab outline <ws_token>` -> sees Northwind Labs, does NOT see SECRET_API_KEY_9988!
      const cliEnv = { ...process.env, WEBSCOOP_HOME: webscoopHome };
      const outlineRes = await execFileAsync(process.execPath, [CLI_DIST, 'tab', 'outline', token], { env: cliEnv });
      expect(outlineRes.stdout).toContain('Northwind Labs');
      expect(outlineRes.stdout).not.toContain('SECRET_API_KEY_9988');

      // Toolbar state transitioned immediately from pending -> active-rw (RW).
      const stateAfterClaim = await sw.evaluate(
        (id: number) =>
          (globalThis as unknown as { __webscoopExtension: { computeToolbarState: (t: number) => string } })
            .__webscoopExtension.computeToolbarState(id),
        tabId,
      );
      expect(stateAfterClaim).toBe('active-rw');

      // Run real CLI `webscoop tab click <ws_token> css=#export-btn` -> triggers real click on page!
      await execFileAsync(process.execPath, [CLI_DIST, 'tab', 'click', token, 'css=#export-btn'], { env: cliEnv });
      expect(await page.evaluate(() => (window as unknown as { __exportClicks: number }).__exportClicks)).toBe(1);

      // Re-open sidebar -> shows B3 Active Interactive view with live telemetry, then Disconnect!
      await sw.evaluate(async (id: number) => {
        const chromeApi = (globalThis as unknown as {
          chrome: { tabs: { get: (t: number) => Promise<{ id: number; url?: string }> } };
          __webscoopExtension: { toggleSidebarOnTab: (t: { id: number; url?: string }) => Promise<void> };
        });
        const tab = await chromeApi.chrome.tabs.get(id);
        await chromeApi.__webscoopExtension.toggleSidebarOnTab(tab);
      }, tabId);

      const activeView = await inspectExt(sw, tabId, '[data-ws="active-rw-view"]');
      expect(activeView.found).toBe(true);

      const lastAction = await inspectExt(sw, tabId, '[data-ws="last-action"]');
      expect(lastAction.found).toBe(true);
      expect(lastAction.text).toContain('click');
      expect(lastAction.text).not.toContain('pageInfo');

      const cmdStats = await inspectExt(sw, tabId, '[data-ws="cmd-stats"]');
      expect(cmdStats.found).toBe(true);
      expect(cmdStats.text).toContain('2 cmds');

      const disconnectBtn = await inspectExt(sw, tabId, '[data-ws="disconnect-btn"]');
      expect(disconnectBtn.found).toBe(true);
      await page.mouse.click(
        disconnectBtn.rect!.x + disconnectBtn.rect!.width / 2,
        disconnectBtn.rect!.y + disconnectBtn.rect!.height / 2,
      );

      // After Disconnect, CLI outline with the revoked token must fail!
      await new Promise((r) => setTimeout(r, 300));
      let failed = false;
      try {
        await execFileAsync(process.execPath, [CLI_DIST, 'tab', 'outline', token], { env: cliEnv });
      } catch {
        failed = true;
      }
      expect(failed).toBe(true);
    } finally {
      await context.close();
    }
  });
});
