import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { loadRecipe, RecipeError, recipeJsonSchema, type Recipe, type ValidationError } from '@webscoop/core';
import type { CliIo } from '../context';
import { log } from '../context';
import { ExitCode, type ExitCode as Code } from '../exit';
import { resolvePaths } from '../paths';
import { FsStorage } from '../storage';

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

export async function recipesCommand(io: CliIo, opts: { json?: boolean }): Promise<Code> {
  const paths = resolvePaths(io.env, io.homedir);
  const storage = new FsStorage(paths.recipesDir, io.cwd);
  const recipes = await storage.list();
  for (const warning of storage.warnings) log(io, `warning: skipping ${warning.split('\n')[0]}`);
  if (opts.json) {
    const out = recipes.map((r) => ({
      name: r.name,
      url: r.url,
      fields: r.fieldCount,
      modified: r.modified.toISOString(),
      path: r.path,
      ...(r.description ? { description: r.description } : {}),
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
    ['NAME', 'FIELDS', 'MODIFIED', 'DESCRIPTION', 'URL'],
    ...recipes.map((r) => [r.name, String(r.fieldCount), r.modified.toISOString().replace(/\.\d+Z$/, 'Z'), descriptionCell(r.description), r.url]),
  ];
  io.stdout.write(`${table(rows)}\n`);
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
