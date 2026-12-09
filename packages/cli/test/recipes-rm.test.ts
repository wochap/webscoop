import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { CooldownStore, cooldownsPath } from '../src/cooldown';
import { main } from '../src/main';
import { resolvePaths } from '../src/paths';
import { FsStorage } from '../src/storage';
import { testIo } from './helpers';

const RECIPE = (name: string) =>
  JSON.stringify({
    schemaVersion: 3,
    name,
    url: `https://example.com/${name}`,
    fields: [{ name: 'title', type: 'text', scope: 'page', selectors: [{ strategy: 'css', value: 'h1', stability: 'medium' }] }],
    steps: [{ kind: 'extract', table: 'items' }],
  });

let dir: string | undefined;

async function tempDir(): Promise<string> {
  dir = await mkdtemp(join(tmpdir(), 'webscoop-recipes-rm-'));
  return dir;
}

afterEach(async () => {
  if (dir) {
    await rm(dir, { recursive: true, force: true });
    dir = undefined;
  }
});

async function seedRecipe(home: string, name: string): Promise<string> {
  const paths = resolvePaths({ XDG_CONFIG_HOME: join(home, 'config'), XDG_STATE_HOME: join(home, 'state') }, home);
  await mkdir(paths.recipesDir, { recursive: true });
  const file = join(paths.recipesDir, `${name}.json`);
  await writeFile(file, RECIPE(name));
  return file;
}

describe('FsStorage.delete', () => {
  it('deletes a recipe by name and throws CliError when missing', async () => {
    const root = await tempDir();
    const recipesDir = join(root, 'recipes');
    await mkdir(recipesDir, { recursive: true });
    const file = join(recipesDir, 'alpha.json');
    await writeFile(file, RECIPE('alpha'));

    const storage = new FsStorage(recipesDir, root);
    await storage.delete('alpha');
    expect(existsSync(file)).toBe(false);

    await expect(storage.delete('alpha')).rejects.toThrow(/no recipe named "alpha"/);
    await expect(storage.delete(join(root, 'nope.json'))).rejects.toThrow(/recipe file not found/);
  });
});

describe('webscoop recipes rm / remove', () => {
  it('deletes a recipe with --force and clears its cooldown entry', async () => {
    const home = await tempDir();
    const file = await seedRecipe(home, 'alpha');
    const env = { XDG_CONFIG_HOME: join(home, 'config'), XDG_STATE_HOME: join(home, 'state') };
    const cooldowns = new CooldownStore(cooldownsPath(env, home));
    cooldowns.goCold('alpha', { kind: 'login', page: 1, url: 'https://example.com/alpha' }, { baseMs: 60_000, maxMs: 300_000 }, 1000);
    expect(cooldowns.cold('alpha', 1000)).not.toBeNull();

    const io = testIo({ homedir: home, env });
    const code = await main(['recipes', 'rm', 'alpha', '--force'], io);
    expect(code).toBe(0);
    expect(io.err()).toBe('');
    expect(io.out()).toContain('removed alpha');
    expect(existsSync(file)).toBe(false);
    expect(cooldowns.cold('alpha', 1000)).toBeNull();
  });

  it('supports the remove alias with -y and --json', async () => {
    const home = await tempDir();
    const file = await seedRecipe(home, 'beta');
    const env = { XDG_CONFIG_HOME: join(home, 'config'), XDG_STATE_HOME: join(home, 'state') };

    const io = testIo({ homedir: home, env });
    const code = await main(['recipes', 'remove', 'beta', '-y', '--json'], io);
    expect(code).toBe(0);
    expect(io.err()).toBe('');
    expect(JSON.parse(io.out())).toEqual([{ name: 'beta', path: file }]);
    expect(existsSync(file)).toBe(false);
  });

  it('prompts in TTY and deletes on affirmative answer, keeps on decline', async () => {
    const home = await tempDir();
    const file = await seedRecipe(home, 'gamma');
    const env = { XDG_CONFIG_HOME: join(home, 'config'), XDG_STATE_HOME: join(home, 'state') };

    const decline = testIo({ homedir: home, env, terminal: true, answers: ['n'] });
    expect(await main(['recipes', 'rm', 'gamma'], decline)).toBe(0);
    expect(existsSync(file)).toBe(true);

    const confirm = testIo({ homedir: home, env, terminal: true, answers: ['yes'] });
    expect(await main(['recipes', 'rm', 'gamma'], confirm)).toBe(0);
    expect(existsSync(file)).toBe(false);
  });

  it('refuses non-TTY deletion without --force or -y', async () => {
    const home = await tempDir();
    const file = await seedRecipe(home, 'delta');
    const env = { XDG_CONFIG_HOME: join(home, 'config'), XDG_STATE_HOME: join(home, 'state') };

    const io = testIo({ homedir: home, env, terminal: false });
    expect(await main(['recipes', 'rm', 'delta'], io)).toBe(1);
    expect(io.err()).toContain('--force');
    expect(existsSync(file)).toBe(true);
  });

  it('fails atomically when any listed recipe is missing', async () => {
    const home = await tempDir();
    const file = await seedRecipe(home, 'alpha');
    const env = { XDG_CONFIG_HOME: join(home, 'config'), XDG_STATE_HOME: join(home, 'state') };

    const io = testIo({ homedir: home, env });
    expect(await main(['recipes', 'rm', 'alpha', 'missing', '--force'], io)).toBe(1);
    expect(io.err()).toContain('no recipe named "missing"');
    expect(existsSync(file)).toBe(true);
  });
});
