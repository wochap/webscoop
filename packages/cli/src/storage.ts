import { mkdir, readdir, readFile, stat, unlink, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { hasAgentStep, hasDownloadStep, loadRecipe, RecipeError, saveRecipe, tablesOf, type FieldType, type Recipe, type RecipeSummary, type StoragePort } from '@webscoop/core';
import { CliError } from './exit';

/** Whether a recipe reference is a path rather than a name in the recipes directory. */
export function isRecipePath(ref: string): boolean {
  return ref.includes('/') || ref.endsWith('.json') || ref.startsWith('.');
}

export interface ListedRecipe extends RecipeSummary {
  path: string;
  description?: string;
  tags?: string[];
  vars: { name: string; default?: string; description?: string }[];
  /** Every table in recipe order; a shorthand recipe lists one table named `items`. */
  tables: { name: string; description?: string; fields: { name: string; type: FieldType }[] }[];
  /** Every capture in recipe order; absent without captures. */
  captures?: { name: string; description?: string }[];
  /** True when a flow has an `agent` step; absent otherwise. */
  agent?: true;
  /** True when the recipe has a `downloads` output table; absent otherwise. */
  downloads?: true;
}

/** What a listing shows of a recipe beyond its file: descriptions, tags, variables, and tables. */
function catalogOf(recipe: Recipe): Pick<ListedRecipe, 'description' | 'tags' | 'vars' | 'tables' | 'captures' | 'agent' | 'downloads'> {
  return {
    ...(recipe.description ? { description: recipe.description } : {}),
    ...(recipe.tags && recipe.tags.length > 0 ? { tags: recipe.tags } : {}),
    vars: recipe.vars.map((v) => ({ name: v.name, ...(v.default !== undefined ? { default: v.default } : {}), ...(v.description ? { description: v.description } : {}) })),
    tables: tablesOf(recipe).map((t) => ({
      name: t.name,
      ...(t.description ? { description: t.description } : {}),
      fields: t.fields.map((f) => ({ name: f.name, type: f.type })),
    })),
    ...(recipe.captures ? { captures: recipe.captures.map((c) => ({ name: c.name, ...(c.description ? { description: c.description } : {}) })) } : {}),
    ...(hasAgentStep(recipe) ? { agent: true as const } : {}),
    ...(hasDownloadStep(recipe) ? { downloads: true as const } : {}),
  };
}

/** Recipes stored as `<name>.json` files in the recipes directory. */
export class FsStorage implements StoragePort {
  /** Problems found while listing, e.g. invalid recipe files. */
  readonly warnings: string[] = [];

  constructor(
    readonly recipesDir: string,
    private readonly cwd: string = process.cwd(),
  ) {}

  pathFor(ref: string): string {
    if (isRecipePath(ref)) return isAbsolute(ref) ? ref : resolve(this.cwd, ref);
    return join(this.recipesDir, `${ref}.json`);
  }

  async list(): Promise<ListedRecipe[]> {
    let entries: string[];
    try {
      entries = await readdir(this.recipesDir);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    }
    const out: ListedRecipe[] = [];
    for (const entry of entries.filter((e) => e.endsWith('.json')).sort()) {
      const path = join(this.recipesDir, entry);
      try {
        const [recipe, info] = await Promise.all([this.load(path), stat(path)]);
        out.push({ name: recipe.name, url: recipe.url, fieldCount: tablesOf(recipe).reduce((n, t) => n + t.fields.length, 0), modified: info.mtime, path, ...catalogOf(recipe) });
      } catch (error) {
        this.warnings.push(error instanceof CliError ? error.message : `${path}: ${(error as Error).message}`);
      }
    }
    return out;
  }

  async load(ref: string): Promise<Recipe> {
    const path = this.pathFor(ref);
    let text: string;
    try {
      text = await readFile(path, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        throw new CliError(
          isRecipePath(ref) ? `recipe file not found: ${path}` : `no recipe named "${ref}" in ${this.recipesDir}`,
        );
      }
      throw error;
    }
    try {
      return loadRecipe(text, path);
    } catch (error) {
      if (error instanceof RecipeError) throw new CliError(error.format());
      throw error;
    }
  }

  /** Load a recipe by name or path, returning `null` when the file does not exist. */
  async tryLoad(ref: string): Promise<Recipe | null> {
    const path = this.pathFor(ref);
    let text: string;
    try {
      text = await readFile(path, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
    try {
      return loadRecipe(text, path);
    } catch (error) {
      if (error instanceof RecipeError) throw new CliError(error.format());
      throw error;
    }
  }

  async save(recipe: Recipe): Promise<void> {
    await this.saveTo(join(this.recipesDir, `${recipe.name}.json`), recipe);
  }

  /** Write a recipe to an explicit path, such as the file a recipe was loaded from. */
  async saveTo(path: string, recipe: Recipe): Promise<string> {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, saveRecipe(recipe));
    return path;
  }

  /** Remove a recipe file by name or path. */
  async delete(ref: string): Promise<void> {
    const path = this.pathFor(ref);
    try {
      await unlink(path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        throw new CliError(
          isRecipePath(ref) ? `recipe file not found: ${path}` : `no recipe named "${ref}" in ${this.recipesDir}`,
        );
      }
      throw error;
    }
  }
}
