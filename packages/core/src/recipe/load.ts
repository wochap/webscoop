import { SCHEMA_VERSION, type Flow, type Recipe, type RecipeField, type Step } from './schema';
import { validateRecipe, type ValidationError } from './validate';

export class RecipeError extends Error {
  constructor(
    readonly source: string,
    message: string,
    readonly errors: ValidationError[] = [],
  ) {
    super(`${source}: ${message}`);
    this.name = 'RecipeError';
  }

  /** Human readable, one error per line. */
  format(): string {
    if (this.errors.length === 0) return this.message;
    return [this.message, ...this.errors.map((e) => `  ${e.path}: ${e.message}`)].join('\n');
  }
}

/** How to rewrite a version 1 recipe by hand; there is no automatic migration. */
export const VERSION_1_GUIDANCE = [
  'schemaVersion 1 is no longer supported; rewrite the recipe as schemaVersion 3:',
  '  - place actions, extract, and paginate steps directly in top-level steps (or in reusable flows invoked with { "kind": "call", "flow": name })',
  '  - turn type and select steps into fill steps',
  '  - move pagination into a { "kind": "paginate", "mode": ..., "do": [...] } step inside steps',
  '  - extract every table with { "kind": "extract", "table": name }',
].join('\n');

/** How to rewrite a version 2 recipe by hand; there is no automatic migration. */
export const VERSION_2_GUIDANCE = [
  'schemaVersion 2 is no longer supported; rewrite the recipe as schemaVersion 3:',
  '  - replace top-level sequence with top-level steps',
  '  - turn { "flow": name } into { "kind": "call", "flow": name }',
  '  - turn { "extract": table } into { "kind": "extract", "table": table }',
  '  - turn { "paginate": { "kind": mode, "table": driving, "do": [...] } } into { "kind": "paginate", "mode": mode, "driving": driving, "do": [...] }',
].join('\n');

/** Parse and validate a recipe from JSON text or an already parsed value. */
export function loadRecipe(json: string | unknown, source = '<recipe>'): Recipe {
  let document: unknown = json;
  if (typeof json === 'string') {
    try {
      document = JSON.parse(json);
    } catch (error) {
      throw new RecipeError(source, `invalid JSON: ${(error as Error).message}`);
    }
  }
  if (typeof document !== 'object' || document === null || Array.isArray(document)) {
    throw new RecipeError(source, 'a recipe must be a JSON object');
  }
  const version = (document as Record<string, unknown>).schemaVersion;
  if (version === 1) throw new RecipeError(source, VERSION_1_GUIDANCE);
  if (version === 2) throw new RecipeError(source, VERSION_2_GUIDANCE);
  if (version !== SCHEMA_VERSION) {
    const found = version === undefined ? 'missing' : JSON.stringify(version);
    throw new RecipeError(source, `unsupported schemaVersion ${found}, expected ${SCHEMA_VERSION}`);
  }
  const result = validateRecipe(document);
  if (!result.ok) {
    const count = result.errors.length;
    throw new RecipeError(source, `invalid recipe (${count} error${count === 1 ? '' : 's'})`, result.errors);
  }
  return result.recipe;
}

/** A field as written: `fallback`, `hover`, and `self` are left out when false, `delayMs` when 0, and empty `selectors` when absent. */
function savedField(field: RecipeField): Partial<RecipeField> {
  const { fallback, hover, self, delayMs, selectors, ...rest } = field;
  return {
    ...rest,
    ...(selectors.length > 0 ? { selectors } : {}),
    ...(self ? { self } : {}),
    ...(fallback ? { fallback } : {}),
    ...(hover ? { hover } : {}),
    ...(delayMs !== undefined && delayMs > 0 ? { delayMs } : {}),
  };
}

/** A step as written: `disabled` and `pickOption` are left out when false; child step lists are cleaned recursively. */
function savedStep(step: Step): Record<string, unknown> {
  if (step.kind === 'each') {
    const { disabled, do: body, ...rest } = step;
    return { ...rest, ...(disabled ? { disabled } : {}), do: body.map(savedStep) };
  }
  if (step.kind === 'if') {
    const { disabled, then: thenSteps, else: elseSteps, ...rest } = step;
    return {
      ...rest,
      ...(disabled ? { disabled } : {}),
      then: thenSteps.map(savedStep),
      ...(elseSteps && elseSteps.length > 0 ? { else: elseSteps.map(savedStep) } : {}),
    };
  }
  if (step.kind === 'paginate') {
    const { disabled, do: body, ...rest } = step;
    return { ...rest, ...(disabled ? { disabled } : {}), do: body.map(savedStep) };
  }
  if (step.kind === 'extract' || step.kind === 'call') {
    const { disabled, ...rest } = step;
    return { ...rest, ...(disabled ? { disabled } : {}) };
  }
  const { disabled, pickOption, ...rest } = step;
  return { ...rest, ...(disabled ? { disabled } : {}), ...(pickOption ? { pickOption } : {}) };
}

function savedFlow(flow: Flow) {
  return { ...flow, steps: flow.steps.map(savedStep) };
}

/** Serialize a recipe as stable, human editable JSON. Empty `lists`, `flows`, and `tags` and false flags are left out. */
export function saveRecipe(recipe: Recipe): string {
  const { lists, flows, tags, steps, ...rest } = recipe;
  const out = {
    ...rest,
    ...(tags && tags.length > 0 ? { tags } : {}),
    ...(lists.length > 0 ? { lists } : {}),
    ...(recipe.fields ? { fields: recipe.fields.map(savedField) } : {}),
    ...(recipe.tables ? { tables: recipe.tables.map((t) => ({ ...t, fields: t.fields.map(savedField) })) } : {}),
    ...(flows.length > 0 ? { flows: flows.map(savedFlow) } : {}),
    steps: steps.map(savedStep),
  };
  return `${JSON.stringify(out, null, 2)}\n`;
}
