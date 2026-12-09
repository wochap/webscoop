import { mkdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { ProbeResult } from '@webscoop/llm';
import { describe, expect, it } from 'vitest';
import { ExitCode, main } from '../src';
import { doctorCommand } from '../src/commands/doctor';
import { tempDir, testIo } from './helpers';
import { join } from 'node:path';

const DISPLAY = { WAYLAND_DISPLAY: 'wayland-1' };
const ENDPOINT = 'http://127.0.0.1:11434/v1';

async function withConfig(llm: Record<string, unknown>, env: Record<string, string> = DISPLAY) {
  const dir = await tempDir();
  await writeFile(join(dir, 'config.json'), JSON.stringify({ llm }));
  return testIo({ env: { ...env, WEBSCOOP_HOME: dir } });
}

const fixed = (result: ProbeResult) => async () => result;
const line = (out: string, key: string) => out.split('\n').find((l) => l.startsWith(`${key} `)) ?? '';

describe('doctor LLM entries', () => {
  it('prints one block per entry, naming key files but never keys', async () => {
    const dir = await tempDir();
    await writeFile(
      join(dir, 'config.json'),
      JSON.stringify({ llm: { endpoint: ENDPOINT, model: 'm', apiKey: 'sk-secret' }, llms: { fast: { endpoint: 'http://fast.test/v1', model: 'f', apiKeyFile: 'keys/fast' } } }),
    );
    await mkdir(join(dir, 'keys'));
    await writeFile(join(dir, 'keys/fast'), 'sk-file\n');
    const io = testIo({ env: { ...DISPLAY, WEBSCOOP_HOME: dir } });
    await doctorCommand(io, { probe: fixed({ reachable: true, modelFound: true, models: ['m', 'f'], latencyMs: 1 }) });
    const out = io.out();
    expect(line(out, 'llm default')).toContain(ENDPOINT);
    expect(line(out, 'llm default key')).toContain('apiKey: set');
    expect(line(out, 'llm fast')).toContain('http://fast.test/v1');
    expect(line(out, 'llm fast key')).toContain(join(dir, 'keys/fast'));
    expect(line(out, 'llm fast probe')).toContain('reachable');
    expect(out).not.toContain('sk-secret');
    expect(out).not.toContain('sk-file');
  });

  it('warns about an override for an unlisted model', async () => {
    const io = await withConfig({ endpoint: ENDPOINT, model: 'm', models: { 'gpt-x': { effort: 'low' } } });
    await doctorCommand(io, { probe: fixed({ reachable: true, modelFound: true, models: ['m'], latencyMs: 1, unlistedOverrides: ['gpt-x'] }) });
    expect(io.out()).toContain('models overrides for gpt-x');
  });
});

describe('doctor LLM probe', () => {
  it('prints the model as found with the round trip and exits 0', async () => {
    const io = await withConfig({ endpoint: ENDPOINT, model: 'qwen3.5:9b' });
    const code = await doctorCommand(io, { probe: fixed({ reachable: true, modelFound: true, models: ['qwen3.5:9b'], latencyMs: 312 }) });
    expect(code).toBe(ExitCode.Ok);
    expect(line(io.out(), 'llm default probe')).toMatch(/^llm default probe +reachable, model qwen3\.5:9b found, 312 ms round trip$/);
    expect(line(io.out(), 'llm default context')).toMatch(/32768 tokens \(prompts use at most 13107\)$/);
  });

  it('warns about a model missing from the list, naming the models available', async () => {
    const io = await withConfig({ endpoint: ENDPOINT, model: 'qwen3.5:14b' });
    const code = await doctorCommand(io, { probe: fixed({ reachable: true, modelFound: false, models: ['qwen3.5:9b', 'llama3'], latencyMs: null }) });
    expect(code).toBe(ExitCode.Ok);
    expect(line(io.out(), 'llm default probe')).toContain(`warning: model qwen3.5:14b is not listed by ${ENDPOINT}; available: qwen3.5:9b, llama3`);
  });

  it('warns about an unreachable endpoint, naming it, and still exits 0', async () => {
    const io = await withConfig({ endpoint: ENDPOINT, model: 'qwen3.5:9b' });
    const code = await doctorCommand(io, { probe: fixed({ reachable: false, modelFound: false, models: [], latencyMs: null, error: 'ECONNREFUSED' }) });
    expect(code).toBe(ExitCode.Ok);
    expect(line(io.out(), 'llm default probe')).toContain(`warning: ${ENDPOINT} is unreachable (ECONNREFUSED)`);
  });

  it('keeps exit 1 for a missing display whatever the probe says', async () => {
    const io = await withConfig({ endpoint: ENDPOINT, model: 'qwen3.5:9b' }, {});
    expect(await doctorCommand(io, { probe: fixed({ reachable: true, modelFound: true, models: [], latencyMs: 1 }) })).toBe(ExitCode.Error);
  });

  it('warns when the context window is below 8192 tokens', async () => {
    const io = await withConfig({ endpoint: ENDPOINT, model: 'm', contextTokens: 4096 });
    expect(await doctorCommand(io, { probe: fixed({ reachable: true, modelFound: true, models: ['m'], latencyMs: 5 }) })).toBe(ExitCode.Ok);
    expect(line(io.out(), 'llm default context')).toContain('warning: 4096 tokens is below 8192');
  });

  it('uses the environment variables and probes a refused port for real', async () => {
    const server = createServer();
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const { port } = server.address() as AddressInfo;
    await new Promise((r) => server.close(r));
    const dir = await tempDir();
    const endpoint = `http://127.0.0.1:${port}/v1`;
    const io = testIo({ env: { ...DISPLAY, WEBSCOOP_HOME: dir, WEBSCOOP_LLM_ENDPOINT: endpoint, WEBSCOOP_LLM_MODEL: 'qwen3.5:9b' } });
    expect(await main(['doctor'], io)).toBe(ExitCode.Ok);
    expect(io.out()).toContain(`${endpoint} (model qwen3.5:9b)`);
    expect(line(io.out(), 'llm default probe')).toMatch(new RegExp(`warning: ${endpoint.replace(/\./g, '\\.')} is unreachable \\(.*ECONNREFUSED`));
  });

  it('does not probe without a model', async () => {
    const io = await withConfig({ endpoint: ENDPOINT });
    let probed = false;
    expect(await doctorCommand(io, { probe: async () => ((probed = true), { reachable: true, modelFound: true, models: [], latencyMs: 1 }) })).toBe(ExitCode.Ok);
    expect(probed).toBe(false);
    expect(line(io.out(), 'llm default')).toContain('no model configured');
  });
});

describe('doctor profile resolution', () => {
  const recipe = (name: string, url: string, vars: unknown[] = []) =>
    JSON.stringify({ schemaVersion: 3, steps: [{ kind: 'extract', table: 'items' }], name, url, vars, fields: [{ name: 't', type: 'text', scope: 'page', selectors: [{ strategy: 'css', value: 'h1', stability: 'medium' }] }] });

  it('lists the default, the rules, and each recipe with its profile and source', async () => {
    const dir = await tempDir();
    const { mkdir } = await import('node:fs/promises');
    await mkdir(join(dir, 'recipes'), { recursive: true });
    await writeFile(join(dir, 'config.json'), JSON.stringify({ profiles: { default: 'main', rules: [{ host: 'acme\\.com$', profile: 'acme' }, { host: 'x', name: '^list$', profile: 'lists' }] } }));
    await writeFile(join(dir, 'recipes', 'acme-list.json'), recipe('acme-list', 'https://www.acme.com/list'));
    await writeFile(join(dir, 'recipes', 'list.json'), recipe('list', 'https://{site}/list', [{ name: 'site', type: 'string' }]));
    await writeFile(join(dir, 'recipes', 'broken.json'), '{"schemaVersion":1}');
    const io = testIo({ env: { ...DISPLAY, WEBSCOOP_HOME: dir } });
    expect(await doctorCommand(io, { probe: fixed({ reachable: true, modelFound: true, models: [], latencyMs: 1 }) })).toBe(ExitCode.Ok);
    const out = io.out();
    expect(line(out, 'profiles.default')).toMatch(/ main$/);
    expect(line(out, 'profile rule 1')).toMatch(/host \/acme\\.com\$\/ -> acme$/);
    expect(line(out, 'profile rule 2')).toMatch(/host \/x\/ and name \/\^list\$\/ -> lists$/);
    expect(line(out, 'recipe acme-list')).toMatch(/profile acme \(config rule 1\)$/);
    expect(line(out, 'recipe list')).toMatch(/profile main \(config default; host needs variables\)$/);
    expect(line(out, 'recipe broken')).toMatch(/ invalid$/);
  });

  it('falls back to the recipe name without profile config', async () => {
    const dir = await tempDir();
    const { mkdir } = await import('node:fs/promises');
    await mkdir(join(dir, 'recipes'), { recursive: true });
    await writeFile(join(dir, 'recipes', 'other.json'), recipe('other', 'https://other.org/'));
    const io = testIo({ env: { ...DISPLAY, WEBSCOOP_HOME: dir } });
    await doctorCommand(io);
    expect(line(io.out(), 'recipe other')).toMatch(/profile other \(recipe name\)$/);
  });
});

