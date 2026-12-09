import type { z } from 'zod';
import { VARIABLE, templateProblem, templateVariables } from '../template';
import { RecipeSchema, isSelectorTarget, type Recipe, type Step } from './schema';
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

function stripDollar(ref: string): string {
  return ref.startsWith('$') ? ref.slice(1) : ref;
}

/** Recursively check whether any enabled step in a raw step tree satisfies `pred`. */
function rawStepsSome(steps: unknown, pred: (step: Record<string, unknown>) => boolean): boolean {
  if (!Array.isArray(steps)) return false;
  for (const step of steps) {
    if (!isRecord(step) || step.disabled === true) continue;
    if (pred(step)) return true;
    if (rawStepsSome(step.do, pred)) return true;
    if (rawStepsSome(step.then, pred)) return true;
    if (rawStepsSome(step.else, pred)) return true;
  }
  return false;
}

/** Field checks within one table: unique names, one key at most, `item` scope only when list-backed, `value` template syntax, and sub-recipe bindings. */
function fieldErrors(
  fields: unknown[],
  listBacked: boolean,
  at: (string | number)[],
  declaredVars: ReadonlySet<string>,
  table?: string,
): ValidationError[] {
  const errors: ValidationError[] = [];
  const seen = new Map<string, number>();
  const fieldTypes = new Map<string, unknown>();
  const keys: number[] = [];
  const where = table === undefined ? 'the recipe has' : `table "${table}" has`;
  fields.forEach((field) => {
    if (!isRecord(field)) return;
    if (typeof field.name === 'string' && !fieldTypes.has(field.name)) {
      fieldTypes.set(field.name, field.type);
    }
  });
  fields.forEach((field, index) => {
    if (!isRecord(field)) return;
    const name = typeof field.name === 'string' ? field.name : `#${index}`;
    if (field.scope === 'item' && !listBacked) {
      errors.push({
        path: jsonPath([...at, index, 'scope']),
        message: `field "${name}" has scope item but ${where} no list or item block`,
      });
    }
    if (typeof field.value === 'string') {
      const stripped = field.value.replace(VARIABLE, '1');
      const brace = stripped.search(/[{}]/);
      if (brace !== -1) {
        errors.push({
          path: jsonPath([...at, index, 'value']),
          message: `field "${name}" value has unmatched "${stripped[brace]}" (variables look like {name})`,
        });
      }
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

interface ScopeCtx {
  elements: ReadonlySet<string>;
  indices: ReadonlySet<string>;
}

const EMPTY_SCOPE: ScopeCtx = { elements: new Set(), indices: new Set() };

interface TreeValidationEnv {
  declared: ReadonlySet<string>;
  secrets: ReadonlySet<string>;
  pathVars: ReadonlySet<string>;
  lists: ReadonlyMap<string, Record<string, unknown>>;
  tables: ReadonlyMap<string, Record<string, unknown>>;
  flows: ReadonlyMap<string, { flow: Record<string, unknown>; index: number }>;
  errors: ValidationError[];
  extractedTables: Set<string>;
  usedFlows: Set<string>;
  urlPaginateCount: number;
}

function checkNestedFrame(owner: unknown, at: (string | number)[], what: string, errors: ValidationError[]): void {
  if (isRecord(owner) && isRecord(owner.frame) && owner.frame.frame !== undefined) {
    errors.push({ path: jsonPath([...at, 'frame', 'frame']), message: `${what} has a frame inside its frame; nested iframes are not supported` });
  }
}

function checkTarget(
  target: unknown,
  at: (string | number)[],
  what: string,
  env: TreeValidationEnv,
  scope: ScopeCtx | null,
): void {
  if (!isRecord(target)) return;
  if (typeof target.ref === 'string') {
    if (scope !== null) {
      const name = stripDollar(target.ref);
      if (!scope.elements.has(name)) {
        env.errors.push({
          path: jsonPath([...at, 'ref']),
          message: `${what} references out-of-scope loop variable "${target.ref}"`,
        });
      }
    }
    return;
  }
  checkNestedFrame(target, at, what, env.errors);
  if (typeof target.within === 'string' && scope !== null) {
    const name = stripDollar(target.within);
    if (!scope.elements.has(name)) {
      env.errors.push({
        path: jsonPath([...at, 'within']),
        message: `${what} scopes within out-of-scope loop variable "${target.within}"`,
      });
    }
  }
  if (Array.isArray(target.selectors)) {
    target.selectors.forEach((cand, cIndex) => {
      if (!isRecord(cand) || typeof cand.value !== 'string') return;
      for (const variable of templateVariables(cand.value)) {
        const cPath = jsonPath([...at, 'selectors', cIndex, 'value']);
        const known = env.declared.has(variable) || (scope !== null && scope.indices.has(variable));
        if (!known && scope !== null) {
          env.errors.push({ path: cPath, message: `${what} target selector uses undeclared variable "${variable}"` });
        } else if (env.secrets.has(variable)) {
          env.errors.push({ path: cPath, message: `${what} target selector cannot use secret variable "${variable}"` });
        } else if (env.pathVars.has(variable)) {
          env.errors.push({ path: cPath, message: `${what} target selector cannot use path variable "${variable}"` });
        }
      }
    });
  }
}

function checkCondition(
  cond: unknown,
  at: (string | number)[],
  what: string,
  env: TreeValidationEnv,
  scope: ScopeCtx | null,
): void {
  if (!isRecord(cond) || typeof cond.kind !== 'string') return;
  if (cond.kind === 'and' || cond.kind === 'or') {
    if (Array.isArray(cond.conditions)) {
      cond.conditions.forEach((sub, i) => checkCondition(sub, [...at, 'conditions', i], what, env, scope));
    }
    return;
  }
  if (cond.kind === 'not') {
    checkCondition(cond.condition, [...at, 'condition'], what, env, scope);
    return;
  }
  if (typeof cond.list === 'string' && !env.lists.has(cond.list)) {
    env.errors.push({ path: jsonPath([...at, 'list']), message: `${what} condition references unknown list "${cond.list}"` });
  }
  if (typeof cond.ref === 'string' && scope !== null) {
    const name = stripDollar(cond.ref);
    if (!scope.elements.has(name)) {
      env.errors.push({ path: jsonPath([...at, 'ref']), message: `${what} condition references out-of-scope loop variable "${cond.ref}"` });
    }
  }
  if (typeof cond.within === 'string' && scope !== null) {
    const name = stripDollar(cond.within);
    if (!scope.elements.has(name)) {
      env.errors.push({ path: jsonPath([...at, 'within']), message: `${what} condition scopes within out-of-scope loop variable "${cond.within}"` });
    }
  }
  if (isRecord(cond.target)) {
    checkTarget(cond.target, [...at, 'target'], `${what} condition`, env, scope);
  }
  if ((cond.kind === 'text' || cond.kind === 'attr') && cond.op === 'matches' && typeof cond.value === 'string') {
    const problem = regexProblem(cond.value);
    if (problem) {
      env.errors.push({ path: jsonPath([...at, 'value']), message: `${what} condition has invalid regex: ${problem}` });
    }
  }
}

function checkStepSyntax(
  step: Record<string, unknown>,
  at: (string | number)[],
  stepPath: string,
  ownerLabel: string,
  env: TreeValidationEnv,
  seenIds: Map<string, string>,
): void {
  if (typeof step.kind !== 'string') return;
  const kind = step.kind;
  const pathOf = (...rest: (string | number)[]) => jsonPath([...at, ...rest]);
  const what = `${ownerLabel} step ${stepPath} (${kind})`;

  if (typeof step.id === 'string') {
    if (seenIds.has(step.id)) {
      env.errors.push({
        path: pathOf('id'),
        message: `duplicate step id "${step.id}" in ${ownerLabel} (first declared at step ${seenIds.get(step.id)!})`,
      });
    } else {
      seenIds.set(step.id, stepPath);
    }
  }

  const isAction = ['click', 'fill', 'press', 'wait', 'await-user', 'download', 'agent'].includes(kind);
  if (!isAction) {
    if (kind === 'each') {
      if (typeof step.list === 'string' && !env.lists.has(step.list)) {
        env.errors.push({ path: pathOf('list'), message: `${what} references unknown list "${step.list}"` });
      }
      if (Array.isArray(step.do)) {
        step.do.forEach((child, i) => {
          if (isRecord(child)) checkStepSyntax(child, [...at, 'do', i], `${stepPath}.${i + 1}`, ownerLabel, env, seenIds);
        });
      }
    } else if (kind === 'if') {
      checkCondition(step.condition, [...at, 'condition'], what, env, null);
      if (Array.isArray(step.then)) {
        step.then.forEach((child, i) => {
          if (isRecord(child)) checkStepSyntax(child, [...at, 'then', i], `${stepPath}.${i + 1}`, ownerLabel, env, seenIds);
        });
      }
      if (Array.isArray(step.else)) {
        step.else.forEach((child, i) => {
          if (isRecord(child)) checkStepSyntax(child, [...at, 'else', i], `${stepPath}.else.${i + 1}`, ownerLabel, env, seenIds);
        });
      }
    } else if (kind === 'paginate') {
      if ((step.mode === 'next' || step.mode === 'more') && step.target === undefined) {
        env.errors.push({ path: pathOf('target'), message: `${what} of mode ${String(step.mode)} needs a target` });
      }
      if (step.mode === 'url' && step.param === undefined) {
        env.errors.push({ path: pathOf('param'), message: `${what} of mode url needs a param` });
      }
      if (isRecord(step.target)) {
        checkTarget(step.target, [...at, 'target'], what, env, null);
      }
      if (typeof step.driving === 'string') {
        const list = env.lists.get(step.driving);
        const table = env.tables.get(step.driving);
        if (!list && !table) {
          env.errors.push({ path: pathOf('driving'), message: `${what} driving target "${step.driving}" is not a declared list or table` });
        } else if (!list && table && table.item === undefined && table.list === undefined) {
          env.errors.push({ path: pathOf('driving'), message: `${what} driving table "${step.driving}" has no list or item block` });
        }
      }
      if (Array.isArray(step.do)) {
        step.do.forEach((child, i) => {
          if (isRecord(child)) checkStepSyntax(child, [...at, 'do', i], `${stepPath}.${i + 1}`, ownerLabel, env, seenIds);
        });
      }
    } else if (kind === 'extract') {
      if (typeof step.table === 'string' && !env.tables.has(step.table)) {
        env.errors.push({ path: pathOf('table'), message: `${what} extracts unknown table "${step.table}"` });
      }
    } else if (kind === 'call') {
      if (typeof step.flow === 'string') {
        const entry = env.flows.get(step.flow);
        if (!entry) {
          env.errors.push({ path: pathOf('flow'), message: `${what} names unknown flow "${step.flow}"` });
        } else if (entry.flow.trigger !== undefined) {
          env.errors.push({ path: pathOf('flow'), message: `${what}: flow "${step.flow}" is reactive and cannot be called` });
        }
      }
    }
    return;
  }

  if (kind !== 'fill' && step.pickOption !== undefined) {
    env.errors.push({ path: pathOf('pickOption'), message: `${what} sets pickOption, which only fill steps take` });
  }
  if (kind === 'agent' && step.generatedBy !== undefined) {
    env.errors.push({ path: pathOf('generatedBy'), message: `${what} sets generatedBy, which agent steps cannot have` });
  }
  if (['click', 'fill', 'await-user'].includes(kind) && step.target === undefined) {
    env.errors.push({ path: pathOf('target'), message: `${what} needs a target` });
  }
  if (['fill', 'press'].includes(kind) && step.value === undefined) {
    env.errors.push({ path: pathOf('value'), message: `${what} needs a value` });
  }
  if (kind === 'wait') {
    const until = step.until;
    if (until === undefined) {
      if (step.target === undefined && !(typeof step.value === 'string' && /^\d+$/.test(step.value))) {
        env.errors.push({ path: pathOf(), message: `${what} needs a target or a value in milliseconds` });
      } else if (step.target !== undefined && step.value !== undefined) {
        env.errors.push({ path: pathOf('value'), message: `${what} cannot set both target and value` });
      }
    } else if (until === 'appears' || until === 'disappears') {
      if (step.target === undefined) env.errors.push({ path: pathOf('target'), message: `${what} needs a target for until ${until}` });
      if (step.value !== undefined) env.errors.push({ path: pathOf('value'), message: `${what} cannot set value with until ${until}` });
    } else if (until === 'networkidle') {
      if (step.target !== undefined) env.errors.push({ path: pathOf('target'), message: `${what} cannot set target with until networkidle` });
      if (step.value !== undefined) env.errors.push({ path: pathOf('value'), message: `${what} cannot set value with until networkidle` });
    } else if (until === 'response') {
      if (step.target !== undefined) env.errors.push({ path: pathOf('target'), message: `${what} cannot set target with until response` });
      if (typeof step.value !== 'string' || step.value === '') {
        env.errors.push({ path: pathOf('value'), message: `${what} needs a response URL regex in value` });
      } else {
        const problem = regexProblem(step.value);
        if (problem) env.errors.push({ path: pathOf('value'), message: `${what} has invalid response regex: ${problem}` });
      }
    } else {
      env.errors.push({ path: pathOf('until'), message: `${what} accepts until: appears, disappears, networkidle, or response` });
    }
  }
  if (kind === 'await-user' && step.until !== 'appears' && step.until !== 'disappears') {
    env.errors.push({ path: pathOf('until'), message: `${what} needs until: appears or disappears` });
  }
  if (kind !== 'wait' && kind !== 'await-user' && kind !== 'agent' && step.until !== undefined) {
    env.errors.push({ path: pathOf('until'), message: `${what} sets until, which only wait, await-user, and agent steps take` });
  }
  if (kind === 'agent') {
    if (step.until !== undefined && step.until !== 'download' && step.until !== 'appears' && step.until !== 'disappears') {
      env.errors.push({ path: pathOf('until'), message: `${what} accepts until: download, appears, or disappears` });
    }
    const watches = step.until === 'appears' || step.until === 'disappears';
    if (watches && step.target === undefined) env.errors.push({ path: pathOf('target'), message: `${what} needs a target for until ${String(step.until)}` });
    if (!watches && step.target !== undefined) env.errors.push({ path: pathOf('target'), message: `${what} declares a target; an agent step has a target only with until appears or disappears` });
    if (typeof step.goal !== 'string' || step.goal.trim() === '') env.errors.push({ path: pathOf('goal'), message: `${what} needs a goal` });
  } else {
    for (const key of ['goal', 'llm', 'maxTurns', 'scope', 'submit'] as const) {
      if (step[key] !== undefined) env.errors.push({ path: pathOf(key), message: `${what} sets ${key}, which only agent steps take` });
    }
  }
  if (isRecord(step.target)) {
    checkNestedFrame(step.target, [...at, 'target'], what, env.errors);
  }
}

/** Validate loop scopes, index bindings, `extract` table compatibility, `url` paginate placement, and `call` acyclicity. */
function checkStepScope(
  steps: unknown,
  at: (string | number)[],
  prefix: string,
  ownerLabel: string,
  env: TreeValidationEnv,
  scope: ScopeCtx,
  depth: number,
  inFlow: boolean,
  flowStack: readonly string[],
): void {
  if (!Array.isArray(steps)) return;
  steps.forEach((raw, index) => {
    if (!isRecord(raw) || typeof raw.kind !== 'string') return;
    const stepAt = [...at, index];
    const stepPath = prefix ? `${prefix}.${index + 1}` : `${index + 1}`;
    const what = `${ownerLabel} step ${stepPath} (${raw.kind})`;

    if (raw.kind === 'each') {
      if (typeof raw.within === 'string') {
        const parent = stripDollar(raw.within);
        if (!scope.elements.has(parent)) {
          env.errors.push({
            path: jsonPath([...stepAt, 'within']),
            message: `${what} references out-of-scope loop variable "${raw.within}"`,
          });
        }
      }
      const nextElements = new Set(scope.elements);
      const nextIndices = new Set(scope.indices);
      if (typeof raw.as === 'string') {
        if (scope.elements.has(raw.as) || scope.indices.has(raw.as) || env.declared.has(raw.as)) {
          env.errors.push({
            path: jsonPath([...stepAt, 'as']),
            message: `${what} loop variable "${raw.as}" shadows an already-bound variable`,
          });
        }
        nextElements.add(raw.as);
      }
      if (typeof raw.index === 'string') {
        if (scope.elements.has(raw.index) || scope.indices.has(raw.index) || env.declared.has(raw.index)) {
          env.errors.push({
            path: jsonPath([...stepAt, 'index']),
            message: `${what} index variable "${raw.index}" shadows an already-bound variable`,
          });
        }
        nextIndices.add(raw.index);
      }
      checkStepScope(raw.do, [...stepAt, 'do'], stepPath, ownerLabel, env, { elements: nextElements, indices: nextIndices }, depth + 1, inFlow, flowStack);
      return;
    }

    if (raw.kind === 'if') {
      checkCondition(raw.condition, [...stepAt, 'condition'], what, env, scope);
      checkStepScope(raw.then, [...stepAt, 'then'], stepPath, ownerLabel, env, scope, depth + 1, inFlow, flowStack);
      if (Array.isArray(raw.else)) {
        checkStepScope(raw.else, [...stepAt, 'else'], `${stepPath}.else`, ownerLabel, env, scope, depth + 1, inFlow, flowStack);
      }
      return;
    }

    if (raw.kind === 'paginate') {
      if (raw.mode === 'url') {
        if (depth > 0 || inFlow) {
          env.errors.push({ path: jsonPath(stepAt), message: `${what} with mode "url" is only allowed at top level of steps` });
        } else {
          env.urlPaginateCount++;
          if (env.urlPaginateCount > 1) {
            env.errors.push({ path: jsonPath(stepAt), message: 'a recipe may contain at most one paginate step with mode "url"' });
          }
        }
      }
      if (isRecord(raw.target)) {
        checkTarget(raw.target, [...stepAt, 'target'], what, env, scope);
      }
      checkStepScope(raw.do, [...stepAt, 'do'], stepPath, ownerLabel, env, scope, depth + 1, inFlow, flowStack);
      return;
    }

    if (raw.kind === 'extract') {
      if (typeof raw.table === 'string') {
        env.extractedTables.add(raw.table);
        const table = env.tables.get(raw.table);
        if (table && Array.isArray(table.fields)) {
          for (const field of table.fields) {
            if (!isRecord(field)) continue;
            const fname = typeof field.name === 'string' ? field.name : '<field>';
            if (typeof field.scope === 'string' && field.scope !== 'item' && field.scope !== 'page') {
              if (!scope.elements.has(field.scope)) {
                env.errors.push({
                  path: jsonPath(stepAt),
                  message: `${what} extracts table "${raw.table}" whose field "${fname}" requires loop variable "$${field.scope}" which is not in scope`,
                });
              }
            }
            if (typeof field.value === 'string') {
              for (const variable of templateVariables(field.value)) {
                if (!env.declared.has(variable) && !scope.indices.has(variable)) {
                  env.errors.push({
                    path: jsonPath(stepAt),
                    message: `${what} extracts table "${raw.table}" whose field "${fname}" uses unbound variable "${variable}"`,
                  });
                } else if (env.secrets.has(variable)) {
                  env.errors.push({
                    path: jsonPath(stepAt),
                    message: `${what} extracts table "${raw.table}" whose field "${fname}" cannot use secret variable "${variable}"`,
                  });
                }
              }
            }
          }
        }
      }
      return;
    }

    if (raw.kind === 'call') {
      if (typeof raw.flow === 'string') {
        env.usedFlows.add(raw.flow);
        const entry = env.flows.get(raw.flow);
        if (entry && entry.flow.trigger === undefined) {
          const cycleIdx = flowStack.indexOf(raw.flow);
          if (cycleIdx !== -1) {
            const cycle = [...flowStack.slice(cycleIdx), raw.flow].join(' -> ');
            env.errors.push({
              path: jsonPath([...stepAt, 'flow']),
              message: `${what}: cyclic flow call detected (${cycle})`,
            });
            return;
          }
          checkStepScope(entry.flow.steps, ['flows', entry.index, 'steps'], `${raw.flow}`, `flow "${raw.flow}"`, env, scope, depth + 1, true, [...flowStack, raw.flow]);
        }
      }
      return;
    }

    // Action steps: check target and template variables against declared vars + loop indices.
    if (isRecord(raw.target)) {
      checkTarget(raw.target, [...stepAt, 'target'], what, env, scope);
    }
    if (raw.kind === 'agent' && typeof raw.goal === 'string') {
      for (const variable of templateVariables(raw.goal)) {
        if (!env.declared.has(variable) && !scope.indices.has(variable)) {
          env.errors.push({ path: jsonPath([...stepAt, 'goal']), message: `template variable "${variable}" is not declared under vars` });
        }
      }
    }
    if ((raw.kind === 'fill' || raw.kind === 'download' || raw.kind === 'agent') && typeof raw.value === 'string') {
      for (const variable of templateVariables(raw.value)) {
        if (!env.declared.has(variable) && !scope.indices.has(variable)) {
          env.errors.push({ path: jsonPath([...stepAt, 'value']), message: `template variable "${variable}" is not declared under vars` });
        }
      }
    }
  });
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

  // Legacy keys rejected explicitly
  if (input.sequence !== undefined) {
    errors.push({
      path: '$.sequence',
      message: 'sequence is not a top-level key in schema version 3; place steps directly under top-level steps',
    });
  }
  if (input.pagination !== undefined) {
    errors.push({
      path: '$.pagination',
      message: 'pagination is not a top-level key in schema version 3; add a { "kind": "paginate", ... } step under steps',
    });
  }

  // Named lists
  const lists = new Map<string, Record<string, unknown>>();
  if (Array.isArray(input.lists)) {
    const seenLists = new Map<string, number>();
    input.lists.forEach((list, index) => {
      if (!isRecord(list)) return;
      const name = typeof list.name === 'string' ? list.name : `#${index}`;
      checkNestedFrame(list, ['lists', index], `list "${name}"`, errors);
      if (typeof list.name === 'string') {
        if (seenLists.has(list.name)) {
          errors.push({
            path: jsonPath(['lists', index, 'name']),
            message: `duplicate list name "${list.name}" (first declared at ${jsonPath(['lists', seenLists.get(list.name)!])})`,
          });
        } else {
          seenLists.set(list.name, index);
          lists.set(list.name, list);
        }
      }
    });
  }

  // Tables vs shorthand
  const hasTables = input.tables !== undefined;
  if (hasTables && (input.fields !== undefined || input.item !== undefined || input.list !== undefined)) {
    const both = [
      input.fields !== undefined ? 'fields' : null,
      input.item !== undefined ? 'item' : null,
      input.list !== undefined ? 'list' : null,
    ]
      .filter(Boolean)
      .join(' and ');
    errors.push({ path: '$.tables', message: `a recipe declares either tables or top level item/list and fields, not both (found tables and ${both})` });
  }
  if (!hasTables && input.list !== undefined && input.item !== undefined) {
    errors.push({ path: '$.item', message: 'a recipe cannot declare both top-level list and item' });
  }
  if (!hasTables && (input.item !== undefined || input.list !== undefined) && input.fields === undefined) {
    errors.push({ path: '$.fields', message: 'a recipe with an item or list block needs at least one field' });
  }
  if (!hasTables && typeof input.list === 'string' && !lists.has(input.list)) {
    errors.push({ path: '$.list', message: `unknown list "${input.list}"` });
  }
  if (input.tables === undefined) checkNestedFrame(input, [], 'the recipe', errors);

  const tables = new Map<string, Record<string, unknown>>();
  if (!hasTables && Array.isArray(input.fields)) {
    const listBacked = input.item !== undefined || input.list !== undefined;
    errors.push(...fieldErrors(input.fields, listBacked, ['fields'], declared));
    tables.set('items', {
      name: 'items',
      ...(input.item !== undefined ? { item: input.item } : {}),
      ...(input.list !== undefined ? { list: input.list } : {}),
      fields: input.fields,
    });
  }
  if (Array.isArray(input.tables)) {
    const seenTables = new Map<string, number>();
    input.tables.forEach((table, index) => {
      if (!isRecord(table)) return;
      const label = typeof table.name === 'string' ? table.name : `#${index}`;
      checkNestedFrame(table, ['tables', index], `table "${label}"`, errors);
      if (typeof table.list === 'string' && !lists.has(table.list)) {
        errors.push({ path: jsonPath(['tables', index, 'list']), message: `table "${label}" references unknown list "${table.list}"` });
      }
      if (typeof table.name === 'string') {
        if (seenTables.has(table.name)) {
          errors.push({
            path: jsonPath(['tables', index, 'name']),
            message: `duplicate table name "${table.name}" (first declared at ${jsonPath(['tables', seenTables.get(table.name)!])})`,
          });
        } else {
          seenTables.set(table.name, index);
          tables.set(table.name, table);
        }
      }
      if (Array.isArray(table.fields)) {
        const listBacked = table.item !== undefined || table.list !== undefined;
        errors.push(...fieldErrors(table.fields, listBacked, ['tables', index, 'fields'], declared, label));
      }
    });
  }

  // Flows map and header checks
  const flows = new Map<string, { flow: Record<string, unknown>; index: number }>();
  if (Array.isArray(input.flows)) {
    const seenFlows = new Map<string, number>();
    input.flows.forEach((flow, f) => {
      if (!isRecord(flow)) return;
      const name = typeof flow.name === 'string' ? flow.name : `#${f}`;
      if (typeof flow.name === 'string') {
        if (seenFlows.has(flow.name)) {
          errors.push({
            path: jsonPath(['flows', f, 'name']),
            message: `duplicate flow name "${flow.name}" (first declared at ${jsonPath(['flows', seenFlows.get(flow.name)!])})`,
          });
        } else {
          seenFlows.set(flow.name, f);
          flows.set(flow.name, { flow, index: f });
        }
      }
      if (flow.trigger === undefined) {
        for (const key of ['maxRetries', 'recover'] as const) {
          if (flow[key] !== undefined) {
            errors.push({ path: jsonPath(['flows', f, key]), message: `flow "${name}" sets ${key} but has no trigger; only reactive flows retry or recover` });
          }
        }
      } else if (isRecord(flow.trigger) && isRecord(flow.trigger.appears)) {
        checkNestedFrame(flow.trigger.appears, ['flows', f, 'trigger', 'appears'], `the trigger of flow "${name}"`, errors);
        if (flow.trigger.appears.within !== undefined) {
          errors.push({
            path: jsonPath(['flows', f, 'trigger', 'appears', 'within']),
            message: `the trigger of flow "${name}" cannot set within (triggers have no loop scope)`,
          });
        }
      }
    });
  }

  const env: TreeValidationEnv = {
    declared,
    secrets,
    pathVars,
    lists,
    tables,
    flows,
    errors,
    extractedTables: new Set(),
    usedFlows: new Set(),
    urlPaginateCount: 0,
  };

  // Pass 1: per-step syntax checks on top-level steps and every flow's steps
  if (Array.isArray(input.steps)) {
    const seenIds = new Map<string, string>();
    input.steps.forEach((step, i) => {
      if (isRecord(step)) checkStepSyntax(step, ['steps', i], `${i + 1}`, 'steps', env, seenIds);
    });
  }
  if (Array.isArray(input.flows)) {
    input.flows.forEach((flow, f) => {
      if (!isRecord(flow) || !Array.isArray(flow.steps)) return;
      const name = typeof flow.name === 'string' ? flow.name : `#${f}`;
      const seenIds = new Map<string, string>();
      flow.steps.forEach((step, i) => {
        if (isRecord(step)) checkStepSyntax(step, ['flows', f, 'steps', i], `${i + 1}`, `flow "${name}"`, env, seenIds);
      });
    });
  }

  // Pass 2: scope, extract reachability, url-paginate, and call cycle checks starting from top-level steps
  if (Array.isArray(input.steps)) {
    checkStepScope(input.steps, ['steps'], '', 'steps', env, EMPTY_SCOPE, 0, false, []);
  }
  // Reactive flows execute at arbitrary checkpoints with empty loop scope
  if (Array.isArray(input.flows)) {
    input.flows.forEach((flow, f) => {
      if (!isRecord(flow) || flow.trigger === undefined) return;
      const name = typeof flow.name === 'string' ? flow.name : `#${f}`;
      checkStepScope(flow.steps, ['flows', f, 'steps'], '', `flow "${name}"`, env, EMPTY_SCOPE, 0, true, [name]);
    });
  }
  // Also check cycle detection on uncalled reusable flows so isolated cycles don't slip past
  if (Array.isArray(input.flows)) {
    input.flows.forEach((flow, f) => {
      if (!isRecord(flow) || flow.trigger !== undefined) return;
      const name = typeof flow.name === 'string' ? flow.name : `#${f}`;
      if (!env.usedFlows.has(name)) {
        checkStepScope(flow.steps, ['flows', f, 'steps'], '', `flow "${name}"`, env, EMPTY_SCOPE, 0, true, [name]);
      }
    });
  }

  // Every declared table must be extracted at least once from steps (directly or via call)
  if (Array.isArray(input.steps)) {
    for (const name of tables.keys()) {
      if (!env.extractedTables.has(name)) {
        errors.push({ path: '$.steps', message: `table "${name}" is never extracted; add an extract step for it` });
      }
    }
    for (const [name, entry] of flows) {
      if (entry.flow.trigger === undefined && !env.usedFlows.has(name)) {
        errors.push({ path: '$.steps', message: `reusable flow "${name}" is never used; add a call step for it or give it a trigger` });
      }
    }
  }

  // Reserved downloads table check
  if (hasDownloadStep(input) && Array.isArray(input.tables)) {
    input.tables.forEach((table, index) => {
      if (isRecord(table) && table.name === DOWNLOADS_TABLE) {
        errors.push({ path: jsonPath(['tables', index, 'name']), message: `table name "${DOWNLOADS_TABLE}" is reserved in a recipe with a download step` });
      }
    });
  }

  errors.push(...captureErrors(input));

  return errors;
}

/** The output table that lists files saved by `download` steps. */
export const DOWNLOADS_TABLE = 'downloads';

/** Whether any enabled step in `steps` or `flows` is a `download` step (or `agent` with `until: "download"`). */
export function hasDownloadStep(input: unknown): boolean {
  if (!isRecord(input)) return false;
  const isDownload = (step: Record<string, unknown>) =>
    step.kind === 'download' || (step.kind === 'agent' && step.until === 'download');
  if (rawStepsSome(input.steps, isDownload)) return true;
  if (Array.isArray(input.flows)) {
    return input.flows.some((flow) => isRecord(flow) && rawStepsSome(flow.steps, isDownload));
  }
  return false;
}

/** Whether any enabled step in `steps` or `flows` is an `agent` step. */
export function hasAgentStep(input: unknown): boolean {
  if (!isRecord(input)) return false;
  const isAgent = (step: Record<string, unknown>) => step.kind === 'agent';
  if (rawStepsSome(input.steps, isAgent)) return true;
  if (Array.isArray(input.flows)) {
    return input.flows.some((flow) => isRecord(flow) && rawStepsSome(flow.steps, isAgent));
  }
  return false;
}

/** Capture checks: the regex compiles, names are unique and clash with no table or `downloads`. */
function captureErrors(input: Record<string, unknown>): ValidationError[] {
  const errors: ValidationError[] = [];
  const hasSteps = Array.isArray(input.steps) && input.steps.length > 0;
  const hasCaptures = Array.isArray(input.captures) && input.captures.length > 0;
  if (!hasSteps && !hasCaptures && (input.steps === undefined || Array.isArray(input.steps))) {
    errors.push({ path: '$.steps', message: 'steps needs at least one step' });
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

/** Variables referenced by a recipe outside its `url` template (excluding loop-bound index variables). */
export function nonUrlRecipeVariables(recipe: Recipe): Set<string> {
  const used = new Set<string>();
  const declaredNames = new Set(recipe.vars.map((v) => v.name));

  const addIfRecipeVar = (name: string, boundIndices: ReadonlySet<string>) => {
    if (!boundIndices.has(name) && declaredNames.has(name)) used.add(name);
  };

  const visitSteps = (steps: readonly Step[], boundIndices: ReadonlySet<string>) => {
    for (const step of steps) {
      if (step.disabled) continue;
      if (step.kind === 'each') {
        const next = step.index ? new Set([...boundIndices, step.index]) : boundIndices;
        visitSteps(step.do, next);
      } else if (step.kind === 'if') {
        visitSteps(step.then, boundIndices);
        if (step.else) visitSteps(step.else, boundIndices);
      } else if (step.kind === 'paginate') {
        if (step.target) {
          for (const cand of step.target.selectors) {
            for (const v of templateVariables(cand.value)) addIfRecipeVar(v, boundIndices);
          }
        }
        visitSteps(step.do, boundIndices);
      } else if (step.kind !== 'extract' && step.kind !== 'call') {
        if (step.goal) for (const v of templateVariables(step.goal)) addIfRecipeVar(v, boundIndices);
        if (step.value) for (const v of templateVariables(step.value)) addIfRecipeVar(v, boundIndices);
        if (step.target && isSelectorTarget(step.target)) {
          for (const cand of step.target.selectors) {
            for (const v of templateVariables(cand.value)) addIfRecipeVar(v, boundIndices);
          }
        }
      }
    }
  };

  visitSteps(recipe.steps, new Set());
  for (const flow of recipe.flows) {
    visitSteps(flow.steps, new Set());
  }
  for (const table of tablesOf(recipe)) {
    for (const field of table.fields) {
      if (field.value) {
        for (const v of templateVariables(field.value)) {
          if (declaredNames.has(v)) used.add(v);
        }
      }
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
