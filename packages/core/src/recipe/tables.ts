import type { ListDef, Recipe, RecipeTable } from './schema';

/** Name of the single table a shorthand recipe (top level `item`/`list` and `fields`) stands for. */
export const SHORTHAND_TABLE = 'items';

/** Whether a table sources rows from a list (either a named `list` or an inline `item` block). */
export function isListBacked(table: Pick<RecipeTable, 'item' | 'list'>): boolean {
  return table.item !== undefined || table.list !== undefined;
}

/** Look up a top-level named list by name. */
export function listByName(recipe: Pick<Recipe, 'lists'>, name: string): ListDef | undefined {
  return recipe.lists.find((l) => l.name === name);
}

/** Every table of the recipe, in recipe order; the shorthand form is one table named `items`, and a recipe with neither has none. */
export function tablesOf(recipe: Pick<Recipe, 'item' | 'list' | 'fields' | 'tables' | 'frame'>): RecipeTable[] {
  if (recipe.tables) return recipe.tables;
  if (!recipe.fields) return [];
  return [
    {
      name: SHORTHAND_TABLE,
      ...(recipe.frame ? { frame: recipe.frame } : {}),
      ...(recipe.list ? { list: recipe.list } : {}),
      ...(recipe.item ? { item: recipe.item } : {}),
      fields: recipe.fields ?? [],
    },
  ];
}

/** Index of the primary table: the first list-backed table, or -1 when no table is list-backed. */
export function primaryTableIndex(tables: readonly Pick<RecipeTable, 'item' | 'list'>[]): number {
  return tables.findIndex((t) => isListBacked(t));
}

/** The recipe with its tables replaced, in the form it was written in: a shorthand recipe stays shorthand. */
export function withTables(recipe: Recipe, tables: RecipeTable[]): Recipe {
  if (recipe.tables) return { ...recipe, tables };
  // Assigning existing keys keeps their place, so a written back file changes only where it must.
  const [table] = tables;
  return {
    ...recipe,
    ...(table?.list ? { list: table.list } : {}),
    ...(table?.item ? { item: table.item } : {}),
    ...(table?.frame ? { frame: table.frame } : {}),
    fields: table?.fields ?? [],
  };
}
