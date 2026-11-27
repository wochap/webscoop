import { execFile } from 'node:child_process';
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { DEFAULT_CHROMIUM_EXTENSION_ID, NATIVE_HOST_NAME } from '@webscoop/core';
import { chromium } from 'playwright';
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

describe.skipIf(!HAS_DISPLAY)('Chromium MV3 extension end-to-end native messaging bridge', () => {
  let workDir: string;
  let webscoopHome: string;
  let serverA: Server;
  let serverB: Server;
  let urlA: string;
  let urlB: string;

  beforeAll(async () => {
    workDir = await mkdtemp(join(tmpdir(), 'ws-ext-e2e-'));
    webscoopHome = join(workDir, 'home');
    await mkdir(webscoopHome, { recursive: true });

    const a = await startHtmlServer(
      '<!doctype html><html><head><title>Origin A</title></head><body><h1>Orders Page</h1><button id="pay">Pay Now</button></body></html>',
    );
    const b = await startHtmlServer(
      '<!doctype html><html><head><title>Origin B</title></head><body><h1>Other Site</h1></body></html>',
    );
    serverA = a.server;
    serverB = b.server;
    urlA = a.url;
    urlB = b.url;
  });

  afterAll(async () => {
    // Stop daemon if still running.
    await execFileAsync(process.execPath, [CLI_DIST, 'daemon', 'stop', '--force'], {
      env: { ...process.env, WEBSCOOP_HOME: webscoopHome },
    }).catch(() => {});
    serverA?.close();
    serverB?.close();
    if (workDir) await rm(workDir, { recursive: true, force: true });
  });

  it('shares a live tab via connectNative, runs webscoop tab outline <ws_token>, and auto-revokes on cross-origin navigation', async () => {
    const userDataDir = join(workDir, 'chrome-profile');
    const nmDir = join(userDataDir, 'NativeMessagingHosts');
    await mkdir(nmDir, { recursive: true });

    // Wrapper that sets WEBSCOOP_HOME so Chromium's native-host connects to our isolated test daemon.
    const wrapperPath = join(workDir, 'native-host-wrapper.sh');
    await writeFile(
      wrapperPath,
      `#!/usr/bin/env sh\nexport WEBSCOOP_HOME=${JSON.stringify(webscoopHome)}\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(CLI_DIST)} native-host "$@"\n`,
      'utf8',
    );
    await chmod(wrapperPath, 0o755);

    const manifest = {
      name: NATIVE_HOST_NAME,
      description: 'webscoop test native host',
      path: wrapperPath,
      type: 'stdio',
      allowed_origins: [`chrome-extension://${DEFAULT_CHROMIUM_EXTENSION_ID}/`],
    };
    await writeFile(join(nmDir, `${NATIVE_HOST_NAME}.json`), JSON.stringify(manifest, null, 2), 'utf8');

    const context = await chromium.launchPersistentContext(userDataDir, {
      headless: false,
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
      expect(sw.url()).toContain(DEFAULT_CHROMIUM_EXTENSION_ID);

      const page = await context.newPage();
      await page.goto(urlA, { waitUntil: 'domcontentloaded' });
      const keepalivePage = await context.newPage();
      await keepalivePage.goto(urlA, { waitUntil: 'domcontentloaded' });

      // Share both tabs so the daemon stays alive after tab 1 auto-revokes on cross-origin navigation.
      const keepaliveShared = await sw.evaluate(async () => {
        const api = (globalThis as unknown as {
          __webscoopExtension: {
            shareBrowserTab: (opts?: unknown) => Promise<{ publicTabId: string; token: string; origin: string }>;
          };
        }).__webscoopExtension;
        return await api.shareBrowserTab({ mode: 'read-only', scope: { kind: 'all' } });
      });
      expect(keepaliveShared.publicTabId).toBe('ext_1');

      await page.bringToFront();
      const shared = await sw.evaluate(async () => {
        const api = (globalThis as unknown as {
          __webscoopExtension: {
            shareBrowserTab: (opts?: unknown) => Promise<{ publicTabId: string; token: string; origin: string }>;
          };
        }).__webscoopExtension;
        return await api.shareBrowserTab({ mode: 'read-only', scope: { kind: 'all' } });
      });

      expect(shared.publicTabId).toBe('ext_2');
      expect(shared.token).toMatch(/^ws_[0-9a-f]{24}$/);

      const cliEnv = { ...process.env, WEBSCOOP_HOME: webscoopHome };

      // 1. webscoop tabs --json lists ext_2 with requiresToken: true and NEVER leaks ws_token.
      const tabsRes = await execFileAsync(process.execPath, [CLI_DIST, 'tabs', '--json'], { env: cliEnv });
      expect(tabsRes.stdout).not.toContain(shared.token);
      const tabs = JSON.parse(tabsRes.stdout) as Record<string, unknown>[];
      expect(tabs).toContainEqual(
        expect.objectContaining({
          tabId: 'ext_2',
          requiresToken: true,
          mode: 'read-only',
        }),
      );

      // 2. webscoop tab outline <ws_token> succeeds and returns live page content!
      const outlineRes = await execFileAsync(process.execPath, [CLI_DIST, 'tab', 'outline', shared.token], { env: cliEnv });
      expect(outlineRes.stdout).toContain('Orders Page');
      expect(outlineRes.stdout).toContain('Pay Now');

      // 3. Navigate cross-origin -> background worker auto-revokes token!
      await page.goto(urlB, { waitUntil: 'domcontentloaded' });
      await new Promise((r) => setTimeout(r, 300));

      let failedAfterNav = false;
      let errOutput = '';
      try {
        await execFileAsync(process.execPath, [CLI_DIST, 'tab', 'outline', shared.token], { env: cliEnv });
      } catch (err: unknown) {
        failedAfterNav = true;
        errOutput = String((err as { stderr?: string }).stderr ?? err);
      }
      expect(failedAfterNav).toBe(true);
      expect(errOutput).toContain('origin');
    } finally {
      await context.close();
    }
  });
});
