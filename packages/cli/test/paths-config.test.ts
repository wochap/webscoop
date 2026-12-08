import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CliError, ConfigSchema, cooldownSettings, hookCommands, loadConfig, resolveDownloadDir, resolvePaths, WINDOW_CONFIG_WARNING } from '../src';
import { tempDir } from './helpers';

describe('resolvePaths', () => {
  it('uses ~/.local/share and ~/.config by default', () => {
    const p = resolvePaths({}, '/home/u');
    expect(p).toMatchObject({
      recipesDir: '/home/u/.local/share/webscoop/recipes',
      profilesDir: '/home/u/.local/share/webscoop/profiles',
      configFile: '/home/u/.config/webscoop/config.json',
      source: 'default',
    });
  });

  it('uses XDG_DATA_HOME and XDG_CONFIG_HOME when set', () => {
    const p = resolvePaths({ XDG_DATA_HOME: '/xdg/data', XDG_CONFIG_HOME: '/xdg/config' }, '/home/u');
    expect(p).toMatchObject({
      recipesDir: '/xdg/data/webscoop/recipes',
      profilesDir: '/xdg/data/webscoop/profiles',
      configFile: '/xdg/config/webscoop/config.json',
      source: 'XDG',
    });
  });

  it('mixes one XDG variable with the other default', () => {
    const p = resolvePaths({ XDG_CONFIG_HOME: '/xdg/config' }, '/home/u');
    expect(p.recipesDir).toBe('/home/u/.local/share/webscoop/recipes');
    expect(p.configFile).toBe('/xdg/config/webscoop/config.json');
  });

  it('lets WEBSCOOP_HOME override both roots', () => {
    const p = resolvePaths({ WEBSCOOP_HOME: '/tmp/x', XDG_DATA_HOME: '/xdg/data', XDG_CONFIG_HOME: '/xdg/c' }, '/home/u');
    expect(p).toMatchObject({
      recipesDir: '/tmp/x/recipes',
      profilesDir: '/tmp/x/profiles',
      configFile: '/tmp/x/config.json',
      source: 'WEBSCOOP_HOME',
    });
  });

  it('ignores empty variables', () => {
    expect(resolvePaths({ WEBSCOOP_HOME: '', XDG_DATA_HOME: ' ' }, '/h').source).toBe('default');
  });
});

describe('loadConfig', () => {
  it('returns defaults when the file is missing', async () => {
    const home = await tempDir();
    const config = await loadConfig(resolvePaths({ WEBSCOOP_HOME: home }, '/h'));
    expect(config).toEqual({ llm: {}, llms: {}, browser: { driver: 'playwright' }, daemon: { concurrency: { total: 1, recipes: {}, hosts: {} }, idleMs: 600_000 }, profiles: { rules: [] } });
  });

  it('defaults the cooldown settings', async () => {
    const home = await tempDir();
    const config = await loadConfig(resolvePaths({ WEBSCOOP_HOME: home }, '/h'));
    expect(cooldownSettings(config)).toEqual({ baseMs: 60_000, maxMs: 1_800_000 });
  });

  it('accepts a cooldown of 0', async () => {
    const home = await tempDir();
    await writeFile(join(home, 'config.json'), JSON.stringify({ guards: { cooldownMs: 0 } }));
    const config = await loadConfig(resolvePaths({ WEBSCOOP_HOME: home }, '/h'));
    expect(cooldownSettings(config)).toEqual({ baseMs: 0, maxMs: 1_800_000 });
  });

  it('rejects a cooldown cap lower than the base', async () => {
    const home = await tempDir();
    await writeFile(join(home, 'config.json'), JSON.stringify({ guards: { cooldownMs: 600_000, cooldownMaxMs: 60_000 } }));
    const error = await loadConfig(resolvePaths({ WEBSCOOP_HOME: home }, '/h')).catch((e: unknown) => e);
    expect(String(error)).toContain('guards.cooldownMaxMs');
  });

  it('accepts the LLM fields', async () => {
    const home = await tempDir();
    await writeFile(
      join(home, 'config.json'),
      JSON.stringify({ llm: { endpoint: 'http://127.0.0.1:11434/v1', model: 'qwen3.5:9b', contextTokens: 32768 } }),
    );
    const config = await loadConfig(resolvePaths({ WEBSCOOP_HOME: home }, '/h'));
    expect(config.llm).toEqual({ endpoint: 'http://127.0.0.1:11434/v1', model: 'qwen3.5:9b', contextTokens: 32768 });
  });

  it('accepts named LLM entries with every key and resolves their key files', async () => {
    const home = await tempDir();
    const entry = {
      endpoint: 'http://h/v1',
      model: 'm',
      apiKeyFile: 'secrets/key',
      maxOutputTokens: 1024,
      maxTokensField: 'max_completion_tokens',
      effort: 'high',
      retryBudgetMs: 0,
      models: { m: { contextTokens: 131072, maxOutputTokens: 2048, effort: 'low' } },
    };
    await writeFile(join(home, 'config.json'), JSON.stringify({ llms: { fast: entry } }));
    const config = await loadConfig(resolvePaths({ WEBSCOOP_HOME: home }, '/h'));
    expect(config.llms.fast).toEqual({ ...entry, apiKeyFile: join(home, 'secrets/key') });
  });

  it('rejects llms.default, a bad maxTokensField, and two key sources, naming paths', async () => {
    expect(await configError({ llms: { default: {} } })).toContain('$.llms.default');
    expect(await configError({ llms: { default: {} } })).toContain('default entry');
    expect(await configError({ llms: { fast: { maxTokensField: 'max_output_tokens' } } })).toContain('$.llms.fast.maxTokensField');
    expect(await configError({ llms: { fast: { apiKeyFile: 'a', apiKeyCommand: 'b' } } })).toContain('$.llms.fast');
  });

  it('rejects an invalid config with the file and path', async () => {
    const home = await tempDir();
    await mkdir(home, { recursive: true });
    await writeFile(join(home, 'config.json'), JSON.stringify({ llm: { endpoint: 'not a url' } }));
    const error = await loadConfig(resolvePaths({ WEBSCOOP_HOME: home }, '/h')).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(CliError);
    expect((error as Error).message).toContain('config.json');
    expect((error as Error).message).toContain('llm.endpoint');
  });

  async function configError(json: unknown): Promise<string> {
    const home = await tempDir();
    await writeFile(join(home, 'config.json'), JSON.stringify(json));
    const error = await loadConfig(resolvePaths({ WEBSCOOP_HOME: home }, '/h')).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(CliError);
    return (error as Error).message;
  }

  it('accepts a boolean notify and rejects any other value', async () => {
    const home = await tempDir();
    await writeFile(join(home, 'config.json'), JSON.stringify({ notify: false }));
    expect((await loadConfig(resolvePaths({ WEBSCOOP_HOME: home }, '/h'))).notify).toBe(false);
    expect(await configError({ notify: 'no' })).toContain('notify');
  });

  it('rejects a number for daemon.concurrency, naming it', async () => {
    expect(await configError({ daemon: { concurrency: 3 } })).toContain('daemon.concurrency');
  });

  it('accepts daemon.concurrency.hosts and rejects non-positive or non-integer values', async () => {
    const home = await tempDir();
    await writeFile(
      join(home, 'config.json'),
      JSON.stringify({ daemon: { concurrency: { total: 10, perRecipe: 2, hosts: { 'aliexpress.com': 1, 'amazon.com': 1 } } } }),
    );
    const config = await loadConfig(resolvePaths({ WEBSCOOP_HOME: home }, '/h'));
    expect(config.daemon.concurrency.hosts).toEqual({ 'aliexpress.com': 1, 'amazon.com': 1 });
    expect(await configError({ daemon: { concurrency: { hosts: { 'amazon.com': 0 } } } })).toContain('hosts');
    expect(await configError({ daemon: { concurrency: { hosts: { 'amazon.com': 1.5 } } } })).toContain('hosts');
  });

  it('accepts hooks as a command line or a list, and hookTimeoutMs', async () => {
    const home = await tempDir();
    const hooks = { 'attention.needed': 'notify-send hi', 'browser.started': ['a', 'b'] };
    await writeFile(join(home, 'config.json'), JSON.stringify({ hooks, hookTimeoutMs: 2000, browser: { args: ['--class=webscoop'] } }));
    const config = await loadConfig(resolvePaths({ WEBSCOOP_HOME: home }, '/h'));
    expect(config.hooks).toEqual(hooks);
    expect(config.hookTimeoutMs).toBe(2000);
    expect(config.browser.args).toEqual(['--class=webscoop']);
    expect(hookCommands(config, 'attention.needed')).toEqual(['notify-send hi']);
    expect(hookCommands(config, 'browser.started')).toEqual(['a', 'b']);
    expect(hookCommands(config, 'run.done')).toEqual([]);
  });

  it('rejects an unknown hook event, naming it', async () => {
    expect(await configError({ hooks: { 'attention.maybe': 'true' } })).toContain('attention.maybe');
    expect(await configError({ hooks: { 'run.done': [] } })).toContain('$.hooks.run.done');
  });

  it('loads a leftover window block with one warning and ignores it', async () => {
    const home = await tempDir();
    await writeFile(join(home, 'config.json'), JSON.stringify({ window: { provider: 'hyprland' } }));
    const warnings: string[] = [];
    await loadConfig(resolvePaths({ WEBSCOOP_HOME: home }, '/h'), (m) => warnings.push(m));
    expect(warnings).toEqual([WINDOW_CONFIG_WARNING]);
    expect(WINDOW_CONFIG_WARNING).toContain('hooks');
  });

  it('accepts a profiles block', async () => {
    const home = await tempDir();
    const profiles = { default: 'main', rules: [{ name: '^acme-admin-', profile: 'acme-admin' }, { host: '(^|\\.)acme\\.com$', profile: 'acme' }] };
    await writeFile(join(home, 'config.json'), JSON.stringify({ profiles }));
    const config = await loadConfig(resolvePaths({ WEBSCOOP_HOME: home }, '/h'));
    expect(config.profiles).toEqual(profiles);
  });

  it('rejects an invalid profile rule pattern, naming its path', async () => {
    expect(await configError({ profiles: { rules: [{ host: 'acme(', profile: 'acme' }] } })).toContain('$.profiles.rules.0.host');
    expect(await configError({ profiles: { rules: [{ host: 'a', profile: 'a' }, { name: '[', profile: 'b' }] } })).toContain('$.profiles.rules.1.name');
  });

  it('rejects a profile rule with neither host nor name, naming the rule', async () => {
    expect(await configError({ profiles: { rules: [{ profile: 'acme' }] } })).toMatch(/\$\.profiles\.rules\.0: /);
  });

  it('rejects invalid profile names, naming their paths', async () => {
    expect(await configError({ profiles: { default: '../x' } })).toContain('$.profiles.default');
    expect(await configError({ profiles: { rules: [{ host: 'a', profile: 'a/b' }] } })).toContain('$.profiles.rules.0.profile');
  });

  it('accepts vars bindings and expands file paths against the config directory', async () => {
    const home = await tempDir();
    const vars = { 'sunat-menu': { pass: { command: 'pass show sunat/sol' }, ruc: { file: 'ruc.txt' }, user: { value: 'me' } } };
    await writeFile(join(home, 'config.json'), JSON.stringify({ vars }));
    const config = await loadConfig(resolvePaths({ WEBSCOOP_HOME: home }, '/h'));
    expect(config.vars!['sunat-menu']!.ruc!.file).toBe(join(home, 'ruc.txt'));
    expect(config.vars!['sunat-menu']!.pass!.command).toBe('pass show sunat/sol');
  });

  it('rejects a vars binding without exactly one source, naming the recipe and variable', async () => {
    expect(await configError({ vars: { 'sunat-menu': { pass: {} } } })).toContain('$.vars.sunat-menu.pass');
    expect(await configError({ vars: { 'sunat-menu': { pass: { value: 'a', command: 'b' } } } })).toContain('$.vars.sunat-menu.pass');
  });
});

describe('resolveDownloadDir', () => {
  it('uses the flag against the working directory, over the config', async () => {
    const home = await tempDir();
    await writeFile(join(home, 'config.json'), JSON.stringify({ downloads: { dir: '~/files' } }));
    const config = await loadConfig(resolvePaths({ WEBSCOOP_HOME: home }, '/h'));
    expect(resolveDownloadDir('./out', config, '/tmp/w', '/home/u')).toBe('/tmp/w/out');
    expect(resolveDownloadDir('~/dl', config, '/tmp/w', '/home/u')).toBe('/home/u/dl');
    expect(resolveDownloadDir('/abs', config, '/tmp/w', '/home/u')).toBe('/abs');
  });

  it('resolves a relative config directory against the config file directory', async () => {
    const home = await tempDir();
    await writeFile(join(home, 'config.json'), JSON.stringify({ downloads: { dir: 'files' } }));
    const config = await loadConfig(resolvePaths({ WEBSCOOP_HOME: home }, '/h'));
    expect(resolveDownloadDir(undefined, config, '/tmp/w', '/home/u')).toBe(join(home, 'files'));
  });

  it('defaults to ~/Downloads/webscoop', () => {
    expect(resolveDownloadDir(undefined, ConfigSchema.parse({}), '/tmp/w', '/home/u')).toBe('/home/u/Downloads/webscoop');
  });
});
