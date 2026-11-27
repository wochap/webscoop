import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_CHROMIUM_EXTENSION_ID,
  DEFAULT_FIREFOX_EXTENSION_ID,
  NATIVE_HOST_NAME,
} from '@webscoop/core';
import { describe, expect, it } from 'vitest';
import { ExitCode, main } from '../src';
import {
  buildNativeManifest,
  encodeNativeMessage,
  nativeHostCommand,
  NativeMessageDecoder,
} from '../src/commands/native-host';
import { connectSocket } from '../src/daemon/socket';
import { socketPath } from '../src/daemon/paths';
import { sharedDaemon, tempDir, testIo } from './helpers';

const DIST_CLI = fileURLToPath(new URL('../dist/webscoop.js', import.meta.url));
const NATIVE_WRAPPER = fileURLToPath(new URL('../bin/webscoop-native-host', import.meta.url));

describe('native-host manifest printing', () => {
  it('prints Firefox manifest with default gecko id without starting daemon', async () => {
    const daemon = sharedDaemon();
    const io = testIo({ daemon });
    const code = await main(
      ['native-host', '--print-manifest', 'firefox', '--binary', '/usr/local/bin/webscoop-native-host'],
      io,
    );
    expect(code).toBe(ExitCode.Ok);
    expect(daemon.started).toBe(0);
    const manifest = JSON.parse(io.out());
    expect(manifest).toEqual({
      name: NATIVE_HOST_NAME,
      description: 'webscoop native messaging bridge',
      path: '/usr/local/bin/webscoop-native-host',
      type: 'stdio',
      allowed_extensions: [DEFAULT_FIREFOX_EXTENSION_ID],
    });
  });

  it('prints Chromium/Chrome/Brave manifests with pinned extension id and supports overrides', () => {
    for (const browser of ['chrome', 'chromium', 'brave'] as const) {
      const m = buildNativeManifest(browser, { binary: '/opt/bin/webscoop-native-host' });
      expect(m.name).toBe(NATIVE_HOST_NAME);
      expect(m.allowed_origins).toEqual([`chrome-extension://${DEFAULT_CHROMIUM_EXTENSION_ID}/`]);
    }
    const custom = buildNativeManifest('chrome', {
      binary: '/opt/bin/webscoop-native-host',
      extensionId: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    });
    expect(custom.allowed_origins).toEqual(['chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/']);
  });

  it('rejects unknown browser naming all supported browsers', async () => {
    const io = testIo({});
    const code = await main(['native-host', '--print-manifest', 'safari'], io);
    expect(code).toBe(ExitCode.Error);
    expect(io.err()).toContain('firefox');
    expect(io.err()).toContain('chrome');
    expect(io.err()).toContain('chromium');
    expect(io.err()).toContain('brave');
  });

  it('rejects relative --binary path', async () => {
    const io = testIo({});
    const code = await main(['native-host', '--print-manifest', 'firefox', '--binary', './relative/bin'], io);
    expect(code).toBe(ExitCode.Error);
    expect(io.err()).toContain('absolute path');
  });
});

describe('native messaging framing', () => {
  it('round-trips messages split across arbitrary chunks', () => {
    const msgs = [
      { type: 'ext.ping', requestId: '1' },
      { type: 'ext.share', url: 'https://example.com/ü', title: 'Hello' },
    ];
    const wire = Buffer.concat(msgs.map(encodeNativeMessage));
    const decoder = new NativeMessageDecoder();
    const out: unknown[] = [];
    for (let i = 0; i < wire.length; i += 3) {
      out.push(...decoder.push(wire.subarray(i, i + 3)));
    }
    expect(out).toEqual(msgs);
  });

  it('bridges stdin/stdout frames to daemon and exits 0 on EOF', async () => {
    const daemon = sharedDaemon();
    const io = testIo({ daemon });
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const decoder = new NativeMessageDecoder();
    const received: unknown[] = [];
    stdout.on('data', (chunk: Buffer) => {
      received.push(...decoder.push(chunk));
    });

    const run = nativeHostCommand(io, { stdin, stdout });
    stdin.write(encodeNativeMessage({ type: 'ext.ping', requestId: 'p1' }));
    await new Promise((r) => setTimeout(r, 50));
    expect(received).toEqual([{ type: 'ext.pong', requestId: 'p1' }]);
    expect(daemon.started).toBe(1);

    stdin.end();
    expect(await run).toBe(ExitCode.Ok);
    await daemon.server?.stop(true);
  });
});

describe('native-host unmocked subprocess smoke tests', () => {
  it('prints a valid existing default binary path without --binary', async () => {
    const child = spawn(process.execPath, [DIST_CLI, 'native-host', '--print-manifest', 'firefox'], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
    });
    const exitCode = await new Promise<number | null>((resolve) => child.once('exit', resolve));
    expect(exitCode).toBe(0);
    const manifest = JSON.parse(stdout) as { path: string; name: string };
    expect(manifest.name).toBe(NATIVE_HOST_NAME);
    expect(manifest.path).toBe(NATIVE_WRAPPER);
    expect(existsSync(manifest.path)).toBe(true);
  });

  it('accepts positional browser args and exits 0 on immediate stdin EOF', async () => {
    const child = spawn(process.execPath, [DIST_CLI, 'native-host', '/tmp/dev.wochap.webscoop.json', DEFAULT_FIREFOX_EXTENSION_ID], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    child.stdin.end();
    const exitCode = await new Promise<number | null>((resolve) => child.once('exit', resolve));
    expect(exitCode).toBe(0);
  });

  it('wrapper auto-starts daemon on ext.share and cleans up session on stdin EOF', async () => {
    const home = await tempDir('ws-nh-');
    const env = { ...process.env, WEBSCOOP_HOME: home };
    const child = spawn(NATIVE_WRAPPER, ['/tmp/dev.wochap.webscoop.json', DEFAULT_FIREFOX_EXTENSION_ID], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env,
    });
    const decoder = new NativeMessageDecoder();
    const firstReply = new Promise<Record<string, unknown>>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('timed out waiting for ext.shared')), 10_000);
      child.stdout.on('data', (chunk: Buffer) => {
        const msgs = decoder.push(chunk);
        if (msgs.length > 0) {
          clearTimeout(timer);
          resolve(msgs[0] as Record<string, unknown>);
        }
      });
    });

    child.stdin.write(
      encodeNativeMessage({
        type: 'ext.share',
        requestId: 'req-1',
        browserTabId: 42,
        browser: 'firefox',
        origin: 'https://example.test',
        url: 'https://example.test/page',
        title: 'Example Page',
        mode: 'read-only',
        scope: { kind: 'all' },
      }),
    );

    const reply = await firstReply;
    expect(reply.type).toBe('ext.shared');
    expect(reply.publicTabId).toBe('ext_1');
    expect(String(reply.token)).toMatch(/^ws_[0-9a-f]{24}$/);

    // Closing stdin disconnects the native-host cleanly and exits 0.
    child.stdin.end();
    const exitCode = await new Promise<number | null>((resolve) => child.once('exit', resolve));
    expect(exitCode).toBe(0);

    // Ensure daemon exits cleanly after its last extension tab disconnected.
    const sock = socketPath({ WEBSCOOP_HOME: home }, process.getuid?.() ?? 0);
    const link = await connectSocket(sock);
    if (link) {
      link.send({ type: 'stop', force: true });
      link.close();
    }
  });
});
