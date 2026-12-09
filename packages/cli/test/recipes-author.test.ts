import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import { main } from '../src/main';
import { testIo } from './helpers';

const VALID_RECIPE = {
  schemaVersion: 3,
  name: 'news',
  description: 'Front page headlines',
  url: 'https://example.com/news',
  fields: [
    {
      name: 'title',
      type: 'text',
      scope: 'page',
      selectors: [{ strategy: 'css', value: 'h1', stability: 'medium' }],
    },
  ],
  steps: [{ kind: 'extract', table: 'items' }],
};

const INVALID_RECIPE = {
  schemaVersion: 3,
  name: 'Bad Name',
  url: 'https://example.com/{missing_var}',
  fields: [
    {
      name: 'title',
      type: 'text',
      scope: 'page',
      selectors: [{ strategy: 'css', value: 'h1', stability: 'medium' }],
    },
  ],
  steps: [{ kind: 'extract', table: 'items' }],
};

let dir: string | undefined;

async function tempDir(): Promise<string> {
  dir = await mkdtemp(join(tmpdir(), 'webscoop-recipes-author-'));
  return dir;
}

afterEach(async () => {
  if (dir) {
    await rm(dir, { recursive: true, force: true });
    dir = undefined;
  }
});

function streamOf(text: string): PassThrough {
  const s = new PassThrough();
  s.end(text);
  return s;
}

describe('webscoop recipes subcommands', () => {
  it('lists schema, validate, and save in recipes --help', async () => {
    const io = testIo({ env: {} });
    expect(await main(['recipes', '--help'], io)).toBe(0);
    const help = io.out();
    expect(help).toContain('schema');
    expect(help).toContain('validate');
    expect(help).toContain('save');
  });

  it('prints recipe JSON Schema without a display', async () => {
    const io = testIo({ env: {} });
    const code = await main(['recipes', 'schema'], io);
    expect(code).toBe(0);
    const parsed = JSON.parse(io.out()) as { type?: string; properties?: Record<string, unknown> };
    expect(parsed.type).toBe('object');
    expect(parsed.properties).toHaveProperty('schemaVersion');
    expect(parsed.properties).toHaveProperty('flows');
    expect(parsed.properties).toHaveProperty('steps');
    expect(parsed.properties).toHaveProperty('lists');
    expect(parsed.properties).toHaveProperty('tables');
    expect(parsed.properties).toHaveProperty('captures');
  });

  it('validates a valid recipe file in text and --json modes', async () => {
    const root = await tempDir();
    const draft = join(root, 'news.json');
    await writeFile(draft, JSON.stringify(VALID_RECIPE));

    const ioJson = testIo({ cwd: root, env: {} });
    expect(await main(['recipes', 'validate', 'news.json', '--json'], ioJson)).toBe(0);
    expect(JSON.parse(ioJson.out())).toEqual({ ok: true, name: 'news' });

    const ioText = testIo({ cwd: root, env: {} });
    expect(await main(['recipes', 'validate', draft], ioText)).toBe(0);
    expect(ioText.out()).toContain('news');
  });

  it('validates a recipe from stdin with -', async () => {
    const io = testIo({ env: {}, stdin: streamOf(JSON.stringify(VALID_RECIPE)) });
    expect(await main(['recipes', 'validate', '-', '--json'], io)).toBe(0);
    expect(JSON.parse(io.out())).toEqual({ ok: true, name: 'news' });
  });

  it('reports validation errors for an invalid recipe file in text and --json modes', async () => {
    const root = await tempDir();
    const broken = join(root, 'broken.json');
    await writeFile(broken, JSON.stringify(INVALID_RECIPE));

    const ioJson = testIo({ cwd: root, env: {} });
    expect(await main(['recipes', 'validate', broken, '--json'], ioJson)).toBe(1);
    const parsed = JSON.parse(ioJson.out()) as { ok: boolean; errors: { path: string; message: string }[] };
    expect(parsed.ok).toBe(false);
    expect(parsed.errors.length).toBeGreaterThanOrEqual(2);
    expect(parsed.errors.some((e) => e.path === '$.name')).toBe(true);
    expect(parsed.errors.some((e) => e.path === '$.url' && e.message.includes('missing_var'))).toBe(true);

    const ioText = testIo({ cwd: root, env: {} });
    expect(await main(['recipes', 'validate', broken], ioText)).toBe(1);
    expect(ioText.err()).toContain('$.name');
    expect(ioText.err()).toContain('missing_var');
  });

  it('saves a valid recipe to the recipes directory and preserves recipes listing', async () => {
    const root = await tempDir();
    const xdgData = join(root, 'data');
    const draft = join(root, 'draft.json');
    await writeFile(draft, JSON.stringify(VALID_RECIPE));

    const ioSave = testIo({ cwd: root, env: { XDG_DATA_HOME: xdgData } });
    expect(await main(['recipes', 'save', draft, '--json'], ioSave)).toBe(0);
    const saved = JSON.parse(ioSave.out()) as { name: string; path: string };
    expect(saved.name).toBe('news');
    expect(saved.path).toBe(join(xdgData, 'webscoop', 'recipes', 'news.json'));
    expect(existsSync(saved.path)).toBe(true);
    const onDisk = JSON.parse(await readFile(saved.path, 'utf8'));
    expect(onDisk.name).toBe('news');
    expect(onDisk.flows).toBeUndefined();

    const ioList = testIo({ cwd: root, env: { XDG_DATA_HOME: xdgData } });
    expect(await main(['recipes', '--json'], ioList)).toBe(0);
    const listed = JSON.parse(ioList.out()) as { name: string; path: string }[];
    expect(listed).toHaveLength(1);
    expect(listed[0]?.name).toBe('news');
    expect(listed[0]?.path).toBe(saved.path);

    const ioListText = testIo({ cwd: root, env: { XDG_DATA_HOME: xdgData } });
    expect(await main(['recipes'], ioListText)).toBe(0);
    expect(ioListText.out()).toContain('news');
  });

  it('saves a valid recipe from stdin with -', async () => {
    const root = await tempDir();
    const xdgData = join(root, 'data');
    const io = testIo({ cwd: root, env: { XDG_DATA_HOME: xdgData }, stdin: streamOf(JSON.stringify(VALID_RECIPE)) });
    expect(await main(['recipes', 'save', '-'], io)).toBe(0);
    const expectedPath = join(xdgData, 'webscoop', 'recipes', 'news.json');
    expect(io.out().trim()).toBe(expectedPath);
    expect(existsSync(expectedPath)).toBe(true);
  });

  it('rejects saving an invalid recipe without writing to the recipes directory', async () => {
    const root = await tempDir();
    const xdgData = join(root, 'data');
    const broken = join(root, 'broken.json');
    await writeFile(broken, JSON.stringify(INVALID_RECIPE));

    const io = testIo({ cwd: root, env: { XDG_DATA_HOME: xdgData } });
    expect(await main(['recipes', 'save', broken], io)).toBe(1);
    expect(io.err()).toContain('missing_var');
    expect(existsSync(join(xdgData, 'webscoop', 'recipes'))).toBe(false);
  });
});
