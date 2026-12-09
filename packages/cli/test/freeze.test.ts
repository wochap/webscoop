import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { loadRecipe, saveRecipe, type RecipeInput } from '@webscoop/core';
import { FakeBrowser, h, type FakePage } from '@webscoop/core/testing';
import { describe, expect, it } from 'vitest';
import { ExitCode, main } from '../src';
import { nextMessage } from '../src/daemon/client';
import { linkPair } from '../src/daemon/protocol';
import { tempDir, testIo } from './helpers';

const DISPLAY = { WAYLAND_DISPLAY: 'wayland-1' };
const URL_ = 'https://h.test/report';

const CSS = (value: string) => [{ strategy: 'css' as const, value, stability: 'stable' as const }];

const grab = (extra: Record<string, unknown> = {}): RecipeInput => ({
  schemaVersion: 3,
  name: 'grab-pdf',
  url: '{url}',
  vars: [{ name: 'url', type: 'string', raw: true }],
  flows: [
    {
      name: 'grab',
      steps: [
        { kind: 'agent', goal: 'Download the PDF', until: 'download', ...extra },
        { kind: 'wait', value: '50' },
      ],
    },
  ],
  steps: [{ kind: 'call', flow: 'grab' }],
});

const page = (): FakePage => ({
  dom: h('html', {}, h('body', {}, [h('a', { id: 'pdf', href: '#' }, 'Get the PDF'), h('button', { id: 'alt' }, 'Alt PDF')])),
  on: {
    click: (el) =>
      el?.attrs.id === 'pdf' || el?.attrs.id === 'alt'
        ? { download: { url: '/r.pdf', name: 'r.pdf', bytes: 7 } }
        : undefined,
  },
});

async function setup(script: unknown, recipe: RecipeInput = grab()) {
  const dir = await tempDir();
  await mkdir(join(dir, 'recipes'), { recursive: true });
  await writeFile(join(dir, 'recipes', `${recipe.name}.json`), saveRecipe(loadRecipe(recipe)));
  await writeFile(join(dir, 'mock.json'), JSON.stringify(script));
  return dir;
}

describe('webscoop freeze', () => {
  it('freezes a single active agent step, disables it, inserts compiled steps, and omits agent in recipes --json', async () => {
    const dir = await setup([{ reply: { action: 'click', ref: 'e1', reason: 'the PDF link' } }]);
    const io = testIo({
      env: { ...DISPLAY, WEBSCOOP_HOME: dir, WEBSCOOP_LLM_MOCK: join(dir, 'mock.json') },
      browser: new FakeBrowser({ [URL_]: page() }),
    });

    expect(await main(['freeze', 'grab-pdf', '--var', `url=${URL_}`], io)).toBe(ExitCode.Ok);
    expect(io.err()).toContain('froze 1 agent step in "grab-pdf" (1 deterministic step written)');

    const saved = loadRecipe(await readFile(join(dir, 'recipes', 'grab-pdf.json'), 'utf8'));
    expect(saved.flows[0]!.steps).toHaveLength(3);
    expect(saved.flows[0]!.steps[0]!.kind).toBe('agent');
    expect(saved.flows[0]!.steps[0]!.disabled).toBe(true);
    expect(saved.flows[0]!.steps[0]!.id).toBe('agent-1');
    expect(saved.flows[0]!.steps[1]!.kind).toBe('download');
    expect(saved.flows[0]!.steps[1]!.generatedBy).toBe('agent-1');
    expect((saved.flows[0]!.steps[1] as { target?: { selectors: { strategy: string; value: string }[] } }).target?.selectors.some((s) => s.strategy === 'id' && s.value === 'pdf')).toBe(true);
    expect(saved.flows[0]!.steps[2]!.kind).toBe('wait');

    // recipes --json should omit agent: true once frozen
    const listIo = testIo({ env: { WEBSCOOP_HOME: dir } });
    expect(await main(['recipes', '--json'], listIo)).toBe(ExitCode.Ok);
    const catalog = JSON.parse(listIo.out()) as { name: string; agent?: true; downloads?: true }[];
    expect(catalog[0]!.name).toBe('grab-pdf');
    expect(catalog[0]!.agent).toBeUndefined();
    expect(catalog[0]!.downloads).toBe(true);
  });

  it('supports --refreeze replacing only linked generatedBy steps and --unfreeze without display or LLM', async () => {
    const dir = await setup([{ reply: { action: 'click', ref: 'e2', reason: 'alt PDF button' } }], {
      schemaVersion: 3,
      name: 'grab-pdf',
      url: '{url}',
      vars: [{ name: 'url', type: 'string', raw: true }],
      flows: [
        {
          name: 'grab',
          steps: [
            { kind: 'agent', id: 'agent-1', disabled: true, goal: 'Download the PDF', until: 'download' },
            { kind: 'download', target: { selectors: CSS('#pdf') }, generatedBy: 'agent-1' },
            { kind: 'wait', value: '50' },
          ],
        },
      ],
      steps: [{ kind: 'call', flow: 'grab' }],
    });

    const refreezeIo = testIo({
      env: { ...DISPLAY, WEBSCOOP_HOME: dir, WEBSCOOP_LLM_MOCK: join(dir, 'mock.json') },
      browser: new FakeBrowser({ [URL_]: page() }),
    });
    expect(await main(['freeze', 'grab-pdf', '--refreeze', '--var', `url=${URL_}`], refreezeIo)).toBe(ExitCode.Ok);
    expect(refreezeIo.err()).toContain('re-froze 1 agent step in "grab-pdf" (1 deterministic step written, replaced 1)');

    const afterRefreeze = loadRecipe(await readFile(join(dir, 'recipes', 'grab-pdf.json'), 'utf8'));
    expect((afterRefreeze.flows[0]!.steps[1] as { target?: { selectors: { strategy: string; value: string }[] } }).target?.selectors.some((s) => s.strategy === 'id' && s.value === 'alt')).toBe(true);
    expect(afterRefreeze.flows[0]!.steps[2]!.kind).toBe('wait');

    // Unfreeze without display or LLM
    const unfreezeIo = testIo({ env: { WEBSCOOP_HOME: dir } });
    expect(await main(['freeze', 'grab-pdf', '--unfreeze', '--all'], unfreezeIo)).toBe(ExitCode.Ok);
    expect(unfreezeIo.err()).toContain('unfroze 1 agent step in "grab-pdf" (removed 1 generated step)');

    const afterUnfreeze = loadRecipe(await readFile(join(dir, 'recipes', 'grab-pdf.json'), 'utf8'));
    expect(afterUnfreeze.flows[0]!.steps).toHaveLength(2);
    expect(afterUnfreeze.flows[0]!.steps[0]!.disabled).toBeUndefined();
    expect(afterUnfreeze.flows[0]!.steps[1]!.kind).toBe('wait');
  });

  it('requires --step or --all when multiple active agent steps exist in non-TTY and supports TTY picker', async () => {
    const multi: RecipeInput = {
      schemaVersion: 3,
      name: 'multi',
      url: URL_,
      vars: [],
      flows: [
        {
          name: 'main',
          steps: [
            { kind: 'agent', goal: 'First goal' },
            { kind: 'agent', goal: 'Second goal' },
          ],
        },
      ],
      steps: [{ kind: 'call', flow: 'main' }],
    };
    const dir = await setup([
      { reply: { action: 'done', reason: 'skip first' } },
      { reply: { action: 'click', ref: 'e1', reason: 'second clicks pdf' } },
      { reply: { action: 'done', reason: 'done second' } },
    ], multi);

    // Non-TTY fails listing both targets
    const nonTtyIo = testIo({ env: { ...DISPLAY, WEBSCOOP_HOME: dir } });
    expect(await main(['freeze', 'multi'], nonTtyIo)).toBe(ExitCode.Error);
    expect(nonTtyIo.err()).toContain('main:0');
    expect(nonTtyIo.err()).toContain('main:1');

    // TTY picker selects step 2 ("2")
    const ttyIo = testIo({
      env: { ...DISPLAY, WEBSCOOP_HOME: dir, WEBSCOOP_LLM_MOCK: join(dir, 'mock.json') },
      browser: new FakeBrowser({ [URL_]: page() }),
      terminal: true,
      answers: ['2'],
    });
    expect(await main(['freeze', 'multi'], ttyIo)).toBe(ExitCode.Ok);
    const saved = loadRecipe(await readFile(join(dir, 'recipes', 'multi.json'), 'utf8'));
    expect(saved.flows[0]!.steps[0]!.disabled).toBeUndefined();
    expect(saved.flows[0]!.steps[1]!.disabled).toBe(true);
    expect(saved.flows[0]!.steps[2]!.kind).toBe('click');
  });

  it('prints help text for freeze --help', async () => {
    const io = testIo({});
    expect(await main(['freeze', '--help'], io)).toBe(ExitCode.Ok);
    expect(io.out()).toContain('--refreeze');
    expect(io.out()).toContain('--unfreeze');
  });

  it('resolves nextMessage to null when the daemon link closed before awaiting', async () => {
    const [client, server] = linkPair();
    server.close();
    await new Promise((r) => setTimeout(r, 10));
    expect(await nextMessage(client, (m) => m.type === 'released')).toBeNull();
  });
});
