import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { loadRecipe, saveRecipe } from '@webscoop/core';
import { FakeBrowser, h } from '@webscoop/core/testing';
import { describe, expect, it } from 'vitest';
import { ExitCode, main } from '../src';
import { tempDir, testIo } from './helpers';

const DISPLAY = { WAYLAND_DISPLAY: 'wayland-1' };

describe('CLI sub-recipe validation and run serialization', () => {
  it('validates acyclic sub-recipes and rejects cycles and missing targets with exit 1', async () => {
    const dir = await tempDir();
    const recipesDir = join(dir, 'data', 'webscoop', 'recipes');
    await mkdir(recipesDir, { recursive: true });

    const detail = loadRecipe({
      schemaVersion: 3,
      name: 'job-detail',
      url: 'https://work.test/jobs/{id}',
      vars: [{ name: 'id', type: 'string' }],
      fields: [{ name: 'salary', type: 'text', selectors: [{ strategy: 'css', value: '.salary', stability: 'stable' }] }],
      steps: [{ kind: 'extract', table: 'items' }],
    });
    const list = loadRecipe({
      schemaVersion: 3,
      name: 'jobs-list',
      url: 'https://work.test/list',
      vars: [],
      item: { selectors: [{ strategy: 'css', value: '.card', stability: 'stable' }] },
      fields: [
        { name: 'job_url', type: 'url', selectors: [{ strategy: 'css', value: 'a', stability: 'stable' }] },
        { name: 'details', type: 'recipe', recipe: 'job-detail', overrideUrl: { field: 'job_url' } },
      ],
      steps: [{ kind: 'extract', table: 'items' }],
    });
    const cyclic = loadRecipe({
      schemaVersion: 3,
      name: 'cyclic',
      url: 'https://work.test/list',
      vars: [],
      item: { selectors: [{ strategy: 'css', value: '.card', stability: 'stable' }] },
      fields: [
        { name: 'job_url', type: 'url', selectors: [{ strategy: 'css', value: 'a', stability: 'stable' }] },
        { name: 'loop', type: 'recipe', recipe: 'cyclic', overrideUrl: { field: 'job_url' } },
      ],
      steps: [{ kind: 'extract', table: 'items' }],
    });

    await writeFile(join(recipesDir, 'job-detail.json'), saveRecipe(detail));
    const listPath = join(recipesDir, 'jobs-list.json');
    await writeFile(listPath, saveRecipe(list));
    const cyclicPath = join(recipesDir, 'cyclic.json');
    await writeFile(cyclicPath, saveRecipe(cyclic));

    const env = { ...DISPLAY, XDG_CONFIG_HOME: join(dir, 'config'), XDG_DATA_HOME: join(dir, 'data') };

    const okIo = testIo({ env, cwd: dir });
    expect(await main(['recipes', 'validate', listPath], okIo)).toBe(ExitCode.Ok);
    expect(okIo.out()).toContain('valid: jobs-list');

    const badIo = testIo({ env, cwd: dir });
    expect(await main(['recipes', 'validate', cyclicPath], badIo)).toBe(ExitCode.Error);
    expect(badIo.err()).toContain('cyclic -> cyclic');
  });

  it('emits nested sub-recipe objects natively in JSON and JSONL via webscoop run', async () => {
    const dir = await tempDir();
    const recipesDir = join(dir, 'data', 'webscoop', 'recipes');
    await mkdir(recipesDir, { recursive: true });

    const detail = loadRecipe({
      schemaVersion: 3,
      name: 'job-detail',
      url: 'https://work.test/jobs/{id}',
      vars: [{ name: 'id', type: 'string' }],
      fields: [{ name: 'salary', type: 'text', selectors: [{ strategy: 'css', value: '.salary', stability: 'stable' }] }],
      steps: [{ kind: 'extract', table: 'items' }],
    });
    const list = loadRecipe({
      schemaVersion: 3,
      name: 'jobs-list',
      url: 'https://work.test/list',
      vars: [],
      item: { selectors: [{ strategy: 'css', value: '.card', stability: 'stable' }] },
      fields: [
        { name: 'title', type: 'text', selectors: [{ strategy: 'css', value: 'h3', stability: 'stable' }] },
        { name: 'job_url', type: 'url', selectors: [{ strategy: 'css', value: 'a', stability: 'stable' }] },
        { name: 'details', type: 'recipe', recipe: 'job-detail', overrideUrl: { field: 'job_url' } },
      ],
      steps: [{ kind: 'extract', table: 'items' }],
    });
    await writeFile(join(recipesDir, 'job-detail.json'), saveRecipe(detail));
    await writeFile(join(recipesDir, 'jobs-list.json'), saveRecipe(list));

    const browser = new FakeBrowser({
      'https://work.test/list': {
        dom: h('html', {}, h('body', {}, h('div', { class: 'card' }, h('h3', {}, 'Staff Eng'), h('a', { href: '/jobs/42' }, 'Open')))),
      },
      'https://work.test/jobs/42': {
        dom: h('html', {}, h('body', {}, h('span', { class: 'salary' }, '$210k'))),
      },
    });
    const env = { ...DISPLAY, XDG_CONFIG_HOME: join(dir, 'config'), XDG_DATA_HOME: join(dir, 'data') };
    const io = testIo({ env, cwd: dir, browser });
    const code = await main(['run', 'jobs-list', '--jsonl'], io);
    expect(code).toBe(ExitCode.Ok);
    const parsed = JSON.parse(io.out().trim()) as Record<string, unknown>;
    expect(parsed.title).toBe('Staff Eng');
    expect(parsed.details).toEqual({ salary: '$210k' });
  });
});
