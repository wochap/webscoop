import type { z } from 'zod';
import { templateProblem, templateVariables } from '../template';
import { RecipeSchema, type Recipe } from './schema';
import { tablesOf } from './tables';

export interface ValidationError {
  /** JSON path of the offending value, e.g. `$.fields[1].type`. */
  path: string;
  message: string;
}

export type ValidationResult =
  | { ok: true; recipe: Recipe; errors: [] }
  | { ok: false; errors: ValidationError[] };

export function jsonPath(segments: readonly PropertyKey[]): string {
  let path = '$';
  for (const segment of segments) {
    if (typeof segment === 'number') path += `[${segment}]`;
    else if (typeof segment === 'string' && /^[A-Za-z_$][\w$]*$/.test(segment)) path += `.${segment}`;
    else path += `[${JSON.stringify(String(segment))}]`;
  }
  return path;
}

function zodErrors(error: z.ZodError): ValidationError[] {
  return error.issues.map((issue) => ({ path: jsonPath(issue.path), message: issue.message }));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Field checks within one table: unique names, one key at most, `item` scope only with an item block, and sub-recipe bindings. */
function fieldErrors(
  fields: unknown[],
  hasItem: boolean,
  at: (string | number)[],
  declaredVars: ReadonlySet<string>,
  table?: string,
): ValidationError[] {
  const errors: ValidationError[] = [];
  const seen = new Map<string, number>();
  const fieldTypes = new Map<string, unknown>();
  const keys: number[] = [];
  const where = table === undefined ? 'the recipe has' : `table "${table}" has`;
  fields.forEach((field, index) => {
    if (!isRecord(field)) return;
    if (typeof field.name === 'string' && !fieldTypes.has(field.name)) {
      fieldTypes.set(field.name, field.type);
    }
  });
  fields.forEach((field, index) => {
    if (!isRecord(field)) return;
    const name = typeof field.name === 'string' ? field.name : `#${index}`;
    if (field.scope === 'item' && !hasItem) {
      errors.push({
        path: jsonPath([...at, index, 'scope']),
        message: `field "${name}" has scope item but ${where} no item block`,
      });
    }
    if (typeof field.name === 'string') {
      if (seen.has(field.name)) {
        errors.push({
          path: jsonPath([...at, index, 'name']),
          message: `duplicate field name "${field.name}" (first declared at ${jsonPath([...at, seen.get(field.name)!])})`,
        });
      } else {
        seen.set(field.name, index);
      }
    }
    if (field.key === true) keys.push(index);

    if (field.type === 'recipe') {
      if (isRecord(field.overrideUrl) && typeof field.overrideUrl.field === 'string') {
        const ref = field.overrideUrl.field;
        if (!fieldTypes.has(ref)) {
          errors.push({
            path: jsonPath([...at, index, 'overrideUrl', 'field']),
            message: `recipe field "${name}" references unknown sibling field "${ref}"`,
          });
        } else if (fieldTypes.get(ref) === 'recipe') {
          errors.push({
            path: jsonPath([...at, index, 'overrideUrl', 'field']),
            message: `recipe field "${name}" cannot reference recipe field "${ref}"`,
          });
        }
      }
      if (isRecord(field.vars)) {
        for (const [childVar, binding] of Object.entries(field.vars)) {
          if (isRecord(binding) && typeof binding.field === 'string') {
            const ref = binding.field;
            if (!fieldTypes.has(ref)) {
              errors.push({
                path: jsonPath([...at, index, 'vars', childVar, 'field']),
                message: `recipe field "${name}" var "${childVar}" references unknown sibling field "${ref}"`,
              });
            } else if (fieldTypes.get(ref) === 'recipe') {
              errors.push({
                path: jsonPath([...at, index, 'vars', childVar, 'field']),
                message: `recipe field "${name}" var "${childVar}" cannot reference recipe field "${ref}"`,
              });
            }
          } else if (isRecord(binding) && typeof binding.var === 'string') {
            const ref = binding.var;
            if (!declaredVars.has(ref)) {
              errors.push({
                path: jsonPath([...at, index, 'vars', childVar, 'var']),
                message: `recipe field "${name}" var "${childVar}" references undeclared parent variable "${ref}"`,
              });
            }
          }
        }
      }
    }
  });
  for (const index of keys.slice(1)) {
    errors.push({
      path: jsonPath([...at, index, 'key']),
      message: `only one field may set key: true (already set at ${jsonPath([...at, keys[0]!])})`,
    });
  }
  return errors;
}

/**
 * Checks that span several parts of the document. They run on the raw input so
 * they still report when the structural schema also fails.
 */
function crossFieldErrors(input: Record<string, unknown>): ValidationError[] {
  const errors: ValidationError[] = [];

  if (Array.isArray(input.tags)) {
    const seenTags = new Map<string, number>();
    input.tags.forEach((tag, index) => {
      if (typeof tag !== 'string') return;
      if (seenTags.has(tag)) {
        errors.push({
          path: jsonPath(['tags', index]),
          message: `duplicate tag "${tag}" (first declared at ${jsonPath(['tags', seenTags.get(tag)!])})`,
        });
      } else {
        seenTags.set(tag, index);
      }
    });
  }

  const declared = new Set(
    Array.isArray(input.vars)
      ? input.vars.filter(isRecord).map((v) => v.name).filter((n): n is string => typeof n === 'string')
      : [],
  );
  const secrets = new Set<string>();
  const pathVars = new Set<string>();
  if (Array.isArray(input.vars)) {
    input.vars.forEach((v, index) => {
      if (!isRecord(v) || typeof v.name !== 'string') return;
      if (v.type === 'path') pathVars.add(v.name);
      if (v.secret !== true) return;
      secrets.add(v.name);
      if (v.default !== undefined) {
        errors.push({ path: jsonPath(['vars', index, 'default']), message: `secret variable "${v.name}" cannot have a default` });
      }
    });
  }
  if (typeof input.url === 'string') {
    const problem = templateProblem(input.url);
    if (problem) errors.push({ path: '$.url', message: problem });
    for (const name of templateVariables(input.url)) {
      if (!declared.has(name)) {
        errors.push({ path: '$.url', message: `template variable "${name}" is not declared under vars` });
      } else if (secrets.has(name)) {
        errors.push({ path: '$.url', message: `secret variable "${name}" cannot be used in the url` });
      }
    }
  }

  const hasTables = input.tables !== undefined;
  if (hasTables && (input.fields !== undefined || input.item !== undefined)) {
    const both = [input.fields !== undefined ? 'fields' : null, input.item !== undefined ? 'item' : null].filter(Boolean).join(' and ');
    errors.push({ path: '$.tables', message: `a recipe declares either tables or top level item and fields, not both (found tables and ${both})` });
  }
  if (!hasTables && input.item !== undefined && input.fields === undefined) {
    errors.push({ path: '$.fields', message: 'a recipe with an item block needs at least one field' });
  }
  for (const key of ['steps', 'pagination'] as const) {
    if (input[key] !== undefined) {
      errors.push({
        path: jsonPath([key]),
        message:
          key === 'steps'
            ? 'steps are not a top level key in schema version 2; put them in a flow under flows and place it in sequence'
            : 'pagination is not a top level key in schema version 2; it lives in the sequence as a paginate block',
      });
    }
  }
  const nested = (owner: unknown, at: (string | number)[], what: string) => {
    if (isRecord(owner) && isRecord(owner.frame) && owner.frame.frame !== undefined) {
      errors.push({ path: jsonPath([...at, 'frame', 'frame']), message: `${what} has a frame inside its frame; nested iframes are not supported` });
    }
  };
  if (input.tables === undefined) nested(input, [], 'the recipe');
  if (Array.isArray(input.tables)) {
    input.tables.forEach((table, index) => nested(table, ['tables', index], `table "${isRecord(table) && typeof table.name === 'string' ? table.name : `#${index}`}"`));
  }
  if (Array.isArray(input.flows)) {
    input.flows.forEach((flow, f) => {
      if (!isRecord(flow)) return;
      const name = typeof flow.name === 'string' ? flow.name : `#${f}`;
      if (isRecord(flow.trigger)) nested(flow.trigger.appears, ['flows', f, 'trigger', 'appears'], `the trigger of flow "${name}"`);
      if (Array.isArray(flow.steps)) {
        flow.steps.forEach((step, index) => nested(isRecord(step) ? step.target : undefined, ['flows', f, 'steps', index, 'target'], `flow "${name}" step ${index}`));
      }
    });
  }
  if (Array.isArray(input.sequence)) {
    input.sequence.forEach((block, index) => {
      if (isRecord(block) && isRecord(block.paginate)) nested(block.paginate.target, ['sequence', index, 'paginate', 'target'], 'the paginate target');
    });
  }
  if (Array.isArray(input.fields)) errors.push(...fieldErrors(input.fields, input.item !== undefined, ['fields'], declared));
  if (Array.isArray(input.tables)) {
    const names = new Map<string, number>();
    input.tables.forEach((table, index) => {
      if (!isRecord(table)) return;
      if (typeof table.name === 'string') {
        if (names.has(table.name)) {
          errors.push({
            path: jsonPath(['tables', index, 'name']),
            message: `duplicate table name "${table.name}" (first declared at ${jsonPath(['tables', names.get(table.name)!])})`,
          });
        } else {
          names.set(table.name, index);
        }
      }
      if (Array.isArray(table.fields)) {
        const label = typeof table.name === 'string' ? table.name : `#${index}`;
        errors.push(...fieldErrors(table.fields, table.item !== undefined, ['tables', index, 'fields'], declared, label));
      }
    });
  }

  errors.push(...flowErrors(input, declared, secrets, pathVars));
  errors.push(...sequenceErrors(input));
  errors.push(...captureErrors(input));

  return errors;
}

const flowName = (flow: unknown, index: number): string => (isRecord(flow) && typeof flow.name === 'string' ? flow.name : `#${index}`);

/** Flow checks: unique names, retries only on reactive flows, and the per-kind step rules. */
function flowErrors(
  input: Record<string, unknown>,
  declared: ReadonlySet<string>,
  secrets: ReadonlySet<string>,
  pathVars: ReadonlySet<string>,
): ValidationError[] {
  const errors: ValidationError[] = [];
  if (!Array.isArray(input.flows)) return errors;
  const names = new Map<string, number>();
  input.flows.forEach((flow, f) => {
    if (!isRecord(flow)) return;
    const name = flowName(flow, f);
    if (typeof flow.name === 'string') {
      if (names.has(flow.name)) {
        errors.push({ path: jsonPath(['flows', f, 'name']), message: `duplicate flow name "${flow.name}" (first declared at ${jsonPath(['flows', names.get(flow.name)!])})` });
      } else {
        names.set(flow.name, f);
      }
    }
    if (flow.trigger === undefined) {
      for (const key of ['maxRetries', 'recover'] as const) {
        if (flow[key] !== undefined) errors.push({ path: jsonPath(['flows', f, key]), message: `flow "${name}" sets ${key} but has no trigger; only reactive flows retry or recover` });
      }
    }
    if (!Array.isArray(flow.steps)) return;
    const seenIds = new Map<string, number>();
    flow.steps.forEach((step, index) => {
      if (!isRecord(step) || typeof step.kind !== 'string') return;
      const kind = step.kind;
      const at = (...rest: (string | number)[]) => jsonPath(['flows', f, 'steps', index, ...rest]);
      const what = `flow "${name}" step ${index} (${kind})`;
      if (typeof step.id === 'string') {
        if (seenIds.has(step.id)) {
          errors.push({ path: at('id'), message: `duplicate step id "${step.id}" in flow "${name}" (first declared at step ${seenIds.get(step.id)!})` });
        } else {
          seenIds.set(step.id, index);
        }
      }
      if (kind !== 'fill' && step.pickOption !== undefined) {
        errors.push({ path: at('pickOption'), message: `${what} sets pickOption, which only fill steps take` });
      }
      if (kind === 'agent' && step.generatedBy !== undefined) {
        errors.push({ path: at('generatedBy'), message: `${what} sets generatedBy, which agent steps cannot have` });
      }
      if (['click', 'fill', 'await-user'].includes(kind) && step.target === undefined) errors.push({ path: at('target'), message: `${what} needs a target` });
      if (['fill', 'press'].includes(kind) && step.value === undefined) errors.push({ path: at('value'), message: `${what} needs a value` });
      if (kind === 'wait') {
        const until = step.until;
        if (until === undefined) {
          if (step.target === undefined && !(typeof step.value === 'string' && /^\d+$/.test(step.value))) {
            errors.push({ path: at(), message: `${what} needs a target or a value in milliseconds` });
          } else if (step.target !== undefined && step.value !== undefined) {
            errors.push({ path: at('value'), message: `${what} cannot set both target and value` });
          }
        } else if (until === 'appears' || until === 'disappears') {
          if (step.target === undefined) errors.push({ path: at('target'), message: `${what} needs a target for until ${until}` });
          if (step.value !== undefined) errors.push({ path: at('value'), message: `${what} cannot set value with until ${until}` });
        } else if (until === 'networkidle') {
          if (step.target !== undefined) errors.push({ path: at('target'), message: `${what} cannot set target with until networkidle` });
          if (step.value !== undefined) errors.push({ path: at('value'), message: `${what} cannot set value with until networkidle` });
        } else if (until === 'response') {
          if (step.target !== undefined) errors.push({ path: at('target'), message: `${what} cannot set target with until response` });
          if (typeof step.value !== 'string' || step.value === '') {
            errors.push({ path: at('value'), message: `${what} needs a response URL regex in value` });
          } else {
            try {
              new RegExp(step.value);
            } catch (error) {
              errors.push({ path: at('value'), message: `${what} has invalid response regex: ${error instanceof Error ? error.message : String(error)}` });
            }
          }
        } else {
          errors.push({ path: at('until'), message: `${what} accepts until: appears, disappears, networkidle, or response` });
        }
      }
      if (kind === 'await-user' && step.until !== 'appears' && step.until !== 'disappears') {
        errors.push({ path: at('until'), message: `${what} needs until: appears or disappears` });
      }
      if (kind !== 'wait' && kind !== 'await-user' && kind !== 'agent' && step.until !== undefined) {
        errors.push({ path: at('until'), message: `${what} sets until, which only wait, await-user, and agent steps take` });
      }
      if (kind === 'agent') {
        if (step.until !== undefined && step.until !== 'download' && step.until !== 'appears' && step.until !== 'disappears') {
          errors.push({ path: at('until'), message: `${what} accepts until: download, appears, or disappears` });
        }
        const watches = step.until === 'appears' || step.until === 'disappears';
        if (watches && step.target === undefined) errors.push({ path: at('target'), message: `${what} needs a target for until ${step.until}` });
        if (!watches && step.target !== undefined) errors.push({ path: at('target'), message: `${what} declares a target; an agent step has a target only with until appears or disappears` });
        if (typeof step.goal !== 'string' || step.goal.trim() === '') errors.push({ path: at('goal'), message: `${what} needs a goal` });
      } else {
        for (const key of ['goal', 'llm', 'maxTurns', 'scope', 'submit'] as const) {
          if (step[key] !== undefined) errors.push({ path: at(key), message: `${what} sets ${key}, which only agent steps take` });
        }
      }
      if (kind === 'agent' && typeof step.goal === 'string') {
        for (const variable of templateVariables(step.goal)) {
          if (!declared.has(variable)) errors.push({ path: at('goal'), message: `template variable "${variable}" is not declared under vars` });
        }
      }
      if ((kind === 'fill' || kind === 'download' || kind === 'agent') && typeof step.value === 'string') {
        for (const variable of templateVariables(step.value)) {
          if (!declared.has(variable)) errors.push({ path: at('value'), message: `template variable "${variable}" is not declared under vars` });
        }
      }
      if (isRecord(step.target) && Array.isArray(step.target.selectors)) {
        step.target.selectors.forEach((cand, cIndex) => {
          if (!isRecord(cand) || typeof cand.value !== 'string') return;
          for (const variable of templateVariables(cand.value)) {
            const cPath = at('target', 'selectors', cIndex, 'value');
            if (!declared.has(variable)) {
              errors.push({ path: cPath, message: `${what} target selector uses undeclared variable "${variable}"` });
            } else if (secrets.has(variable)) {
              errors.push({ path: cPath, message: `${what} target selector cannot use secret variable "${variable}"` });
            } else if (pathVars.has(variable)) {
              errors.push({ path: cPath, message: `${what} target selector cannot use path variable "${variable}"` });
            }
          }
        });
      }
    });
  });
  if (hasDownloadStep(input) && Array.isArray(input.tables)) {
    input.tables.forEach((table, index) => {
      if (isRecord(table) && table.name === DOWNLOADS_TABLE) {
        errors.push({ path: jsonPath(['tables', index, 'name']), message: `table name "${DOWNLOADS_TABLE}" is reserved in a recipe with a download step` });
      }
    });
  }
  return errors;
}

/** The output table that lists files saved by `download` steps. */
export const DOWNLOADS_TABLE = 'downloads';

/** Whether any flow of a recipe document has an enabled `download` step. */
export function hasDownloadStep(input: unknown): boolean {
  if (!isRecord(input) || !Array.isArray(input.flows)) return false;
  return input.flows.some((flow) => isRecord(flow) && Array.isArray(flow.steps) && flow.steps.some((step) => isRecord(step) && step.disabled !== true && (step.kind === 'download' || (step.kind === 'agent' && step.until === 'download'))));
}

/** Whether any flow of a recipe document has an enabled `agent` step. */
export function hasAgentStep(input: unknown): boolean {
  if (!isRecord(input) || !Array.isArray(input.flows)) return false;
  return input.flows.some((flow) => isRecord(flow) && Array.isArray(flow.steps) && flow.steps.some((step) => isRecord(step) && step.disabled !== true && step.kind === 'agent'));
}

/** Capture checks: the regex compiles, names are unique and clash with no table or `downloads`. */
function captureErrors(input: Record<string, unknown>): ValidationError[] {
  const errors: ValidationError[] = [];
  const hasSequence = Array.isArray(input.sequence) && input.sequence.length > 0;
  const hasCaptures = Array.isArray(input.captures) && input.captures.length > 0;
  if (!hasSequence && !hasCaptures && (input.sequence === undefined || Array.isArray(input.sequence))) {
    errors.push({ path: '$.sequence', message: 'a sequence needs at least one block' });
  }
  if (!Array.isArray(input.captures)) return errors;
  const tables = new Set<string>();
  if (Array.isArray(input.tables)) for (const t of input.tables) if (isRecord(t) && typeof t.name === 'string') tables.add(t.name);
  if (!Array.isArray(input.tables) && input.fields !== undefined) tables.add('items');
  const names = new Map<string, number>();
  input.captures.forEach((capture, index) => {
    if (!isRecord(capture)) return;
    const name = typeof capture.name === 'string' ? capture.name : `#${index}`;
    if (typeof capture.match === 'string') {
      const problem = regexProblem(capture.match);
      if (problem) errors.push({ path: jsonPath(['captures', index, 'match']), message: `capture "${name}" match is not a valid regex: ${problem}` });
    }
    if (typeof capture.name !== 'string') return;
    const at = jsonPath(['captures', index, 'name']);
    if (capture.name === DOWNLOADS_TABLE) errors.push({ path: at, message: `capture "${capture.name}": the name "${DOWNLOADS_TABLE}" is reserved` });
    else if (tables.has(capture.name)) errors.push({ path: at, message: `capture name "${capture.name}" clashes with a table of the same name` });
    if (names.has(capture.name)) {
      errors.push({ path: at, message: `duplicate capture name "${capture.name}" (first declared at ${jsonPath(['captures', names.get(capture.name)!])})` });
    } else names.set(capture.name, index);
  });
  return errors;
}

/** The compile error of a regex source, or undefined when it compiles. */
export function regexProblem(source: string): string | undefined {
  try {
    new RegExp(source);
    return undefined;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

/** Sequence checks: blocks name known called flows and tables, each table once, one paginate block at the top level, everything used. */
function sequenceErrors(input: Record<string, unknown>): ValidationError[] {
  const errors: ValidationError[] = [];
  if (!Array.isArray(input.sequence)) return errors;
  const flows = new Map<string, Record<string, unknown>>();
  if (Array.isArray(input.flows)) for (const flow of input.flows) if (isRecord(flow) && typeof flow.name === 'string' && !flows.has(flow.name)) flows.set(flow.name, flow);
  const tables = new Map<string, Record<string, unknown>>();
  if (Array.isArray(input.tables)) {
    for (const table of input.tables) if (isRecord(table) && typeof table.name === 'string' && !tables.has(table.name)) tables.set(table.name, table);
  } else if (input.fields !== undefined) {
    tables.set('items', { name: 'items', ...(input.item !== undefined ? { item: input.item } : {}) });
  }
  const extracted = new Map<string, string>();
  const flaggedFirst = new Set<string>();
  const usedFlows = new Set<string>();
  let paginates = 0;

  const visit = (block: unknown, at: (string | number)[], inside: boolean) => {
    if (!isRecord(block)) return;
    const path = jsonPath(at);
    if (typeof block.flow === 'string') {
      const flow = flows.get(block.flow);
      if (!flow) errors.push({ path, message: `block names unknown flow "${block.flow}"` });
      else if (flow.trigger !== undefined) errors.push({ path, message: `flow "${block.flow}" is reactive; it runs when its trigger appears and cannot be placed in the sequence` });
      usedFlows.add(block.flow);
    } else if (typeof block.extract === 'string') {
      if (!tables.has(block.extract)) errors.push({ path, message: `block extracts unknown table "${block.extract}"` });
      const first = extracted.get(block.extract);
      if (first !== undefined) {
        errors.push({ path, message: `table "${block.extract}" is extracted more than once (first at ${first})` });
        if (!flaggedFirst.has(block.extract)) {
          flaggedFirst.add(block.extract);
          errors.push({ path: first, message: `table "${block.extract}" is extracted more than once (again at ${path})` });
        }
      } else extracted.set(block.extract, path);
    } else if (isRecord(block.paginate)) {
      if (inside) {
        errors.push({ path, message: 'a paginate block cannot be inside another paginate block' });
        return;
      }
      paginates++;
      if (paginates > 1) errors.push({ path, message: 'a sequence has at most one paginate block' });
      const settings = block.paginate;
      if ((settings.kind === 'next' || settings.kind === 'more') && settings.target === undefined) {
        errors.push({ path: jsonPath([...at, 'paginate', 'target']), message: `the paginate block of kind ${settings.kind} needs a target` });
      }
      if (settings.kind === 'url' && settings.param === undefined) {
        errors.push({ path: jsonPath([...at, 'paginate', 'param']), message: 'the paginate block of kind url needs a param' });
      }
      if (settings.timeoutMs !== undefined && (typeof settings.timeoutMs !== 'number' || !Number.isInteger(settings.timeoutMs) || settings.timeoutMs <= 0)) {
        errors.push({ path: jsonPath([...at, 'paginate', 'timeoutMs']), message: 'paginate timeoutMs must be a positive integer' });
      }
      const inner = Array.isArray(settings.do) ? settings.do : [];
      inner.forEach((child, i) => visit(child, [...at, 'paginate', 'do', i], true));
      if (typeof settings.table === 'string') {
        const table = tables.get(settings.table);
        const inDo = inner.some((child) => isRecord(child) && child.extract === settings.table);
        if (!table) errors.push({ path: jsonPath([...at, 'paginate', 'table']), message: `the driving table "${settings.table}" is not a table of the recipe` });
        else if (table.item === undefined) errors.push({ path: jsonPath([...at, 'paginate', 'table']), message: `the driving table "${settings.table}" has no item block` });
        else if (!inDo) errors.push({ path: jsonPath([...at, 'paginate', 'table']), message: `the driving table "${settings.table}" is not extracted in the paginate block's do` });
      }
    }
  };
  input.sequence.forEach((block, index) => visit(block, ['sequence', index], false));

  for (const name of tables.keys()) {
    if (!extracted.has(name)) errors.push({ path: '$.sequence', message: `table "${name}" is never extracted; add an extract block for it` });
  }
  for (const [name, flow] of flows) {
    if (flow.trigger === undefined && !usedFlows.has(name)) errors.push({ path: '$.sequence', message: `called flow "${name}" is never used; add a flow block for it or give it a trigger` });
  }
  return errors;
}

/** Validate a parsed recipe document, collecting every error instead of stopping at the first. */
export function validateRecipe(input: unknown): ValidationResult {
  if (!isRecord(input)) {
    return { ok: false, errors: [{ path: '$', message: 'a recipe must be a JSON object' }] };
  }
  const parsed = RecipeSchema.safeParse(input);
  const errors = [...(parsed.success ? [] : zodErrors(parsed.error)), ...crossFieldErrors(input)];
  if (errors.length > 0 || !parsed.success) return { ok: false, errors };
  return { ok: true, recipe: parsed.data, errors: [] };
}

/** Variables referenced by a recipe outside its `url` template (in step values, goals, and target selectors). */
export function nonUrlRecipeVariables(recipe: Recipe): Set<string> {
  const used = new Set<string>();
  for (const flow of recipe.flows) {
    for (const step of flow.steps) {
      if (step.disabled) continue;
      if (step.goal) for (const v of templateVariables(step.goal)) used.add(v);
      if (step.value) for (const v of templateVariables(step.value)) used.add(v);
      if (step.target) {
        for (const cand of step.target.selectors) {
          for (const v of templateVariables(cand.value)) used.add(v);
        }
      }
    }
  }
  for (const table of tablesOf(recipe)) {
    for (const field of table.fields) {
      if (field.type === 'recipe' && field.vars) {
        for (const binding of Object.values(field.vars)) {
          if (typeof binding === 'object' && 'var' in binding) used.add(binding.var);
        }
      }
    }
  }
  return used;
}

/** Validate that every `type: "recipe"` reference exists and forms an acyclic graph. */
export async function validateRecipeGraph(
  root: Recipe,
  loadByName: (name: string) => Promise<Recipe | null>,
): Promise<ValidationError[]> {
  const errors: ValidationError[] = [];
  const validated = new Set<string>();

  const walk = async (recipe: Recipe, stack: string[], isRoot: boolean): Promise<void> => {
    const tables = tablesOf(recipe);
    for (let t = 0; t < tables.length; t++) {
      const table = tables[t]!;
      for (let f = 0; f < table.fields.length; f++) {
        const field = table.fields[f]!;
        if (field.type !== 'recipe' || !field.recipe) continue;
        const targetName = field.recipe;
        const path = isRoot
          ? recipe.tables
            ? jsonPath(['tables', t, 'fields', f, 'recipe'])
            : jsonPath(['fields', f, 'recipe'])
          : jsonPath(['sub-recipe', recipe.name, table.name, field.name, 'recipe']);

        const cycleIdx = stack.indexOf(targetName);
        if (cycleIdx !== -1) {
          const cycle = [...stack.slice(cycleIdx), targetName].join(' -> ');
          errors.push({ path, message: `cyclic sub-recipe reference: ${cycle}` });
          continue;
        }
        if (validated.has(targetName)) continue;

        const child = await loadByName(targetName);
        if (!child) {
          errors.push({ path, message: `recipe field "${field.name}" references missing sub-recipe "${targetName}"` });
          continue;
        }
        await walk(child, [...stack, targetName], false);
        validated.add(targetName);
      }
    }
  };

  await walk(root, [root.name], true);
  return errors;
}
