import { readFile, stat } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { isValidTag, loadRecipe, RecipeError, recipeJsonSchema, validateRecipeGraph, type Recipe, type ValidationError } from '@webscoop/core';
import type { CliIo } from '../context';
import { log } from '../context';
import { CooldownStore, cooldownsPath } from '../cooldown';
import { CliError, ExitCode, type ExitCode as Code } from '../exit';
import { resolvePaths } from '../paths';
import { FsStorage, isRecipePath } from '../storage';

/** First line of a description, cut to 60 characters with an ellipsis. */
export function descriptionCell(description: string | undefined): string {
  const first = (description ?? '').split(/\r?\n/)[0]!.trim();
  return first.length > 60 ? `${first.slice(0, 59)}…` : first;
}

function table(rows: string[][]): string {
  const widths = rows[0]!.map((_, col) => Math.max(...rows.map((r) => r[col]!.length)));
  return rows.map((r) => r.map((cell, col) => (col === r.length - 1 ? cell : cell.padEnd(widths[col]!))).join('  ')).join('\n');
}

async function readStream(stream: NodeJS.ReadableStream): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString('utf8');
}

type ReadRecipeResult =
  | { ok: true; recipe: Recipe }
  | { ok: false; formatted: string; errors: ValidationError[] };

async function readAndValidateRecipe(io: CliIo, file: string): Promise<ReadRecipeResult> {
  const source = file === '-' ? '<stdin>' : resolve(io.cwd, file);
  let text: string;
  try {
    text = file === '-' ? await readStream(io.stdin ?? process.stdin) : await readFile(source, 'utf8');
  } catch (error) {
    const message =
      (error as NodeJS.ErrnoException).code === 'ENOENT'
        ? `recipe file not found: ${source}`
        : `could not read ${source}: ${(error as Error).message}`;
    return { ok: false, formatted: `webscoop: ${message}`, errors: [{ path: '$', message }] };
  }
  try {
    return { ok: true, recipe: loadRecipe(text, source) };
  } catch (error) {
    if (error instanceof RecipeError) {
      const prefix = `${source}: `;
      const fallbackMessage = error.message.startsWith(prefix) ? error.message.slice(prefix.length) : error.message;
      const errors = error.errors.length > 0 ? error.errors : [{ path: '$', message: fallbackMessage }];
      return { ok: false, formatted: error.format(), errors };
    }
    throw error;
  }
}

function validateTagList(io: CliIo, tags: readonly string[]): boolean {
  for (const tag of tags) {
    if (!isValidTag(tag)) {
      io.stderr.write(`webscoop: invalid tag ${JSON.stringify(tag)}: tags must be lowercase kebab-case (letters, digits, and hyphens)\n`);
      return false;
    }
  }
  return true;
}

export async function recipesCommand(io: CliIo, opts: { json?: boolean; tag?: string[] }): Promise<Code> {
  const filterTags = opts.tag ?? [];
  if (!validateTagList(io, filterTags)) return ExitCode.Error;
  const paths = resolvePaths(io.env, io.homedir);
  const storage = new FsStorage(paths.recipesDir, io.cwd);
  const all = await storage.list();
  for (const warning of storage.warnings) log(io, `warning: skipping ${warning.split('\n')[0]}`);
  const filterSet = new Set(filterTags);
  const recipes = filterSet.size > 0 ? all.filter((r) => r.tags?.some((t) => filterSet.has(t)) === true) : all;
  if (opts.json) {
    const out = recipes.map((r) => ({
      name: r.name,
      url: r.url,
      fields: r.fieldCount,
      modified: r.modified.toISOString(),
      path: r.path,
      ...(r.description ? { description: r.description } : {}),
      ...(r.tags ? { tags: r.tags } : {}),
      vars: r.vars,
      tables: r.tables,
      ...(r.captures ? { captures: r.captures } : {}),
      ...(r.agent ? { agent: true } : {}),
      ...(r.downloads ? { downloads: true } : {}),
    }));
    if (out.length > 0) io.stdout.write(`${JSON.stringify(out, null, 2)}\n`);
    return ExitCode.Ok;
  }
  if (recipes.length === 0) return ExitCode.Ok;
  const rows = [
    ['NAME', 'TAGS', 'FIELDS', 'MODIFIED', 'DESCRIPTION', 'URL'],
    ...recipes.map((r) => [
      r.name,
      (r.tags ?? []).join(', '),
      String(r.fieldCount),
      r.modified.toISOString().replace(/\.\d+Z$/, 'Z'),
      descriptionCell(r.description),
      r.url,
    ]),
  ];
  io.stdout.write(`${table(rows)}\n`);
  return ExitCode.Ok;
}

export async function recipesTagsCommand(io: CliIo, opts: { json?: boolean }): Promise<Code> {
  const paths = resolvePaths(io.env, io.homedir);
  const storage = new FsStorage(paths.recipesDir, io.cwd);
  const recipes = await storage.list();
  for (const warning of storage.warnings) log(io, `warning: skipping ${warning.split('\n')[0]}`);
  const counts = new Map<string, number>();
  for (const recipe of recipes) {
    for (const tag of recipe.tags ?? []) counts.set(tag, (counts.get(tag) ?? 0) + 1);
  }
  const entries = [...counts.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([tag, count]) => ({ tag, count }));
  if (entries.length === 0) return ExitCode.Ok;
  if (opts.json) {
    io.stdout.write(`${JSON.stringify(entries, null, 2)}\n`);
    return ExitCode.Ok;
  }
  const rows = [['TAG', 'RECIPES'], ...entries.map((e) => [e.tag, String(e.count)])];
  io.stdout.write(`${table(rows)}\n`);
  return ExitCode.Ok;
}

export async function recipesTagCommand(
  io: CliIo,
  refs: string[],
  opts: { tag?: string[]; add?: string[]; remove?: string[]; json?: boolean },
): Promise<Code> {
  const filterTags = opts.tag ?? [];
  const addTags = opts.add ?? [];
  const removeTags = opts.remove ?? [];

  if (addTags.length === 0 && removeTags.length === 0) {
    io.stderr.write('webscoop: specify at least one --add or --remove tag\n');
    return ExitCode.Error;
  }
  if (refs.length === 0 && filterTags.length === 0) {
    io.stderr.write('webscoop: specify at least one recipe or --tag selector\n');
    return ExitCode.Error;
  }
  if (!validateTagList(io, [...filterTags, ...addTags, ...removeTags])) return ExitCode.Error;

  const removeSet = new Set(removeTags);
  const conflict = addTags.find((t) => removeSet.has(t));
  if (conflict !== undefined) {
    io.stderr.write(`webscoop: tag ${JSON.stringify(conflict)} cannot be passed to both --add and --remove\n`);
    return ExitCode.Error;
  }

  const paths = resolvePaths(io.env, io.homedir);
  const storage = new FsStorage(paths.recipesDir, io.cwd);
  const targets = new Map<string, { path: string; recipe: Recipe }>();

  for (const ref of refs) {
    const filePath = storage.pathFor(ref);
    if (targets.has(filePath)) continue;
    try {
      const recipe = await storage.load(ref);
      targets.set(filePath, { path: filePath, recipe });
    } catch (error) {
      io.stderr.write(`webscoop: ${error instanceof CliError ? error.message : (error as Error).message}\n`);
      return ExitCode.Error;
    }
  }

  if (filterTags.length > 0) {
    const filterSet = new Set(filterTags);
    const listed = await storage.list();
    for (const warning of storage.warnings) log(io, `warning: skipping ${warning.split('\n')[0]}`);
    for (const item of listed) {
      if (!item.tags?.some((t) => filterSet.has(t))) continue;
      if (targets.has(item.path)) continue;
      try {
        const recipe = await storage.load(item.path);
        targets.set(item.path, { path: item.path, recipe });
      } catch (error) {
        io.stderr.write(`webscoop: ${error instanceof CliError ? error.message : (error as Error).message}\n`);
        return ExitCode.Error;
      }
    }
  }

  const results: { name: string; path: string; tags: string[] }[] = [];
  for (const { path, recipe } of targets.values()) {
    const next = (recipe.tags ?? []).filter((t) => !removeSet.has(t));
    for (const tag of addTags) {
      if (!next.includes(tag)) next.push(tag);
    }
    const { tags: _old, ...rest } = recipe;
    const updated: Recipe = next.length > 0 ? { ...rest, tags: next } : rest;
    await storage.saveTo(path, updated);
    results.push({ name: recipe.name, path, tags: next });
  }

  if (opts.json) {
    io.stdout.write(`${JSON.stringify(results, null, 2)}\n`);
    return ExitCode.Ok;
  }
  if (results.length > 0) {
    const rows = [['NAME', 'TAGS', 'PATH'], ...results.map((r) => [r.name, r.tags.join(', '), r.path])];
    io.stdout.write(`${table(rows)}\n`);
  }
  return ExitCode.Ok;
}

export async function recipesSchemaCommand(io: CliIo): Promise<Code> {
  io.stdout.write(`${JSON.stringify(recipeJsonSchema(), null, 2)}\n`);
  return ExitCode.Ok;
}

export async function recipesValidateCommand(io: CliIo, file: string, opts: { json?: boolean }): Promise<Code> {
  const result = await readAndValidateRecipe(io, file);
  if (!result.ok) {
    if (opts.json) io.stdout.write(`${JSON.stringify({ ok: false, errors: result.errors })}\n`);
    else io.stderr.write(`${result.formatted}\n`);
    return ExitCode.Error;
  }
  const paths = resolvePaths(io.env, io.homedir);
  const storage = new FsStorage(paths.recipesDir, io.cwd);
  const graphErrors = await validateRecipeGraph(result.recipe, (name) => storage.tryLoad(name));
  if (graphErrors.length > 0) {
    if (opts.json) io.stdout.write(`${JSON.stringify({ ok: false, errors: graphErrors })}\n`);
    else io.stderr.write(`${graphErrors.map((e) => `${e.path}: ${e.message}`).join('\n')}\n`);
    return ExitCode.Error;
  }
  if (opts.json) io.stdout.write(`${JSON.stringify({ ok: true, name: result.recipe.name })}\n`);
  else io.stdout.write(`valid: ${result.recipe.name}\n`);
  return ExitCode.Ok;
}

export async function recipesSaveCommand(io: CliIo, file: string, opts: { json?: boolean }): Promise<Code> {
  const result = await readAndValidateRecipe(io, file);
  if (!result.ok) {
    if (opts.json) io.stdout.write(`${JSON.stringify({ ok: false, errors: result.errors })}\n`);
    else io.stderr.write(`${result.formatted}\n`);
    return ExitCode.Error;
  }
  const paths = resolvePaths(io.env, io.homedir);
  const storage = new FsStorage(paths.recipesDir, io.cwd);
  const savedPath = join(paths.recipesDir, `${result.recipe.name}.json`);
  await storage.save(result.recipe);
  if (opts.json) io.stdout.write(`${JSON.stringify({ name: result.recipe.name, path: savedPath })}\n`);
  else io.stdout.write(`${savedPath}\n`);
  return ExitCode.Ok;
}

export async function recipesRmCommand(
  io: CliIo,
  refs: string[],
  opts: { force?: boolean; yes?: boolean; json?: boolean },
): Promise<Code> {
  const paths = resolvePaths(io.env, io.homedir);
  const storage = new FsStorage(paths.recipesDir, io.cwd);
  const targets = new Map<string, { name: string; path: string }>();

  for (const ref of refs) {
    const filePath = storage.pathFor(ref);
    if (targets.has(filePath)) continue;
    try {
      await stat(filePath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        io.stderr.write(`webscoop: ${isRecipePath(ref) ? `recipe file not found: ${filePath}` : `no recipe named "${ref}" in ${paths.recipesDir}`}\n`);
      } else {
        io.stderr.write(`webscoop: could not access ${filePath}: ${(error as Error).message}\n`);
      }
      return ExitCode.Error;
    }
    let name = basename(filePath, '.json');
    try {
      const recipe = await storage.load(filePath);
      name = recipe.name;
    } catch {
      // Allow deleting invalid/corrupted recipe JSON files using the filename stem.
    }
    targets.set(filePath, { name, path: filePath });
  }

  const list = [...targets.values()];
  const skipConfirm = Boolean(opts.force || opts.yes);
  if (!skipConfirm) {
    if (!io.terminal) {
      io.stderr.write('webscoop: refusing to delete without a terminal; pass --force or -y to confirm\n');
      return ExitCode.Error;
    }
    const label = list.map((t) => t.name).join(', ');
    const answer = await io.prompt(`Delete ${list.length === 1 ? `recipe "${label}"` : `${list.length} recipes (${label})`}? [y/N] `);
    if (answer === null || !/^y(?:es)?$/i.test(answer.trim())) {
      return ExitCode.Ok;
    }
  }

  const cooldowns = new CooldownStore(cooldownsPath(io.env, io.homedir), (m) => log(io, m));
  for (const target of list) {
    await storage.delete(target.path);
    cooldowns.reset(target.name);
  }

  if (opts.json) {
    io.stdout.write(`${JSON.stringify(list, null, 2)}\n`);
    return ExitCode.Ok;
  }
  for (const target of list) {
    io.stdout.write(`removed ${target.name} (${target.path})\n`);
  }
  return ExitCode.Ok;
}
