import { mkdir, readFile, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { saveRecipe, loadRecipe, type RecipeInput } from '@webscoop/core';
import { FakeBrowser, h } from '@webscoop/core/testing';
import { describe, expect, it } from 'vitest';
import { ExitCode, main } from '../src';
import { tempDir, testIo } from './helpers';
import { CooldownStore } from '../src/cooldown';
import { doctorCommand } from '../src/commands/doctor';

const DISPLAY = { WAYLAND_DISPLAY: 'wayland-1' };
const PAGE = 'https://shop.test/c/shoes';

function recipe(overrides: Partial<RecipeInput> = {}): RecipeInput {
  return {
    schemaVersion: 3, steps: [{ kind: 'extract', table: 'items' }],
    name: 'shop',
    url: 'https://shop.test/c/{category}',
    vars: [{ name: 'category', type: 'string', default: 'shoes' }],
    item: { selectors: [{ strategy: 'testid', value: 'card', stability: 'stable' }] },
    fields: [
      { name: 'title', type: 'text', scope: 'item', selectors: [{ strategy: 'css', value: 'h2', stability: 'medium' }] },
      { name: 'price', type: 'number', scope: 'item', selectors: [{ strategy: 'css', value: '.price', stability: 'medium' }] },
      { name: 'link', type: 'url', scope: 'item', selectors: [{ strategy: 'css', value: 'a', stability: 'medium' }] },
    ],
    ...overrides,
  };
}

function shopPage(n: number, withPrice: (i: number) => boolean = () => true) {
  return h(
    'html',
    {},
    h(
      'body',
      {},
      Array.from({ length: n }, (_, i) =>
        h('div', { 'data-testid': 'card' }, h('h2', {}, ` Shoe  ${i} `), withPrice(i) && h('span', { class: 'price' }, `$1,${i}00.00`), h('a', { href: `/p/${i}` }, 'x')),
      ),
    ),
  );
}

async function home(recipes: RecipeInput[] = [recipe()]) {
  const dir = await tempDir();
  await mkdir(join(dir, 'recipes'), { recursive: true });
  for (const r of recipes) await writeFile(join(dir, 'recipes', `${r.name}.json`), saveRecipe(loadRecipe(r)));
  return dir;
}

describe('webscoop --llm', () => {
  const withLlms = async () => {
    const dir = await home();
    await writeFile(join(dir, 'config.json'), JSON.stringify({ llms: { fast: { endpoint: 'http://fast.test/v1', model: 'm' } } }));
    return dir;
  };

  it('accepts a defined entry', async () => {
    const dir = await withLlms();
    const io = testIo({ env: { ...DISPLAY, WEBSCOOP_HOME: dir }, browser: new FakeBrowser({ [PAGE]: shopPage(1) }) });
    expect(await main(['run', 'shop', '--llm', 'fast'], io)).toBe(ExitCode.Ok);
  });

  it('exits 1 before launching a browser for an unknown entry', async () => {
    const dir = await withLlms();
    const browser = new FakeBrowser({ [PAGE]: shopPage(1) });
    for (const command of ['run', 'test']) {
      const io = testIo({ env: { ...DISPLAY, WEBSCOOP_HOME: dir }, browser });
      expect(await main([command, 'shop', '--llm', 'nope'], io)).toBe(ExitCode.Error);
      expect(io.err()).toContain('unknown LLM entry "nope"; defined: default, fast');
    }
    expect(browser.visited).toEqual([]);
  });

  it('rejects --llm with --no-llm as a usage error', async () => {
    const dir = await withLlms();
    const io = testIo({ env: { ...DISPLAY, WEBSCOOP_HOME: dir }, browser: new FakeBrowser({ [PAGE]: shopPage(1) }) });
    expect(await main(['run', 'shop', '--llm', 'fast', '--no-llm'], io)).toBe(ExitCode.Error);
    expect(io.err()).toContain('--llm <name> cannot be used with option --no-llm');
  });
});

describe('webscoop run', () => {
  it('prints a JSON array on stdout and logs on stderr', async () => {
    const dir = await home();
    const io = testIo({ env: { ...DISPLAY, WEBSCOOP_HOME: dir }, browser: new FakeBrowser({ [PAGE]: shopPage(3) }) });
    expect(await main(['run', 'shop'], io)).toBe(ExitCode.Ok);
    const rows = JSON.parse(io.out());
    expect(rows).toEqual([
      { _page: 1, _index: 0, title: 'Shoe 0', price: 1000, link: 'https://shop.test/p/0' },
      { _page: 1, _index: 1, title: 'Shoe 1', price: 1100, link: 'https://shop.test/p/1' },
      { _page: 1, _index: 2, title: 'Shoe 2', price: 1200, link: 'https://shop.test/p/2' },
    ]);
    expect(io.err()).toMatch(/3 rows from 1 page in \d+\.\d+s \(shop\)\n$/);
  });

  it('refuses a cold recipe with exit 2 and runs it with --ignore-cooldown', async () => {
    const dir = await home();
    new CooldownStore(join(dir, 'cooldowns.json')).goCold('shop', { kind: 'captcha', page: 1, url: PAGE }, { baseMs: 60_000, maxMs: 60_000 }, Date.now());
    const browser = new FakeBrowser({ [PAGE]: shopPage(1) });
    const refused = testIo({ env: { ...DISPLAY, WEBSCOOP_HOME: dir }, browser });
    expect(await main(['run', 'shop', '--jsonl'], refused)).toBe(ExitCode.Paused);
    expect(refused.out()).toBe('');
    expect(refused.err()).toContain('shop is cold until');
    const test = testIo({ env: { ...DISPLAY, WEBSCOOP_HOME: dir }, browser });
    expect(await main(['test', 'shop', '--json'], test)).toBe(ExitCode.Paused);
    expect(JSON.parse(test.out())).toEqual([]);
    expect(browser.visited).toEqual([]);
    const io = testIo({ env: { ...DISPLAY, WEBSCOOP_HOME: dir }, browser });
    expect(await main(['run', 'shop', '--ignore-cooldown'], io)).toBe(ExitCode.Ok);
    expect(JSON.parse(io.out())).toHaveLength(1);
    expect(browser.visited).toEqual([PAGE]);
  });

  it('streams JSONL', async () => {
    const dir = await home();
    const io = testIo({ env: { ...DISPLAY, WEBSCOOP_HOME: dir }, browser: new FakeBrowser({ [PAGE]: shopPage(4) }) });
    expect(await main(['run', 'shop', '--jsonl'], io)).toBe(ExitCode.Ok);
    const lines = io.out().trimEnd().split('\n');
    expect(lines).toHaveLength(4);
    expect(JSON.parse(lines[3]!)).toMatchObject({ _index: 3, title: 'Shoe 3' });
  });

  it('writes to --out instead of stdout', async () => {
    const dir = await home();
    const io = testIo({
      env: { ...DISPLAY, WEBSCOOP_HOME: dir },
      cwd: dir,
      browser: new FakeBrowser({ [PAGE]: shopPage(2) }),
    });
    expect(await main(['run', 'shop', '--out', 'out/rows.json'], io)).toBe(ExitCode.Ok);
    expect(io.out()).toBe('');
    expect(JSON.parse(await readFile(join(dir, 'out/rows.json'), 'utf8'))).toHaveLength(2);
  });

  it('substitutes --var values with URL encoding', async () => {
    const dir = await home();
    const browser = new FakeBrowser({ 'https://shop.test/c/running%20shoes': shopPage(1) });
    const io = testIo({ env: { ...DISPLAY, WEBSCOOP_HOME: dir }, browser });
    expect(await main(['run', 'shop', '--var', 'category=running shoes'], io)).toBe(ExitCode.Ok);
    expect(browser.visited).toEqual(['https://shop.test/c/running%20shoes']);
  });

  it('warns about an encoded --var value used in the URL and still runs', async () => {
    const dir = await home();
    const browser = new FakeBrowser({ 'https://shop.test/c/red%2520shoes': shopPage(1) });
    const io = testIo({ env: { ...DISPLAY, WEBSCOOP_HOME: dir }, browser });
    expect(await main(['run', 'shop', '--var', 'category=red%20shoes'], io)).toBe(ExitCode.Ok);
    expect(io.err()).toContain('warning: --var category="red%20shoes" is URL-encoded again ("%" becomes "%25"); pass the decoded text "red shoes"');
    const test = testIo({ env: { ...DISPLAY, WEBSCOOP_HOME: dir }, browser: new FakeBrowser({ 'https://shop.test/c/top%2Bllms': shopPage(1) }) });
    expect(await main(['test', 'shop', '--var', 'category=top+llms'], test)).toBe(ExitCode.Ok);
    expect(test.err()).toContain('warning: --var category="top+llms" is URL-encoded, so "+" stays a literal plus; for a space pass "top llms"');
  });

  it('exits 1 naming a variable with no value', async () => {
    const dir = await home([recipe({ vars: [{ name: 'category', type: 'string' }] })]);
    const io = testIo({ env: { ...DISPLAY, WEBSCOOP_HOME: dir } });
    expect(await main(['run', 'shop'], io)).toBe(ExitCode.Error);
    expect(io.err()).toContain('category');
    expect(io.browserCreated()).toBe(0);
  });

  it('takes variable values from --var-file, --var-command, and config bindings, the command line first', async () => {
    const dir = await home([recipe({ vars: [{ name: 'category', type: 'string' }] })]);
    await writeFile(join(dir, 'cat.txt'), 'boots\n');
    await writeFile(join(dir, 'config.json'), JSON.stringify({ vars: { shop: { category: { file: 'missing.txt' } } } }));
    const cases: [string[], string][] = [
      [['--var-file', `category=${join(dir, 'cat.txt')}`], 'boots'],
      [['--var-command', 'category=printf "  hats \\n"'], 'hats'],
      [['--var', 'category=socks'], 'socks'],
    ];
    for (const [flags, value] of cases) {
      const browser = new FakeBrowser({ [`https://shop.test/c/${value}`]: shopPage(1) });
      const io = testIo({ env: { ...DISPLAY, WEBSCOOP_HOME: dir }, cwd: dir, browser });
      expect(await main(['run', 'shop', ...flags], io)).toBe(ExitCode.Ok);
      expect(browser.visited).toEqual([`https://shop.test/c/${value}`]);
    }
    await writeFile(join(dir, 'config.json'), JSON.stringify({ vars: { shop: { category: { command: 'echo sandals' } } } }));
    const browser = new FakeBrowser({ 'https://shop.test/c/sandals': shopPage(1) });
    const io = testIo({ env: { ...DISPLAY, WEBSCOOP_HOME: dir }, browser });
    expect(await main(['run', 'shop'], io)).toBe(ExitCode.Ok);
    expect(browser.visited).toEqual(['https://shop.test/c/sandals']);
  });

  it('exits 1 naming the variable and source when a command fails, without its output and before the browser', async () => {
    const dir = await home([recipe({ vars: [{ name: 'category', type: 'string' }] })]);
    await writeFile(join(dir, 'config.json'), JSON.stringify({ vars: { shop: { category: { command: 'echo hunter2; echo oops >&2; exit 1' } } } }));
    const io = testIo({ env: { ...DISPLAY, WEBSCOOP_HOME: dir } });
    expect(await main(['run', 'shop'], io)).toBe(ExitCode.Error);
    expect(io.err()).toContain('variable "category": the config command source failed: exit status 1');
    expect(io.err()).not.toContain('hunter2');
    expect(io.err()).not.toContain('oops');
    expect(io.browserCreated()).toBe(0);
  });

  it('exits 1 when one variable has two command line sources', async () => {
    const dir = await home();
    const io = testIo({ env: { ...DISPLAY, WEBSCOOP_HOME: dir } });
    expect(await main(['run', 'shop', '--var', 'category=a', '--var-command', 'category=echo b'], io)).toBe(ExitCode.Error);
    expect(io.err()).toContain('variable "category" is given more than once');
    expect(io.browserCreated()).toBe(0);
  });

  it('exits 1 without a display before any browser code runs', async () => {
    const dir = await home();
    const io = testIo({ env: { WEBSCOOP_HOME: dir } });
    expect(await main(['run', 'shop'], io)).toBe(ExitCode.Error);
    expect(io.err()).toContain('display is required');
    expect(io.browserCreated()).toBe(0);
  });

  it('exits 1 and prints every error for an invalid recipe', async () => {
    const dir = await tempDir();
    const file = join(dir, 'bad.json');
    const bad = recipe({ vars: [] }) as unknown as { fields: { type: string }[] };
    bad.fields[0]!.type = 'money';
    await writeFile(file, JSON.stringify(bad));
    const io = testIo({ env: { ...DISPLAY, WEBSCOOP_HOME: dir }, cwd: dir });
    expect(await main(['run', './bad.json'], io)).toBe(ExitCode.Error);
    expect(io.err()).toContain('$.url');
    expect(io.err()).toContain('$.fields[0].type');
    expect(io.out()).toBe('');
  });

  it('runs a recipe by path without consulting the recipes directory', async () => {
    const dir = await tempDir();
    await writeFile(join(dir, 'my.json'), saveRecipe(loadRecipe(recipe({ name: 'mine' }))));
    const io = testIo({
      env: { ...DISPLAY, WEBSCOOP_HOME: join(dir, 'home') },
      cwd: dir,
      browser: new FakeBrowser({ [PAGE]: shopPage(1) }),
    });
    expect(await main(['run', './my.json'], io)).toBe(ExitCode.Ok);
    expect(JSON.parse(io.out())).toHaveLength(1);
  });

  it('exits 1 for an unknown recipe name', async () => {
    const dir = await home();
    const io = testIo({ env: { ...DISPLAY, WEBSCOOP_HOME: dir } });
    expect(await main(['run', 'nope'], io)).toBe(ExitCode.Error);
    expect(io.err()).toContain('no recipe named "nope"');
  });

  it('overrides the recipe URL with --url without requiring URL template variables', async () => {
    const dir = await home([
      recipe({
        url: 'https://shop.test/item/{id}',
        vars: [{ name: 'id', type: 'string' }],
      }),
    ]);
    const overrideUrl = 'https://shop.test/item/custom-42';

    const missingVar = testIo({
      env: { ...DISPLAY, WEBSCOOP_HOME: dir },
      browser: new FakeBrowser({ [overrideUrl]: shopPage(2) }),
    });
    expect(await main(['run', 'shop'], missingVar)).toBe(ExitCode.Error);
    expect(missingVar.err()).toContain('id');

    const withUrl = testIo({
      env: { ...DISPLAY, WEBSCOOP_HOME: dir },
      browser: new FakeBrowser({ [overrideUrl]: shopPage(2) }),
    });
    expect(await main(['run', 'shop', '--url', overrideUrl], withUrl)).toBe(ExitCode.Ok);
    expect(JSON.parse(withUrl.out())).toHaveLength(2);

    const badUrl = testIo({
      env: { ...DISPLAY, WEBSCOOP_HOME: dir },
      browser: new FakeBrowser({ [overrideUrl]: shopPage(2) }),
    });
    expect(await main(['run', 'shop', '--url', 'not-a-url'], badUrl)).toBe(ExitCode.Error);
    expect(badUrl.err()).toContain('invalid --url');
  });

  it('exits 3 with no stdout when a required field is missing everywhere', async () => {
    const dir = await home();
    const io = testIo({
      env: { ...DISPLAY, WEBSCOOP_HOME: dir },
      browser: new FakeBrowser({ [PAGE]: shopPage(3, () => false) }),
    });
    expect(await main(['run', 'shop', '--jsonl'], io)).toBe(ExitCode.Unresolved);
    expect(io.out()).toBe('');
    expect(io.err()).toContain('price');
  });

  it('warns and exits 0 when a required field is missing on some rows', async () => {
    const dir = await home();
    const io = testIo({
      env: { ...DISPLAY, WEBSCOOP_HOME: dir },
      browser: new FakeBrowser({ [PAGE]: shopPage(3, (i) => i !== 1) }),
    });
    expect(await main(['run', 'shop'], io)).toBe(ExitCode.Ok);
    const rows = JSON.parse(io.out());
    expect(rows).toHaveLength(2);
    expect(rows.every((row: { price: unknown }) => row.price !== null)).toBe(true);
    expect(io.err()).toMatch(/warning: dropped 1 row on page 1: .*price.*row 1/);
    expect(io.err()).toContain('1 row dropped for missing fields');
  });

  it('prints the full report with --report', async () => {
    const dir = await home();
    const io = testIo({ env: { ...DISPLAY, WEBSCOOP_HOME: dir }, browser: new FakeBrowser({ [PAGE]: shopPage(2) }) });
    expect(await main(['run', 'shop', '--report'], io)).toBe(ExitCode.Ok);
    expect(io.err()).toContain('"rowCount": 2');
    expect(io.err()).toContain('"candidateIndex": 0');
  });

  it('prints only the rows with --quiet on a clean run', async () => {
    const dir = await home();
    const normal = testIo({ env: { ...DISPLAY, WEBSCOOP_HOME: dir }, browser: new FakeBrowser({ [PAGE]: shopPage(3) }) });
    expect(await main(['run', 'shop'], normal)).toBe(ExitCode.Ok);
    const quiet = testIo({ env: { ...DISPLAY, WEBSCOOP_HOME: dir }, browser: new FakeBrowser({ [PAGE]: shopPage(3) }) });
    expect(await main(['run', 'shop', '--quiet'], quiet)).toBe(ExitCode.Ok);
    expect(quiet.err()).toBe('');
    expect(quiet.out()).toBe(normal.out());
  });

  it('treats -q like --quiet', async () => {
    const dir = await home();
    const io = testIo({ env: { ...DISPLAY, WEBSCOOP_HOME: dir }, browser: new FakeBrowser({ [PAGE]: shopPage(2) }) });
    expect(await main(['run', 'shop', '-q'], io)).toBe(ExitCode.Ok);
    expect(io.err()).toBe('');
    expect(JSON.parse(io.out())).toHaveLength(2);
  });

  it('still logs a failure with --quiet and exits 3', async () => {
    const dir = await home();
    const io = testIo({ env: { ...DISPLAY, WEBSCOOP_HOME: dir }, browser: new FakeBrowser({ [PAGE]: shopPage(3, () => false) }) });
    expect(await main(['run', 'shop', '--quiet'], io)).toBe(ExitCode.Unresolved);
    expect(io.err()).toMatch(/run failed \(.*\).*price/s);
    expect(io.err()).not.toContain('running shop');
  });

  it('mutes dropped-row warnings and partial fields with --quiet', async () => {
    const dir = await home();
    const browser = () => new FakeBrowser({ [PAGE]: shopPage(3, (i) => i !== 1) });
    const normal = testIo({ env: { ...DISPLAY, WEBSCOOP_HOME: dir }, browser: browser() });
    expect(await main(['run', 'shop', '--no-save'], normal)).toBe(ExitCode.Ok);
    expect(normal.err()).toMatch(/warning: dropped 1 row on page 1: .*price.*row 1/);
    expect(normal.err()).toMatch(/field price: partial/);
    const io = testIo({ env: { ...DISPLAY, WEBSCOOP_HOME: dir }, browser: browser() });
    expect(await main(['run', 'shop', '--quiet'], io)).toBe(ExitCode.Ok);
    expect(io.err()).toBe('');
    expect(JSON.parse(io.out())).toHaveLength(2);
  });

  it('still logs guard lines with --quiet', async () => {
    const dir = await home();
    const login = 'https://shop.test/login?next=%2Fc%2Fshoes';
    const form = () => h('html', {}, h('body', {}, h('form', {}, h('input', { name: 'username' }), h('input', { type: 'password', name: 'password' }), h('button', {}, 'Sign in'))));
    const io = testIo({ env: { ...DISPLAY, WEBSCOOP_HOME: dir }, browser: new FakeBrowser({ [PAGE]: { dom: form(), redirect: login }, [login]: form() }) });
    expect(await main(['run', 'shop', '--quiet', '--guard-timeout', '0'], io)).toBe(ExitCode.Paused);
    expect(io.err()).toContain('guard login on page 1');
    expect(io.err()).toContain('waiting for you in the browser window');
    expect(io.err()).toContain('run paused and gave up waiting');
    expect(io.err()).not.toContain('page 1 loaded');
  });

  it('prints the report with --quiet --report and no informational lines', async () => {
    const dir = await home();
    const io = testIo({ env: { ...DISPLAY, WEBSCOOP_HOME: dir }, browser: new FakeBrowser({ [PAGE]: shopPage(2) }) });
    expect(await main(['run', 'shop', '--quiet', '--report'], io)).toBe(ExitCode.Ok);
    expect(io.err()).toContain('"rowCount": 2');
    expect(io.err()).not.toContain('webscoop:');
  });

  it('rejects --quiet on test', async () => {
    const dir = await home();
    const io = testIo({ env: { ...DISPLAY, WEBSCOOP_HOME: dir }, browser: new FakeBrowser({ [PAGE]: shopPage(1) }) });
    expect(await main(['test', 'shop', '--quiet'], io)).toBe(ExitCode.Error);
    expect(io.err()).toContain("unknown option '--quiet'");
    expect(io.browserCreated()).toBe(0);
  });

  it('waits in the queue while another process holds the profile, and gives up after --queue-timeout', async () => {
    const dir = await home();
    await mkdir(join(dir, 'profiles', 'shop'), { recursive: true });
    await writeFile(join(dir, 'profiles', 'shop', '.webscoop.lock'), `${process.ppid}\n`);
    const io = testIo({ env: { ...DISPLAY, WEBSCOOP_HOME: dir }, browser: new FakeBrowser({ [PAGE]: shopPage(1) }) });
    expect(await main(['run', 'shop', '--queue-timeout', '300'], io)).toBe(ExitCode.Error);
    expect(io.err()).toContain('gave up after 300 ms waiting for profile "shop" (0 jobs ahead, waiting for its browser)');
    expect(io.browserCreated()).toBe(0);
  });

  it('no longer accepts --lock-timeout on run and test', async () => {
    const dir = await home();
    for (const command of ['run', 'test']) {
      const io = testIo({ env: { ...DISPLAY, WEBSCOOP_HOME: dir } });
      expect(await main([command, 'shop', '--lock-timeout', '100'], io)).toBe(ExitCode.Error);
      expect(io.err()).toContain("unknown option '--lock-timeout'");
    }
  });

  it('closes the browser, releases the lock, and exits 1 on interrupt', async () => {
    const dir = await home();
    const browser = new FakeBrowser({ [PAGE]: { dom: shopPage(1), delayMs: 0 } });
    const io = testIo({ env: { ...DISPLAY, WEBSCOOP_HOME: dir }, browser });
    const originalOpen = browser.open.bind(browser);
    browser.open = async (profileDir) => {
      const session = await originalOpen(profileDir);
      io.interrupt();
      return session;
    };
    expect(await main(['run', 'shop'], io)).toBe(ExitCode.Error);
    expect(io.err()).toContain('interrupted');
    expect(browser.openSessions).toBe(0);
    const { existsSync } = await import('node:fs');
    expect(existsSync(join(dir, 'profiles', 'shop', '.webscoop.lock'))).toBe(false);
  });
});

describe('profile resolution in run', () => {
  async function runWith(profiles: unknown, recipes: RecipeInput[], args: string[] = [], page = PAGE) {
    const dir = await home(recipes);
    if (profiles) await writeFile(join(dir, 'config.json'), JSON.stringify({ profiles }));
    const io = testIo({ env: { ...DISPLAY, WEBSCOOP_HOME: dir }, browser: new FakeBrowser({ [page]: shopPage(1) }) });
    expect(await main(['run', recipes[0]!.name, ...args], io)).toBe(ExitCode.Ok);
    return io.err();
  }

  it('keeps the recipe name without profile config', async () => {
    expect(await runWith(undefined, [recipe()])).toContain('on profile "shop" (recipe name)');
  });

  it('uses the config default when no rule matches', async () => {
    expect(await runWith({ default: 'main', rules: [{ host: 'acme\\.com$', profile: 'acme' }] }, [recipe()])).toContain('on profile "main" (config default)');
  });

  it('uses a matching host rule', async () => {
    expect(await runWith({ rules: [{ name: '^nope$', profile: 'x' }, { host: '(^|\\.)shop\\.test$', profile: 'shops' }] }, [recipe()])).toContain('on profile "shops" (config rule 2)');
  });

  it('prefers the recipe pin over a rule, and the flag over the pin', async () => {
    const rules = { rules: [{ host: 'shop\\.test$', profile: 'shops' }] };
    expect(await runWith(rules, [recipe({ browser: { profile: 'personal' } })])).toContain('on profile "personal" (recipe)');
    expect(await runWith(rules, [recipe({ browser: { profile: 'personal' } })], ['--profile', 'scratch'])).toContain('on profile "scratch" (flag)');
  });

  it('matches the host filled from --var', async () => {
    const r = recipe({ url: 'https://{site}/c/shoes', vars: [{ name: 'site', type: 'string' }] });
    const err = await runWith({ rules: [{ host: 'acme\\.com$', profile: 'acme' }] }, [r], ['--var', 'site=shop.acme.com'], 'https://shop.acme.com/c/shoes');
    expect(err).toContain('on profile "acme" (config rule 1)');
  });
});

describe('webscoop recipes', () => {
  it('prints nothing for an empty directory', async () => {
    const dir = await tempDir();
    const io = testIo({ env: { WEBSCOOP_HOME: dir } });
    expect(await main(['recipes'], io)).toBe(ExitCode.Ok);
    expect(io.out()).toBe('');
    const json = testIo({ env: { WEBSCOOP_HOME: dir } });
    expect(await main(['recipes', '--json'], json)).toBe(ExitCode.Ok);
    expect(json.out()).toBe('');
  });

  it('lists two recipes as a table and as JSON', async () => {
    const dir = await home([recipe(), recipe({ name: 'books', url: 'https://books.test/', vars: [] , item: undefined, fields: [{ name: 'h', type: 'text', scope: 'page', selectors: [{ strategy: 'css', value: 'h1', stability: 'medium' }] }] })]);
    const when = new Date('2026-01-02T03:04:05Z');
    await utimes(join(dir, 'recipes', 'books.json'), when, when);
    const io = testIo({ env: { WEBSCOOP_HOME: dir } });
    expect(await main(['recipes'], io)).toBe(ExitCode.Ok);
    const lines = io.out().trimEnd().split('\n');
    expect(lines).toHaveLength(3);
    expect(lines[0]).toMatch(/^NAME\s+TAGS\s+FIELDS\s+MODIFIED\s+DESCRIPTION\s+URL$/);
    expect(lines[1]).toMatch(/^books\s+1\s+2026-01-02T03:04:05Z\s+https:\/\/books\.test\/$/);
    expect(lines[2]).toMatch(/^shop\s+3\s+/);

    const json = testIo({ env: { WEBSCOOP_HOME: dir } });
    expect(await main(['recipes', '--json'], json)).toBe(ExitCode.Ok);
    const list = JSON.parse(json.out());
    expect(list.map((r: { name: string }) => r.name)).toEqual(['books', 'shop']);
    expect(list[0]).toMatchObject({ url: 'https://books.test/', fields: 1, modified: '2026-01-02T03:04:05.000Z' });
    expect(list[1].tables).toEqual([{ name: 'items', fields: [{ name: 'title', type: 'text' }, { name: 'price', type: 'number' }, { name: 'link', type: 'url' }] }]);
    expect(list[1].vars).toEqual([{ name: 'category', default: 'shoes' }]);
    expect('description' in list[1]).toBe(false);
  });

  it('shows the description: first line in the listing, full catalog in JSON', async () => {
    const { item: _item, fields: _fields, ...rest } = recipe();
    const bing: RecipeInput = {
      ...rest,
      name: 'bing-search',
      description: 'Bing web search results for a query\nOne row per organic result',
      url: 'https://bing.com/search?q={query}',
      vars: [{ name: 'query', type: 'string', description: 'search terms' }],
      steps: [{ kind: 'extract', table: 'results' }],
      tables: [
        {
          name: 'results',
          fields: [
            { name: 'title', type: 'text', selectors: [{ strategy: 'css', value: 'h2', stability: 'medium' }] },
            { name: 'link', type: 'url', selectors: [{ strategy: 'css', value: 'a', stability: 'medium' }] },
          ],
        },
      ],
    };
    const long = recipe({ name: 'long', description: 'x'.repeat(80) });
    const dir = await home([bing, long]);
    const io = testIo({ env: { WEBSCOOP_HOME: dir } });
    expect(await main(['recipes'], io)).toBe(ExitCode.Ok);
    const lines = io.out().trimEnd().split('\n');
    expect(lines[1]).toMatch(/\sBing web search results for a query\s+https:\/\/bing\.com/);
    expect(lines[2]).toContain(`${'x'.repeat(59)}…`);
    expect(lines[2]).not.toContain('x'.repeat(60));

    const json = testIo({ env: { WEBSCOOP_HOME: dir } });
    expect(await main(['recipes', '--json'], json)).toBe(ExitCode.Ok);
    const entry = JSON.parse(json.out())[0];
    expect(entry).toMatchObject({ name: 'bing-search', description: 'Bing web search results for a query\nOne row per organic result' });
    expect(entry.vars).toEqual([{ name: 'query', description: 'search terms' }]);
    expect(entry.tables).toEqual([{ name: 'results', fields: [{ name: 'title', type: 'text' }, { name: 'link', type: 'url' }] }]);
  });

  it('shows tags in table and JSON, filters with --tag using OR semantics, and rejects invalid --tag', async () => {
    const dir = await home([
      recipe({ name: 'bing-search', tags: ['websearch', 'en'] }),
      recipe({ name: 'indeed', tags: ['job-listing'] }),
      recipe({ name: 'news' }),
    ]);

    const tableIo = testIo({ env: { WEBSCOOP_HOME: dir } });
    expect(await main(['recipes'], tableIo)).toBe(ExitCode.Ok);
    const lines = tableIo.out().trimEnd().split('\n');
    expect(lines[0]).toMatch(/^NAME\s+TAGS\s+FIELDS\s+MODIFIED\s+DESCRIPTION\s+URL$/);
    expect(lines[1]).toMatch(/^bing-search\s+websearch, en\s+/);
    expect(lines[2]).toMatch(/^indeed\s+job-listing\s+/);

    const jsonAll = testIo({ env: { WEBSCOOP_HOME: dir } });
    expect(await main(['recipes', '--json'], jsonAll)).toBe(ExitCode.Ok);
    const all = JSON.parse(jsonAll.out());
    expect(all.find((r: { name: string }) => r.name === 'bing-search').tags).toEqual(['websearch', 'en']);
    expect('tags' in all.find((r: { name: string }) => r.name === 'news')).toBe(false);

    const filtered = testIo({ env: { WEBSCOOP_HOME: dir } });
    expect(await main(['recipes', '--tag', 'websearch', '--tag', 'job-listing', '--json'], filtered)).toBe(ExitCode.Ok);
    expect(JSON.parse(filtered.out()).map((r: { name: string }) => r.name)).toEqual(['bing-search', 'indeed']);

    const empty = testIo({ env: { WEBSCOOP_HOME: dir } });
    expect(await main(['recipes', '--tag', 'finance'], empty)).toBe(ExitCode.Ok);
    expect(empty.out()).toBe('');

    const bad = testIo({ env: { WEBSCOOP_HOME: dir } });
    expect(await main(['recipes', '--tag', 'bad tag'], bad)).toBe(ExitCode.Error);
    expect(bad.err()).toContain('bad tag');
  });

  it('lists tags in use with counts via recipes tags', async () => {
    const emptyDir = await home([recipe({ name: 'plain' })]);
    const emptyIo = testIo({ env: { WEBSCOOP_HOME: emptyDir } });
    expect(await main(['recipes', 'tags'], emptyIo)).toBe(ExitCode.Ok);
    expect(emptyIo.out()).toBe('');
    const emptyJson = testIo({ env: { WEBSCOOP_HOME: emptyDir } });
    expect(await main(['recipes', 'tags', '--json'], emptyJson)).toBe(ExitCode.Ok);
    expect(emptyJson.out()).toBe('');

    const dir = await home([
      recipe({ name: 'bing-search', tags: ['websearch', 'en'] }),
      recipe({ name: 'ddg-search', tags: ['websearch'] }),
    ]);
    const tableIo = testIo({ env: { WEBSCOOP_HOME: dir } });
    expect(await main(['recipes', 'tags'], tableIo)).toBe(ExitCode.Ok);
    const lines = tableIo.out().trimEnd().split('\n');
    expect(lines[0]).toMatch(/^TAG\s+RECIPES$/);
    expect(lines[1]).toMatch(/^en\s+1$/);
    expect(lines[2]).toMatch(/^websearch\s+2$/);

    const jsonIo = testIo({ env: { WEBSCOOP_HOME: dir } });
    expect(await main(['recipes', 'tags', '--json'], jsonIo)).toBe(ExitCode.Ok);
    expect(JSON.parse(jsonIo.out())).toEqual([
      { tag: 'en', count: 1 },
      { tag: 'websearch', count: 2 },
    ]);
  });

  it('bulk-adds, bulk-removes, and renames tags via recipes tag with up-front validation', async () => {
    const dir = await home([
      recipe({ name: 'bing-search', tags: ['en'] }),
      recipe({ name: 'ddg-search' }),
      recipe({ name: 'indeed', tags: ['jobs'] }),
      recipe({ name: 'linkedin', tags: ['jobs'] }),
    ]);

    // Bulk add to named recipes (idempotent when repeated)
    const addIo = testIo({ env: { WEBSCOOP_HOME: dir } });
    expect(await main(['recipes', 'tag', 'bing-search', 'ddg-search', '--add', 'websearch', '--add', 'en', '--json'], addIo)).toBe(ExitCode.Ok);
    const added = JSON.parse(addIo.out());
    expect(added.map((r: { name: string; tags: string[] }) => [r.name, r.tags])).toEqual([
      ['bing-search', ['en', 'websearch']],
      ['ddg-search', ['websearch', 'en']],
    ]);

    // Bulk rename via --tag selector
    const renameIo = testIo({ env: { WEBSCOOP_HOME: dir } });
    expect(await main(['recipes', 'tag', '--tag', 'jobs', '--remove', 'jobs', '--add', 'job-listing', '--json'], renameIo)).toBe(ExitCode.Ok);
    const renamed = JSON.parse(renameIo.out());
    expect(renamed.map((r: { name: string; tags: string[] }) => [r.name, r.tags])).toEqual([
      ['indeed', ['job-listing']],
      ['linkedin', ['job-listing']],
    ]);

    // Removing the last tag omits `tags` from the saved JSON
    const clearIo = testIo({ env: { WEBSCOOP_HOME: dir } });
    expect(await main(['recipes', 'tag', 'indeed', '--remove', 'job-listing'], clearIo)).toBe(ExitCode.Ok);
    const savedIndeed = JSON.parse(await readFile(join(dir, 'recipes', 'indeed.json'), 'utf8'));
    expect(savedIndeed).not.toHaveProperty('tags');

    // Validation errors fail without writing any file
    const beforeBing = await readFile(join(dir, 'recipes', 'bing-search.json'), 'utf8');
    const badTag = testIo({ env: { WEBSCOOP_HOME: dir } });
    expect(await main(['recipes', 'tag', 'bing-search', '--add', 'bad tag'], badTag)).toBe(ExitCode.Error);
    expect(badTag.err()).toContain('bad tag');

    const conflict = testIo({ env: { WEBSCOOP_HOME: dir } });
    expect(await main(['recipes', 'tag', 'bing-search', '--add', 'websearch', '--remove', 'websearch'], conflict)).toBe(ExitCode.Error);
    expect(conflict.err()).toContain('websearch');

    const noMutation = testIo({ env: { WEBSCOOP_HOME: dir } });
    expect(await main(['recipes', 'tag', 'bing-search'], noMutation)).toBe(ExitCode.Error);

    const noTarget = testIo({ env: { WEBSCOOP_HOME: dir } });
    expect(await main(['recipes', 'tag', '--add', 'websearch'], noTarget)).toBe(ExitCode.Error);

    const missingRecipe = testIo({ env: { WEBSCOOP_HOME: dir } });
    expect(await main(['recipes', 'tag', 'bing-search', 'does-not-exist', '--add', 'extra'], missingRecipe)).toBe(ExitCode.Error);
    expect(await readFile(join(dir, 'recipes', 'bing-search.json'), 'utf8')).toBe(beforeBing);
  });
});

describe('captures in recipes and test', () => {
  const VIDEO = 'https://learn.test/v/42';
  const PLAYLIST = 'https://cdn.test/0999851b/playlist.m3u8';
  const lesson: RecipeInput = {
    schemaVersion: 3,
    name: 'lesson-video',
    url: 'https://learn.test/v/{id}',
    vars: [{ name: 'id', type: 'string' }],
    captures: [{ name: 'videos', match: '/playlist\\.m3u8(\\?|$)', description: 'HLS playlist URL' }],
  };

  it('lists captures in the catalog', async () => {
    const dir = await home([lesson, recipe()]);
    const io = testIo({ env: { WEBSCOOP_HOME: dir } });
    expect(await main(['recipes', '--json'], io)).toBe(ExitCode.Ok);
    const [video, shop] = JSON.parse(io.out());
    expect(video.tables).toEqual([]);
    expect(video.captures).toEqual([{ name: 'videos', description: 'HLS playlist URL' }]);
    expect('captures' in shop).toBe(false);
  });

  it('adds a capture row to the test table', async () => {
    const dir = await home([lesson]);
    const browser = new FakeBrowser({ [VIDEO]: { dom: h('html', {}), requests: [{ url: PLAYLIST }] } });
    const io = testIo({ env: { ...DISPLAY, WEBSCOOP_HOME: dir }, browser });
    expect(await main(['test', 'lesson-video', '--var', 'id=42'], io)).toBe(ExitCode.Ok);
    const line = io.out().trimEnd().split('\n').find((l) => l.startsWith('videos'));
    expect(line).toMatch(/^videos\s+ok\s+1\s+\/playlist\\\.m3u8\(\\\?\|\$\)$/);
    const json = testIo({ env: { ...DISPLAY, WEBSCOOP_HOME: dir }, browser: new FakeBrowser({ [VIDEO]: { dom: h('html', {}), requests: [{ url: PLAYLIST }] } }) });
    expect(await main(['test', 'lesson-video', '--var', 'id=42', '--json'], json)).toBe(ExitCode.Ok);
    expect(JSON.parse(json.out())).toEqual([{ kind: 'capture', name: 'videos', status: 'ok', matches: 1, rows: 1, optional: false, resolvedBy: '/playlist\\.m3u8(\\?|$)' }]);
  });

  it('exits 3 with a missing row when a required capture never matches', async () => {
    const dir = await home([lesson]);
    const io = testIo({ env: { ...DISPLAY, WEBSCOOP_HOME: dir }, browser: new FakeBrowser({ [VIDEO]: h('html', {}) }) });
    expect(await main(['test', 'lesson-video', '--var', 'id=42', '--timeout', '50'], io)).toBe(3);
    expect(io.out()).toMatch(/^videos\s+missing\s+0\s+/m);
  });
});

describe('webscoop doctor', () => {
  it('prints the isolated paths and exits 0 when everything is present', async () => {
    const dir = await tempDir();
    const io = testIo({ env: { ...DISPLAY, WEBSCOOP_HOME: dir } });
    expect(await main(['doctor'], io)).toBe(ExitCode.Ok);
    expect(io.out()).toContain(join(dir, 'recipes'));
    expect(io.out()).toContain(join(dir, 'profiles'));
    expect(io.out()).toContain(join(dir, 'config.json'));
    expect(io.out()).toContain('WAYLAND_DISPLAY=wayland-1');
    expect(io.out()).toContain('llm default  not configured');
  });

  it('exits 1 without a display', async () => {
    const dir = await tempDir();
    const io = testIo({ env: { WEBSCOOP_HOME: dir } });
    expect(await main(['doctor'], io)).toBe(ExitCode.Error);
    expect(io.out()).toMatch(/display\s+missing/);
  });

  it('exits 1 when Chromium is missing', async () => {
    const dir = await tempDir();
    const io = testIo({ env: { ...DISPLAY, WEBSCOOP_HOME: dir }, chromium: { installed: false, error: 'not found' } });
    expect(await main(['doctor'], io)).toBe(ExitCode.Error);
    expect(io.out()).toMatch(/chromium\s+missing/);
  });

  it('reports the configured LLM endpoint', async () => {
    const dir = await tempDir();
    await writeFile(join(dir, 'config.json'), JSON.stringify({ llm: { endpoint: 'http://127.0.0.1:11434/v1', model: 'qwen3.5:9b' } }));
    const io = testIo({ env: { ...DISPLAY, WEBSCOOP_HOME: dir } });
    const probe = async () => ({ reachable: true, modelFound: true, models: ['qwen3.5:9b'], latencyMs: 42 });
    expect(await doctorCommand(io, { probe })).toBe(ExitCode.Ok);
    expect(io.out()).toContain('http://127.0.0.1:11434/v1 (model qwen3.5:9b)');
  });
});

describe('webscoop', () => {
  it('exits 1 on bad arguments', async () => {
    const io = testIo({});
    expect(await main(['run'], io)).toBe(ExitCode.Error);
    expect(io.err()).toContain("missing required argument 'recipe'");
  });

  it('prints help with the exit code table', async () => {
    const io = testIo({});
    expect(await main(['--help'], io)).toBe(ExitCode.Ok);
    expect(io.out()).toContain('Exit codes:');
  });
});
