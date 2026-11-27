import { accessSync, constants as fsConstants, existsSync } from 'node:fs';
import { endianness } from 'node:os';
import { delimiter, dirname, isAbsolute, resolve } from 'node:path';
import type { Readable, Writable } from 'node:stream';
import {
  DEFAULT_CHROMIUM_EXTENSION_ID,
  DEFAULT_FIREFOX_EXTENSION_ID,
  NATIVE_HOST_NAME,
  type ExtensionBrowserFamily,
} from '@webscoop/core';
import type { CliIo } from '../context';
import { openDaemon } from '../daemon/client';
import type { ClientLink, ClientMessage } from '../daemon/protocol';
import { CliError, ExitCode, type ExitCode as Code } from '../exit';

export const NATIVE_HOST_BROWSERS: readonly ExtensionBrowserFamily[] = ['firefox', 'chrome', 'chromium', 'brave'];
const MAX_NATIVE_MESSAGE_BYTES = 16 * 1024 * 1024;

export interface NativeHostOptions {
  printManifest?: string;
  extensionId?: string;
  binary?: string;
  /** Injectable streams for unit tests; defaults to process.stdin / process.stdout. */
  stdin?: Readable;
  stdout?: Writable;
}

export interface NativeMessagingManifest {
  name: string;
  description: string;
  path: string;
  type: 'stdio';
  allowed_extensions?: string[];
  allowed_origins?: string[];
}

const isBigEndian = endianness() === 'BE';

/** Encode one message with a 4-byte native-endian length prefix per WebExtension Native Messaging spec. */
export function encodeNativeMessage(message: unknown): Buffer {
  const payload = Buffer.from(JSON.stringify(message), 'utf8');
  if (payload.length > MAX_NATIVE_MESSAGE_BYTES) {
    throw new Error(`native message exceeds ${MAX_NATIVE_MESSAGE_BYTES} bytes`);
  }
  const header = Buffer.allocUnsafe(4);
  if (isBigEndian) header.writeUInt32BE(payload.length, 0);
  else header.writeUInt32LE(payload.length, 0);
  return Buffer.concat([header, payload]);
}

/** Incrementally decodes 4-byte native-endian length-prefixed UTF-8 JSON messages from a byte stream. */
export class NativeMessageDecoder {
  private buffer: Buffer = Buffer.alloc(0);

  push(chunk: Buffer): unknown[] {
    this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk]);
    const out: unknown[] = [];
    while (this.buffer.length >= 4) {
      const length = isBigEndian ? this.buffer.readUInt32BE(0) : this.buffer.readUInt32LE(0);
      if (length > MAX_NATIVE_MESSAGE_BYTES) {
        throw new Error(`native message length ${length} exceeds limit`);
      }
      if (this.buffer.length < 4 + length) break;
      const payload = this.buffer.subarray(4, 4 + length).toString('utf8');
      this.buffer = this.buffer.subarray(4 + length);
      out.push(JSON.parse(payload));
    }
    return out;
  }
}

/** Build the Native Messaging host manifest JSON object for a supported browser family. */
export function buildNativeManifest(
  browser: string,
  opts: { extensionId?: string; binary: string },
): NativeMessagingManifest {
  const normalized = browser.toLowerCase();
  if (!(NATIVE_HOST_BROWSERS as readonly string[]).includes(normalized)) {
    throw new CliError(`unknown browser "${browser}"; expected one of: ${NATIVE_HOST_BROWSERS.join(', ')}`);
  }
  if (!isAbsolute(opts.binary)) {
    throw new CliError(`--binary must be an absolute path (got "${opts.binary}")`);
  }
  const base: NativeMessagingManifest = {
    name: NATIVE_HOST_NAME,
    description: 'webscoop native messaging bridge',
    path: opts.binary,
    type: 'stdio',
  };
  if (normalized === 'firefox') {
    const id = opts.extensionId?.trim() || DEFAULT_FIREFOX_EXTENSION_ID;
    return { ...base, allowed_extensions: [id] };
  }
  const rawId = opts.extensionId?.trim() || DEFAULT_CHROMIUM_EXTENSION_ID;
  const origin = rawId.startsWith('chrome-extension://')
    ? rawId.endsWith('/')
      ? rawId
      : `${rawId}/`
    : `chrome-extension://${rawId}/`;
  return { ...base, allowed_origins: [origin] };
}

function findExecutableInPath(name: string, env: Record<string, string | undefined>): string | null {
  const pathEnv = env.PATH;
  if (!pathEnv) return null;
  for (const entry of pathEnv.split(delimiter)) {
    if (!entry) continue;
    const candidate = resolve(entry, name);
    if (!isAbsolute(candidate)) continue;
    try {
      accessSync(candidate, fsConstants.X_OK);
      return candidate;
    } catch {
      // Not executable or missing; keep searching.
    }
  }
  return null;
}

function defaultBinaryPath(io: CliIo): string {
  const programPath = io.daemon?.programPath ?? process.argv[1];
  if (programPath && isAbsolute(programPath)) {
    const dir = dirname(programPath);
    const candidates = [
      resolve(dir, 'webscoop-native-host'),
      // Nix package layout: $out/lib/webscoop/dist/webscoop.js -> $out/bin/webscoop-native-host
      resolve(dir, '../../../bin/webscoop-native-host'),
      // Dev workspace layout: packages/cli/dist/webscoop.js -> packages/cli/bin/webscoop-native-host
      resolve(dir, '../bin/webscoop-native-host'),
    ];
    for (const candidate of candidates) {
      if (existsSync(candidate)) return candidate;
    }
  }
  const fromPath = findExecutableInPath('webscoop-native-host', io.env);
  if (fromPath) return fromPath;
  if (programPath && isAbsolute(programPath)) {
    return resolve(dirname(programPath), 'webscoop-native-host');
  }
  return resolve(io.cwd, 'webscoop-native-host');
}

/**
 * `webscoop native-host`:
 * - With `--print-manifest <browser>`: prints the Native Messaging host manifest JSON and exits 0.
 * - Without `--print-manifest`: bridges 4-byte native-endian length-prefixed JSON messages on
 *   stdin/stdout to `daemon.sock`, auto-starting the daemon on demand and exiting 0 on stdin EOF.
 */
export async function nativeHostCommand(io: CliIo, opts: NativeHostOptions): Promise<Code> {
  if (opts.printManifest !== undefined) {
    const binary = opts.binary ?? defaultBinaryPath(io);
    const manifest = buildNativeManifest(opts.printManifest, {
      extensionId: opts.extensionId,
      binary,
    });
    io.stdout.write(`${JSON.stringify(manifest, null, 2)}\n`);
    return ExitCode.Ok;
  }

  const stdin = opts.stdin ?? process.stdin;
  const stdout = opts.stdout ?? process.stdout;
  const decoder = new NativeMessageDecoder();

  let link: ClientLink | null = null;
  let connecting: Promise<ClientLink> | null = null;
  let closed = false;
  let chain: Promise<void> = Promise.resolve();

  const writeNative = (msg: unknown): void => {
    if (closed || !stdout.writable) return;
    stdout.write(encodeNativeMessage(msg));
  };

  const ensureDaemon = async (): Promise<ClientLink> => {
    if (link) return link;
    if (!connecting) {
      connecting = openDaemon(io).then((opened) => {
        if (closed) {
          opened.close();
          return opened;
        }
        link = opened;
        opened.onMessage((msg) => {
          if (msg.type.startsWith('ext.')) {
            writeNative(msg);
          }
        });
        opened.onClose(() => {
          if (link === opened) link = null;
        });
        return opened;
      }).finally(() => {
        connecting = null;
      });
    }
    return connecting;
  };

  await new Promise<void>((resolveDone) => {
    const finish = () => {
      if (closed) return;
      closed = true;
      void chain.finally(() => {
        link?.close();
        link = null;
        resolveDone();
      });
    };

    stdin.on('data', (chunk: Buffer | string) => {
      const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
      let messages: unknown[];
      try {
        messages = decoder.push(buf);
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        writeNative({ type: 'ext.error', message: `invalid native message frame: ${message}` });
        finish();
        return;
      }
      if (messages.length === 0) return;
      chain = chain.then(async () => {
        if (closed) return;
        let daemonLink: ClientLink;
        try {
          daemonLink = await ensureDaemon();
        } catch (err: unknown) {
          const message = err instanceof Error ? err.message : String(err);
          writeNative({ type: 'ext.error', message });
          return;
        }
        if (closed) return;
        for (const msg of messages) {
          if (msg && typeof msg === 'object' && typeof (msg as { type?: unknown }).type === 'string') {
            daemonLink.send(msg as ClientMessage);
          }
        }
      });
    });

    stdin.once('end', finish);
    stdin.once('close', finish);
    stdin.once('error', finish);
    stdin.resume();
  });

  return ExitCode.Ok;
}
