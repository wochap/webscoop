import { parseNumber } from '../convert';
import { inlineVariable, renameVariable, templateProblem, templateVariables, VARIABLE_NAME } from '../template';
import type { FieldScope, FieldType, Recipe, RecipeInput, SelectorCandidate, Step, StepKind } from '../recipe/schema';
import { defaultSteps, paginateOf } from '../recipe/sequence';
import { SHORTHAND_TABLE, tablesOf } from '../recipe/tables';
import { validateRecipe } from '../recipe/validate';
import type {
  BlockPath,
  DescriptionTarget,
  Draft,
  DraftBlock,
  DraftField,
  DraftCapture,
  DraftFlow,
  DraftInnerBlock,
  DraftItem,
  DraftList,
  DraftPagination,
  DraftSelectorTarget,
  DraftStep,
  DraftStepTarget,
  DraftTable,
  FieldPatch,
  FlowPatch,
  FrameTarget,
  PaginationPatch,
  ProtocolCandidate,
  SequenceError,
  StepBranch,
  StepOwner,
  StepPatch,
  StepPath,
  StepPathSegment,
  VarValue,
} from './protocol';
import { currentTable, tableMode } from './protocol';
import {
  defaultStepForKind,
  draftListToRecipeList,
  draftStepToRecipeStep,
  enclosingScopeAt,
  insertStepAt,
  isDraftRefTarget,
  isDraftSelectorTarget,
  listUsageCount,
  mapSteps,
  moveStepAt,
  parseStepErrorPath,
  recipeListToDraftList,
  recipeStepToDraftStep,
  removeStepAt,
  rewriteListRefsInSteps,
  stepAtPath,
  stepScopeErrors,
  tableEnclosingScope,
  updateStepAt,
} from './step-tree';

export {
  defaultStepForKind,
  enclosingScopeAt,
  isDraftRefTarget,
  isDraftSelectorTarget,
  listUsageCount,
  stepAtPath,
  stepScopeErrors,
  tableEnclosingScope,
};

/** Strip host-only data (match counts) from a candidate. */
export function bare(candidate: ProtocolCandidate): SelectorCandidate {
  return { strategy: candidate.strategy, value: candidate.value, stability: candidate.stability };
}

/** A field name from free text: lowercase identifier, at most 32 characters. */
export function slugName(text: string): string {
  const slug = text
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 32)
    .replace(/_+$/, '');
  if (!slug) return 'field';
  return /^[0-9]/.test(slug) ? `f_${slug}` : slug;
}

export function uniqueName(base: string, taken: readonly string[]): string {
  if (!taken.includes(base)) return base;
  for (let i = 2; ; i++) if (!taken.includes(`${base}_${i}`)) return `${base}_${i}`;
}

/** Text that is a number, possibly with a currency sign or unit, such as `$24.99` or `4.5`. */
export function isNumericText(text: string): boolean {
  const trimmed = text.trim();
  if (!/^[^\dA-Za-z]{0,3}\s?-?\d[\d,]*(?:\.\d+)?\s?[^\dA-Za-z]{0,3}$/.test(trimmed)) return false;
  return parseNumber(trimmed) !== null;
}

export interface PickedElement {
  tag: string;
  attrs: Record<string, string>;
  role?: string;
  name?: string;
  text: string;
}

export interface FieldDefaults {
  name: string;
  type: FieldType;
  attr?: string;
}

/**
 * Defaults for a new field: a unique name from the accessible name or text,
 * type `url` for links, `image` for images, `number` for numeric text, else
 * `text`, with the matching attribute.
 */
export function fieldDefaults(el: PickedElement, taken: readonly string[]): FieldDefaults {
  const name = uniqueName(slugName(el.name || el.text || el.attrs.alt || el.tag), taken);
  if (el.tag === 'a' && 'href' in el.attrs) return { name, type: 'url', attr: 'href' };
  if (el.tag === 'img') return { name, type: 'image', attr: 'src' };
  if (isNumericText(el.text)) return { name, type: 'number' };
  return { name, type: 'text' };
}

/** Variables the draft uses: those of the URL template, then those of step values/goals across `steps` and `flows`. */
export function draftVariables(draft: { url: string; steps?: readonly DraftStep[]; flows: readonly Pick<DraftFlow, 'steps'>[] }): string[] {
  const names = templateVariables(draft.url);
  const walk = (steps: readonly DraftStep[], indices: readonly string[]) => {
    for (const step of steps) {
      for (const text of step.kind === 'fill' ? [step.value] : step.kind === 'agent' ? [step.goal, step.value] : []) {
        if (!text) continue;
        for (const name of templateVariables(text)) {
          if (!indices.includes(name) && !names.includes(name)) names.push(name);
        }
      }
      if (step.kind === 'each' && step.do) {
        const nextIndices = step.index ? [...indices, step.index] : indices;
        walk(step.do, nextIndices);
      } else if (step.kind === 'if') {
        if (step.then) walk(step.then, indices);
        if (step.else) walk(step.else, indices);
      } else if (step.kind === 'paginate' && step.do) {
        walk(step.do, indices);
      }
    }
  };
  if (draft.steps) walk(draft.steps, []);
  for (const flow of draft.flows) walk(flow.steps, []);
  return names;
}

/**
 * The draft's variable list after its URL or steps changed: one entry per used
 * variable, keeping entered values, then the added variables nothing uses.
 */
function syncVars(draft: Draft): Draft {
  const names = draftVariables(draft);
  const vars = [
    ...names.map((name) => draft.vars.find((v) => v.name === name) ?? { name, value: '' }),
    ...draft.vars.filter((v) => v.added && !names.includes(v.name)),
  ];
  const same = vars.length === draft.vars.length && vars.every((v, i) => v === draft.vars[i]);
  return same ? draft : { ...draft, vars };
}

export function emptyDraft(opts: { name: string; url: string; vars: VarValue[] }): Draft {
  return validateDraft({
    name: opts.name,
    tags: [],
    url: opts.url,
    vars: opts.vars,
    lists: [],
    steps: [],
    stepsCustom: false,
    recordingTarget: 'flow',
    tables: [{ name: SHORTHAND_TABLE, item: null, fields: [], defaultName: true }],
    activeTable: 0,
    form: 'shorthand',
    captures: [],
    flows: [],
    activeFlow: null,
    pagination: null,
    sequence: { custom: false, blocks: [] },
    sequenceErrors: [],
    dirty: false,
    errors: [],
  });
}

/** Settings of a freshly marked paginate block. */
export function newPagination(kind: DraftPagination['kind']): DraftPagination {
  return { kind, limit: 1, stopRules: [], delayMs: 0 };
}

/** Whether a table is still empty: no fields and no item container. */
const emptyTable = (t: DraftTable) => t.fields.length === 0 && t.item === null;

/**
 * Whether the draft saves no table: its only table is still empty and it has
 * flows or captures, so the recipe only runs flows or captures.
 */
export function flowsOnly(draft: Pick<Draft, 'tables' | 'flows'> & { captures?: readonly unknown[] }): boolean {
  return (draft.flows.length > 0 || (draft.captures?.length ?? 0) > 0) && draft.tables.length === 1 && emptyTable(draft.tables[0]!);
}

/** Names of the tables the recipe will have, in strip order. */
export function savedTables(draft: Pick<Draft, 'tables' | 'flows'> & { captures?: readonly unknown[] }): string[] {
  return flowsOnly(draft) ? [] : draft.tables.map((t) => t.name);
}

function stepToDraftInnerBlock(step: Step): DraftInnerBlock | null {
  if (step.kind === 'call') return { flow: step.flow };
  if (step.kind === 'extract') return { extract: step.table };
  return null;
}

function stepToDraftBlock(step: Step): DraftBlock | null {
  if (step.kind === 'paginate') {
    const inner = step.do.map(stepToDraftInnerBlock).filter((b): b is DraftInnerBlock => b !== null);
    return { paginate: { do: inner } };
  }
  return stepToDraftInnerBlock(step);
}

function draftInnerBlockToStep(block: DraftInnerBlock): Step {
  if ('flow' in block) return { kind: 'call', flow: block.flow };
  return { kind: 'extract', table: block.extract };
}

/** The default sequence of the draft: called flows, then each table once, the paginate block around the driving table and those after it. */
export function defaultDraftSequence(draft: Pick<Draft, 'tables' | 'flows' | 'pagination'> & { captures?: readonly unknown[] }): DraftBlock[] {
  const steps = defaultSteps(
    draft.flows.map((f) => ({ name: f.name, ...(f.trigger ? { trigger: { appears: recipeTarget(f.trigger) } } : {}) })),
    savedTables(draft),
    draft.pagination
      ? {
          mode: draft.pagination.kind,
          limit: draft.pagination.limit,
          stopRules: draft.pagination.stopRules,
          delayMs: draft.pagination.delayMs,
          ...(draft.pagination.table ? { driving: draft.pagination.table } : {}),
        }
      : null,
  );
  return steps.map(stepToDraftBlock).filter((b): b is DraftBlock => b !== null);
}

/** The sequence the draft shows and saves: its own blocks once customized, else the default. */
export function draftSequence(draft: Pick<Draft, 'tables' | 'flows' | 'pagination' | 'sequence'> & { captures?: readonly unknown[] }): DraftBlock[] {
  return draft.sequence.custom ? draft.sequence.blocks : defaultDraftSequence(draft);
}

/** The block at a path, or undefined. */
export function blockAt(blocks: readonly DraftBlock[], path: BlockPath): DraftBlock | DraftInnerBlock | undefined {
  const top = blocks[path[0]!];
  if (path.length === 1) return top;
  return top && 'paginate' in top ? top.paginate.do[path[1]!] : undefined;
}

/**
 * Move a block: take it out of its place and put it at `to`, a top level
 * position or a position inside the paginate block. A paginate block cannot
 * move inside itself; any other move is allowed and checked by validation.
 */
export function moveBlock(blocks: readonly DraftBlock[], from: BlockPath, to: BlockPath): DraftBlock[] {
  const block = blockAt(blocks, from);
  if (!block) return [...blocks];
  if ('paginate' in block && to.length === 2) return [...blocks];
  const out: DraftBlock[] = blocks.map((b) => ('paginate' in b ? { paginate: { do: [...b.paginate.do] } } : b));
  if (from.length === 1) out.splice(from[0]!, 1);
  else (out[from[0]!] as { paginate: { do: DraftInnerBlock[] } }).paginate.do.splice(from[1]!, 1);
  if (to.length === 1) {
    out.splice(Math.max(0, Math.min(to[0]!, out.length)), 0, block as DraftBlock);
  } else {
    // The paginate block's index may have shifted when the block came from above it.
    const paginateAt = out.findIndex((b) => 'paginate' in b);
    if (paginateAt < 0) return [...blocks];
    const inner = (out[paginateAt] as { paginate: { do: DraftInnerBlock[] } }).paginate.do;
    inner.splice(Math.max(0, Math.min(to[1]!, inner.length)), 0, block as DraftInnerBlock);
  }
  return out;
}

/** Rewrite the blocks naming a flow or table: `rename` returns the new name, or null to drop the block. */
function mapBlocks(blocks: readonly DraftBlock[], kind: 'flow' | 'extract', rename: (name: string) => string | null): DraftBlock[] {
  const one = <B extends DraftBlock | DraftInnerBlock>(b: B): B | null => {
    if (kind === 'flow' && 'flow' in b) {
      const name = rename(b.flow);
      return name === null ? null : ({ flow: name } as B);
    }
    if (kind === 'extract' && 'extract' in b) {
      const name = rename(b.extract);
      return name === null ? null : ({ extract: name } as B);
    }
    return b;
  };
  return blocks.flatMap((b): DraftBlock[] => {
    if ('paginate' in b) return [{ paginate: { do: b.paginate.do.flatMap((d) => one(d) ?? []) } }];
    const kept = one(b);
    return kept ? [kept] : [];
  });
}

/** In a custom sequence, the position for a new called flow block: before the first extract or paginate block. */
function flowInsertAt(blocks: readonly DraftBlock[]): number {
  const at = blocks.findIndex((b) => !('flow' in b));
  return at < 0 ? blocks.length : at;
}

/**
 * Whether the draft is written in the shorthand form: one table named
 * `items` that was not loaded from the `tables` form. Any other draft is
 * written with `tables`.
 */
export function isShorthand(draft: Pick<Draft, 'tables' | 'form'>): boolean {
  return draft.form === 'shorthand' && draft.tables.length === 1 && draft.tables[0]!.name === SHORTHAND_TABLE && !draft.tables[0]!.description && !draft.tables[0]!.optional;
}

function recipeItem(item: DraftItem) {
  return {
    selectors: item.selectors.map(bare),
    ...(item.within && item.within.length > 0 ? { within: item.within.map(bare) } : {}),
    ...(item.within && item.withinFingerprint ? { withinFingerprint: item.withinFingerprint } : {}),
    exclude: item.exclude.map(bare),
    ...(item.fingerprint ? { fingerprint: item.fingerprint } : {}),
  };
}

function recipeFrame(frame: FrameTarget) {
  return { selectors: frame.selectors.map(bare), ...(frame.fingerprint ? { fingerprint: frame.fingerprint } : {}) };
}

/** A step or pagination target as the recipe stores it. */
function recipeTarget(target: { selectors: ProtocolCandidate[]; fingerprint?: DraftField['fingerprint']; frame?: FrameTarget }) {
  return {
    selectors: target.selectors.map(bare),
    ...(target.fingerprint ? { fingerprint: target.fingerprint } : {}),
    ...(target.frame ? { frame: recipeFrame(target.frame) } : {}),
  };
}

/** A recipe frame as the draft holds it, counts unknown. */
function draftFrame(frame: { selectors: SelectorCandidate[]; fingerprint?: DraftField['fingerprint'] }): FrameTarget {
  return { selectors: frame.selectors.map(bare), ...(frame.fingerprint ? { fingerprint: frame.fingerprint } : {}) };
}

/** A recipe step or pagination target as the draft holds it. */
function draftTarget(target: { selectors: SelectorCandidate[]; fingerprint?: DraftField['fingerprint']; frame?: { selectors: SelectorCandidate[]; fingerprint?: DraftField['fingerprint'] } }) {
  return {
    selectors: target.selectors.map(bare),
    ...(target.fingerprint ? { fingerprint: target.fingerprint } : {}),
    ...(target.frame ? { frame: draftFrame(target.frame) } : {}),
  };
}

function recipeField(f: DraftField) {
  return {
    name: f.name,
    type: f.type,
    scope: f.scope,
    ...(f.self ? { self: true } : {}),
    ...(f.value !== undefined ? { value: f.value } : {}),
    ...(f.selectors.length > 0 && !f.self && f.value === undefined ? { selectors: f.selectors.map(bare) } : {}),
    ...(f.attr && f.value === undefined ? { attr: f.attr } : {}),
    optional: f.optional,
    ...(f.fallback ? { fallback: true } : {}),
    ...(f.hover ? { hover: true } : {}),
    ...(f.key ? { key: true } : {}),
    ...(f.fingerprint ? { fingerprint: f.fingerprint } : {}),
    ...(f.recipe ? { recipe: f.recipe } : {}),
    ...(f.overrideUrl !== undefined ? { overrideUrl: f.overrideUrl } : {}),
    ...(f.vars && Object.keys(f.vars).length > 0 ? { vars: f.vars } : {}),
    ...(f.delayMs !== undefined && f.delayMs > 0 ? { delayMs: f.delayMs } : {}),
    ...(f.timeoutMs !== undefined ? { timeoutMs: f.timeoutMs } : {}),
  };
}

/** Build the default `DraftStep[]` from reusable flows, tables, and pagination when `stepsCustom` is false. */
export function defaultDraftSteps(draft: Pick<Draft, 'tables' | 'flows' | 'pagination' | 'sequence'> & { captures?: readonly unknown[] }): DraftStep[] {
  const p = draft.pagination;
  return draftSequence(draft).map((b): DraftStep => {
    if ('flow' in b) return { kind: 'call', flow: b.flow, window: 'same', optional: false, count: null };
    if ('extract' in b) return { kind: 'extract', table: b.extract, window: 'same', optional: false, count: null };
    return {
      kind: 'paginate',
      mode: p?.kind ?? 'next',
      ...(p?.target ? { target: p.target } : {}),
      ...(p?.param ? { param: p.param } : {}),
      limit: p?.limit ?? 1,
      stopRules: p?.stopRules ?? [],
      delayMs: p?.delayMs ?? 0,
      ...(p?.timeoutMs !== undefined ? { timeoutMs: p.timeoutMs } : {}),
      ...(p?.table ? { driving: p.table } : {}),
      do: b.paginate.do.map((inner): DraftStep =>
        'flow' in inner
          ? { kind: 'call', flow: inner.flow, window: 'same', optional: false, count: null }
          : { kind: 'extract', table: inner.extract, window: 'same', optional: false, count: null },
      ),
      window: 'same',
      optional: false,
      count: null,
    };
  });
}

/** Build the recipe document the draft describes, before validation. */
export function draftToRecipe(draft: Draft): RecipeInput {
  const declared = draftVariables(draft);
  const shorthand = isShorthand(draft) && !(draft.tables[0]?.list);
  const first = draft.tables[0]!;
  const none = flowsOnly(draft);
  const recipe: RecipeInput = {
    schemaVersion: 3,
    name: draft.name,
    ...(draft.description ? { description: draft.description } : {}),
    ...(draft.tags && draft.tags.length > 0 ? { tags: draft.tags } : {}),
    url: draft.url,
    vars: draft.vars
      .filter((v) => declared.includes(v.name))
      .map((v) => ({
        name: v.name,
        type: v.type ?? ('string' as const),
        ...(v.secret ? { secret: true } : {}),
        ...(v.raw ? { raw: true } : {}),
        // Secrets are never saved; external values stay where they are bound.
        ...(v.secret ? {} : v.origin ? (v.savedDefault !== undefined ? { default: v.savedDefault } : {}) : v.value !== '' ? { default: v.value } : {}),
        ...(v.description ? { description: v.description } : {}),
      })),
    ...(draft.lists && draft.lists.length > 0 ? { lists: draft.lists.map(draftListToRecipeList) } : {}),
    ...(none
      ? {}
      : shorthand
      ? { fields: first.fields.map(recipeField) }
      : {
          tables: draft.tables.map((t) => ({
            name: t.name,
            ...(t.description ? { description: t.description } : {}),
            ...(t.optional ? { optional: true } : {}),
            ...(t.frame ? { frame: recipeFrame(t.frame) } : {}),
            ...(t.list ? { list: t.list } : t.item ? { item: recipeItem(t.item) } : {}),
            fields: t.fields.map(recipeField),
          })),
        }),
    steps: [],
  };
  if (draft.flows.length > 0) {
    recipe.flows = draft.flows.map((f) => ({
      name: f.name,
      ...(f.description ? { description: f.description } : {}),
      ...(f.trigger ? { trigger: { appears: recipeTarget(f.trigger) } } : {}),
      ...(f.trigger && f.maxRetries !== undefined ? { maxRetries: f.maxRetries } : {}),
      ...(f.trigger && f.recover !== undefined ? { recover: f.recover } : {}),
      steps: f.steps.map(draftStepToRecipeStep),
    }));
  }
  if (!none && shorthand && first.item) recipe.item = recipeItem(first.item);
  if (!none && shorthand && first.frame) recipe.frame = recipeFrame(first.frame);
  if (draft.stepsCustom) {
    recipe.steps = (draft.steps ?? []).map(draftStepToRecipeStep);
  } else {
    const p = draft.pagination;
    recipe.steps = draftSequence(draft).map((b): Step => {
      if (!('paginate' in b)) return draftInnerBlockToStep(b);
      return {
        kind: 'paginate',
        mode: p?.kind ?? 'next',
        ...(p?.target ? { target: recipeTarget(p.target) } : {}),
        ...(p?.param ? { param: p.param } : {}),
        limit: p?.limit ?? 1,
        stopRules: p?.stopRules ?? [],
        delayMs: p?.delayMs ?? 0,
        ...(p?.timeoutMs !== undefined ? { timeoutMs: p.timeoutMs } : {}),
        ...(p?.table ? { driving: p.table } : {}),
        do: b.paginate.do.map(draftInnerBlockToStep),
      };
    });
  }
  if (draft.captures.length > 0) {
    recipe.captures = draft.captures.map((c) => ({
      name: c.name,
      match: c.match,
      ...(c.count !== 1 ? { count: c.count } : {}),
      ...(c.optional ? { optional: true } : {}),
      ...(c.description ? { description: c.description } : {}),
    }));
  }
  if (draft.guards) recipe.guards = draft.guards;
  if (draft.healing) recipe.healing = draft.healing;
  if (draft.browser) recipe.browser = draft.browser;
  return recipe;
}

/**
 * Where a validation error belongs: `$.tables[t].fields[i]` and, in the
 * shorthand form, `$.fields[i]` name a field of a table; any other path
 * under `$.tables[t]` names the table.
 */
export function errorTarget(path: string): { table: number; index?: number } | null {
  const field = /^\$\.tables\[(\d+)\]\.fields\[(\d+)\]/.exec(path);
  if (field) return { table: Number(field[1]), index: Number(field[2]) };
  const shorthand = /^\$\.fields\[(\d+)\]/.exec(path);
  if (shorthand) return { table: 0, index: Number(shorthand[1]) };
  const table = /^\$\.tables\[(\d+)\]/.exec(path);
  return table ? { table: Number(table[1]) } : null;
}

/** The block a `$.steps` error path names: `[i]`, `[i, j]` inside a paginate step, or null for `$.steps` as a whole. */
export function sequenceErrorPath(path: string): BlockPath | null | undefined {
  const inner = /^\$\.steps\[(\d+)\]\.do\[(\d+)\]/.exec(path);
  if (inner) return [Number(inner[1]), Number(inner[2])];
  const top = /^\$\.steps\[(\d+)\]/.exec(path);
  if (top) return [Number(top[1])];
  return path === '$.steps' ? null : undefined;
}

/** Recompute per-field, per-table, per-list, per-flow, per-step, sequence, name, and global validation errors. */
export function validateDraft(draft: Draft): Draft {
  const result = validateRecipe(draftToRecipe(draft));
  const fieldErrors = new Map<string, string>();
  const tableErrors = new Map<number, string>();
  const listErrors = new Map<number, string>();
  const mainStepErrors = new Map<string, string>();
  const flowStepErrors = new Map<string, string>();
  const flowErrors = new Map<number, string>();
  const captureErrors = new Map<number, string>();
  const sequenceErrors: SequenceError[] = [];
  let nameError: string | undefined;
  const errors: Draft['errors'] = [];
  for (const error of result.errors) {
    const target = errorTarget(error.path);
    const listMatch = /^\$\.lists\[(\d+)\]/.exec(error.path);
    const stepTarget = parseStepErrorPath(error.path);
    const flow = /^\$\.flows\[(\d+)\]/.exec(error.path);
    const block = !draft.stepsCustom ? sequenceErrorPath(error.path) : undefined;
    const capture = /^\$\.captures\[(\d+)\]/.exec(error.path);
    if (capture) {
      const index = Number(capture[1]);
      if (!captureErrors.has(index)) captureErrors.set(index, error.message);
    } else if (listMatch) {
      const index = Number(listMatch[1]);
      if (!listErrors.has(index)) listErrors.set(index, error.message);
    } else if (target?.index !== undefined) {
      const key = `${target.table}:${target.index}`;
      if (!fieldErrors.has(key)) fieldErrors.set(key, error.message);
    } else if (target) {
      if (!tableErrors.has(target.table)) tableErrors.set(target.table, error.message);
    } else if (stepTarget && stepTarget.owner !== 'main') {
      const key = `${stepTarget.owner}:${stepTarget.path.join('.')}`;
      if (!flowStepErrors.has(key)) flowStepErrors.set(key, error.message);
    } else if (stepTarget && stepTarget.owner === 'main' && draft.stepsCustom) {
      const key = stepTarget.path.join('.');
      if (!mainStepErrors.has(key)) mainStepErrors.set(key, error.message);
    } else if (flow) {
      const index = Number(flow[1]);
      if (!flowErrors.has(index)) flowErrors.set(index, error.message);
    } else if (block !== undefined) {
      sequenceErrors.push({ path: block, message: error.message });
    } else if (error.path === '$.name') nameError ??= error.message;
    else errors.push(error);
  }
  const tables = draft.tables.map((table, t) => {
    const { error: _old, ...restTable } = table;
    const fields = table.fields.map((f, i) => {
      const { error: _old, ...rest } = f;
      const error = fieldErrors.get(`${t}:${i}`);
      return error ? { ...rest, error } : rest;
    });
    const error = tableErrors.get(t);
    return { ...restTable, fields, ...(error ? { error } : {}) };
  });
  const lists = (draft.lists ?? []).map((list, i) => {
    const { error: _old, ...restList } = list;
    const error = listErrors.get(i);
    return error ? { ...restList, error } : restList;
  });
  const baseSteps = draft.stepsCustom ? (draft.steps ?? []) : defaultDraftSteps(draft);
  const mainScopeErrors = stepScopeErrors(baseSteps);
  const steps = mapSteps(baseSteps, (s, path) => {
    const { error: _old, ...rest } = s;
    const key = path.join('.');
    const error = mainScopeErrors.get(key) ?? mainStepErrors.get(key);
    return error ? { ...rest, error } : rest;
  });
  const flows = draft.flows.map((f, fi) => {
    const { error: _old, ...restFlow } = f;
    const fScopeErrors = stepScopeErrors(f.steps);
    const fSteps = mapSteps(f.steps, (s, path) => {
      const { error: _old, ...rest } = s;
      const key = path.join('.');
      const error = fScopeErrors.get(key) ?? flowStepErrors.get(`${fi}:${key}`);
      return error ? { ...rest, error } : rest;
    });
    const error = flowErrors.get(fi);
    return { ...restFlow, steps: fSteps, ...(error ? { error } : {}) };
  });
  const captures = (draft.captures ?? []).map((c, i) => {
    const { error: _old, ...restCapture } = c;
    const error = captureErrors.get(i);
    return error ? { ...restCapture, error } : restCapture;
  });
  const { nameError: _oldName, ...rest } = draft;
  const sequence = draft.sequence.custom ? draft.sequence : { custom: false, blocks: defaultDraftSequence(draft) };
  return { ...rest, ...(nameError ? { nameError } : {}), lists, steps, tables, flows, sequence, sequenceErrors, captures, errors };
}

/** A draft for editing an existing recipe; counts are unknown until the page is counted. */
export function draftFromRecipe(
  recipe: Recipe,
  values: Readonly<Record<string, string>> = {},
  origins: Readonly<Record<string, 'config' | 'cli'>> = {},
): Draft {
  const lists: DraftList[] = (recipe.lists ?? []).map(recipeListToDraftList);
  const flows: DraftFlow[] = recipe.flows.map((f) => ({
    name: f.name,
    ...(f.description ? { description: f.description } : {}),
    ...(f.trigger ? { trigger: draftTarget(f.trigger.appears) } : {}),
    ...(f.maxRetries !== undefined ? { maxRetries: f.maxRetries } : {}),
    ...(f.recover !== undefined ? { recover: f.recover } : {}),
    steps: f.steps.map(recipeStepToDraftStep),
  }));
  const steps: DraftStep[] = recipe.steps.map(recipeStepToDraftStep);
  const vars = draftVariables({ url: recipe.url, steps, flows }).map((name) => {
    const declared = recipe.vars.find((v) => v.name === name);
    return {
      name,
      value: values[name] ?? declared?.default ?? '',
      ...(declared?.description ? { description: declared.description } : {}),
      ...(declared?.type === 'path' ? { type: 'path' as const } : {}),
      ...(declared?.secret ? { secret: true as const } : {}),
      ...(declared?.raw ? { raw: true as const } : {}),
      ...(origins[name] ? { origin: origins[name], ...(declared?.default !== undefined ? { savedDefault: declared.default } : {}) } : {}),
    };
  });
  const tables: DraftTable[] = tablesOf(recipe).map((table) => ({
    name: table.name,
    ...(table.description ? { description: table.description } : {}),
    ...(table.optional ? { optional: true } : {}),
    ...(table.frame ? { frame: draftFrame(table.frame) } : {}),
    ...(table.list ? { list: table.list } : {}),
    item: table.item
      ? {
          selectors: table.item.selectors.map(bare),
          ...(table.item.within ? { within: table.item.within.map(bare), withinCount: null } : {}),
          ...(table.item.withinFingerprint ? { withinFingerprint: table.item.withinFingerprint } : {}),
          exclude: (table.item.exclude ?? []).map(bare),
          ...(table.item.fingerprint ? { fingerprint: table.item.fingerprint } : {}),
          count: null,
          total: null,
        }
      : null,
    fields: table.fields.map(
      (f): DraftField => ({
        name: f.name,
        type: f.type,
        scope: f.scope,
        selectors: (f.selectors ?? []).map(bare),
        ...(f.self ? { self: true } : {}),
        ...(f.value !== undefined ? { value: f.value } : {}),
        ...(f.attr ? { attr: f.attr } : {}),
        optional: f.optional,
        key: f.key ?? false,
        ...(f.fallback ? { fallback: true } : {}),
        ...(f.hover ? { hover: true } : {}),
        ...(f.fingerprint ? { fingerprint: f.fingerprint } : {}),
        ...(f.recipe ? { recipe: f.recipe } : {}),
        ...(f.overrideUrl !== undefined ? { overrideUrl: f.overrideUrl } : {}),
        ...(f.vars ? { vars: f.vars } : {}),
        ...(f.delayMs !== undefined ? { delayMs: f.delayMs } : {}),
        ...(f.timeoutMs !== undefined ? { timeoutMs: f.timeoutMs } : {}),
        count: null,
        sample: null,
      }),
    ),
  }));
  const p = paginateOf(recipe);
  const pagination: DraftPagination | null = p
    ? {
        kind: p.mode,
        ...(p.target ? { target: draftTarget(p.target) } : {}),
        ...(p.param ? { param: p.param } : {}),
        limit: p.limit,
        stopRules: p.stopRules,
        delayMs: p.delayMs,
        ...(p.timeoutMs !== undefined ? { timeoutMs: p.timeoutMs } : {}),
        ...(p.driving ? { table: p.driving } : {}),
      }
    : null;
  const captures: DraftCapture[] = (recipe.captures ?? []).map((c) => ({
    name: c.name,
    match: c.match,
    count: c.count,
    optional: c.optional,
    ...(c.description ? { description: c.description } : {}),
  }));
  // A recipe without tables edits with one empty table, which it saves as none.
  if (tables.length === 0) tables.push({ name: SHORTHAND_TABLE, item: null, fields: [], defaultName: true });
  const blocks: DraftBlock[] = recipe.steps.map(stepToDraftBlock).filter((b): b is DraftBlock => b !== null);
  const shape = (list: readonly DraftBlock[]) => JSON.stringify(list);
  const hasRichSteps = recipe.steps.some((s) => s.kind !== 'call' && s.kind !== 'extract' && !(s.kind === 'paginate' && s.do.every((d) => d.kind === 'call' || d.kind === 'extract')));
  const customSeq = shape(blocks) !== shape(defaultDraftSequence({ tables, flows, pagination, captures }));
  return validateDraft({
    name: recipe.name,
    ...(recipe.description ? { description: recipe.description } : {}),
    tags: recipe.tags ? [...recipe.tags] : [],
    url: recipe.url,
    vars,
    lists,
    steps,
    stepsCustom: hasRichSteps || customSeq,
    recordingTarget: flows.length > 0 ? 'flow' : 'main',
    tables,
    activeTable: 0,
    form: recipe.tables ? 'tables' : 'shorthand',
    flows,
    activeFlow: flows.length > 0 ? 0 : null,
    pagination,
    sequence: { custom: customSeq, blocks },
    sequenceErrors: [],
    captures,
    guards: recipe.guards,
    healing: recipe.healing,
    ...(recipe.browser ? { browser: recipe.browser } : {}),
    dirty: false,
    errors: [],
  });
}

/** Names a new capture cannot take: the saved tables, the other captures, and `downloads`. */
export function captureNamesTaken(draft: Pick<Draft, 'tables' | 'flows' | 'captures'>, except?: number): string[] {
  return [...savedTables(draft), ...draft.captures.filter((_, i) => i !== except).map((c) => c.name), 'downloads'];
}

/** A kebab-case capture name not in `taken`: the base, else `base-2`, `base-3`, and so on. */
export function uniqueCaptureName(base: string, taken: readonly string[]): string {
  if (!taken.includes(base)) return base;
  for (let i = 2; ; i++) if (!taken.includes(`${base}-${i}`)) return `${base}-${i}`;
}

/** Why a variable name cannot be used, or null: it must be an identifier and not taken by another variable. */
export function varNameError(draft: Pick<Draft, 'vars'>, name: string, except?: string): string | null {
  if (!VARIABLE_NAME.test(name)) return 'variable names are a letter or _ followed by letters, digits, or _';
  if (name !== except && draft.vars.some((v) => v.name === name)) return `a variable named "${name}" already exists`;
  return null;
}

/** The draft's flows with `rewrite` applied to every `fill`, `download`, and `agent` step value/goal recursively. */
function rewriteStepTree(steps: readonly DraftStep[], rewrite: (value: string) => string): DraftStep[] {
  return mapSteps(steps, (s) => {
    const value = (s.kind === 'fill' || s.kind === 'download' || s.kind === 'agent') && s.value ? { value: rewrite(s.value) } : {};
    const goal = s.kind === 'agent' && s.goal ? { goal: rewrite(s.goal) } : {};
    return { ...s, ...value, ...goal };
  });
}

function rewriteSteps(flows: readonly DraftFlow[], rewrite: (value: string) => string): DraftFlow[] {
  return flows.map((f) => ({ ...f, steps: rewriteStepTree(f.steps, rewrite) }));
}

const LIST_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Why a named list name cannot be used, or null: must be kebab-case and unique among lists. */
export function listNameError(draft: Pick<Draft, 'lists'>, name: string, except?: number): string | null {
  if (!LIST_NAME.test(name)) return 'list names must be kebab-case';
  if ((draft.lists ?? []).some((l, i) => i !== except && l.name === name)) return `a list named "${name}" already exists`;
  return null;
}

/** Generate a unique kebab-case name for a new or promoted list. */
export function defaultListName(draft: Pick<Draft, 'lists'>, base = 'list'): string {
  const clean = base
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'list';
  const taken = (draft.lists ?? []).map((l) => l.name);
  if (!taken.includes(clean)) return clean;
  for (let n = 2; ; n++) if (!taken.includes(`${clean}-${n}`)) return `${clean}-${n}`;
}

const FLOW_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Why a flow name cannot be used, or null: it must be kebab-case and unique among the other flows. */
export function flowNameError(draft: Pick<Draft, 'flows'>, name: string, except?: number): string | null {
  if (!FLOW_NAME.test(name)) return 'flow names must be kebab-case';
  if (draft.flows.some((f, i) => i !== except && f.name === name)) return `a flow named "${name}" already exists`;
  return null;
}

/** Name for a new flow: `setup` for the first, else the first free `flow-N`. */
export function defaultFlowName(draft: Pick<Draft, 'flows'>, base?: string): string {
  const taken = draft.flows.map((f) => f.name);
  if (base) {
    if (!taken.includes(base)) return base;
    for (let n = 2; ; n++) if (!taken.includes(`${base}-${n}`)) return `${base}-${n}`;
  }
  if (!taken.includes('setup')) return 'setup';
  for (let n = draft.flows.length + 1; ; n++) if (!taken.includes(`flow-${n}`)) return `flow-${n}`;
}

const TABLE_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Why a table name cannot be used, or null: it must be kebab-case and unique among the other tables. */
export function tableNameError(draft: Pick<Draft, 'tables'>, name: string, except?: number): string | null {
  if (!TABLE_NAME.test(name)) return 'table names must be kebab-case';
  if (draft.tables.some((t, i) => i !== except && t.name === name)) return `a table named "${name}" already exists`;
  return null;
}

/** Name for a new table: `page` when every table has an item container, else the first free `table-N`. */
export function defaultTableName(draft: Pick<Draft, 'tables'>): string {
  const taken = draft.tables.map((t) => t.name);
  if (draft.tables.every((t) => t.item !== null) && !taken.includes('page')) return 'page';
  for (let n = draft.tables.length + 1; ; n++) if (!taken.includes(`table-${n}`)) return `table-${n}`;
}

export interface NewField {
  name: string;
  type: FieldType;
  scope: FieldScope;
  selectors: ProtocolCandidate[];
  self?: boolean;
  value?: string;
  attr?: string;
  optional?: boolean;
  key?: boolean;
  fallback?: boolean;
  hover?: boolean;
  fingerprint?: DraftField['fingerprint'];
  recipe?: DraftField['recipe'];
  overrideUrl?: DraftField['overrideUrl'];
  vars?: DraftField['vars'];
  delayMs?: DraftField['delayMs'];
  timeoutMs?: DraftField['timeoutMs'];
  count?: number | null;
  coverage?: DraftField['coverage'];
  sample?: string | null;
}

export interface NewDraftStep {
  kind: StepKind;
  target?: { selectors: ProtocolCandidate[]; fingerprint?: DraftField['fingerprint']; frame?: FrameTarget };
  value?: string;
  until?: DraftStep['until'];
  timeoutMs?: number;
  goal?: string;
  llm?: string;
  maxTurns?: number;
  scope?: DraftStep['scope'];
  submit?: DraftStep['submit'];
  label?: string;
  window?: DraftStep['window'];
  optional?: boolean;
  pickOption?: boolean;
  count?: number | null;
}

type DraftTarget = DraftSelectorTarget;

/** Field and item actions act on the active table; count actions may name another. */
export type DraftAction =
  /** Add a table and activate it; `defaultName` marks a name the recorder chose. */
  | { type: 'addTable'; name: string; defaultName?: boolean }
  /** Remove the active table's fields and item container; the name and position stay. */
  | { type: 'clearTable' }
  /**
   * Move field `index` of the active table to the first table without an item
   * container, creating one named `page` (or `table-N`) when none exists. The
   * active table stays active.
   */
  | { type: 'moveFieldToPage'; index: number }
  /** Rename the active table; an invalid or taken name leaves the draft unchanged. */
  | { type: 'renameTable'; name: string }
  /** Remove the active table; the last table stays. */
  | { type: 'removeTable' }
  | { type: 'selectTable'; index: number }
  /** Move a table to another position; the active table stays the same table. */
  | { type: 'moveTable'; from: number; to: number }
  /** Mark or unmark the active table as optional. */
  | { type: 'setTableOptional'; optional: boolean }
  | { type: 'addField'; field: NewField }
  | { type: 'updateField'; index: number; patch: FieldPatch }
  /** Replace the field at `index` in place: options, selectors, fingerprint, and counts. */
  | { type: 'replaceField'; index: number; field: NewField }
  | {
      type: 'replaceSelectors';
      index: number;
      selectors: ProtocolCandidate[];
      fingerprint?: DraftField['fingerprint'];
      count: number | null;
      coverage?: DraftField['coverage'];
      sample: string | null;
    }
  | { type: 'removeField'; index: number }
  | { type: 'moveField'; from: number; to: number }
  | { type: 'setItem'; item: DraftItem | null }
  | { type: 'addExclusion'; candidate: ProtocolCandidate }
  | { type: 'removeExclusion'; index: number }
  | { type: 'setItemCounts'; count: number | null; total: number | null; withinCount?: number | null; table?: number }
  /** Set or clear (null) the item container's list parent. */
  | { type: 'setWithin'; within: ProtocolCandidate[] | null; fingerprint?: DraftField['fingerprint']; inferred?: boolean }
  | { type: 'setFieldCounts'; counts: { count: number | null; sample: string | null; coverage?: DraftField['coverage'] }[]; table?: number }
  /** Set or clear (null) the paginate settings; setting them wraps the driving table's extract in a custom sequence. */
  | { type: 'setPagination'; pagination: DraftPagination | null }
  | { type: 'updatePagination'; patch: PaginationPatch }
  /** Add a step to a flow (the active one when absent); without any flow the first step creates a called flow. */
  | { type: 'addStep'; step: NewDraftStep; flow?: number; insertAt?: number }
  | { type: 'updateStep'; flow: number; index: number; patch: StepPatch }
  | { type: 'replaceStepTarget'; flow: number; index: number; selectors: ProtocolCandidate[]; fingerprint?: DraftField['fingerprint']; frame?: FrameTarget; count: number | null }
  | { type: 'addFlow'; name: string }
  | { type: 'updateFlow'; index: number; patch: FlowPatch }
  /** Make a flow reactive with this trigger. */
  | { type: 'setTrigger'; index: number; trigger: DraftTarget }
  | { type: 'removeFlow'; index: number }
  | { type: 'duplicateFlow'; index: number }
  | { type: 'selectFlow'; index: number }
  | { type: 'moveBlock'; from: BlockPath; to: BlockPath }
  | { type: 'customizeSequence' }
  | { type: 'resetSequence' }
  /** Set or clear (null) the active table's frame. */
  | { type: 'setTableFrame'; frame: FrameTarget | null }
  /** Replace every frame target whose primary candidate is `key` (`strategy=value`): tables, step targets, and the pagination target. */
  | { type: 'replaceFrame'; key: string; frame: FrameTarget }
  | { type: 'removeStep'; flow: number; index: number }
  | { type: 'moveStep'; flow: number; from: number; to: number }
  /** Counts per flow, per step. */
  | { type: 'setStepCounts'; counts: (number | null)[][] }
  | { type: 'setName'; name: string }
  /** Set a description, trimmed; empty removes it. Length is checked by the session. */
  | { type: 'setDescription'; target: DescriptionTarget; text: string }
  /** Add a validated tag to the draft (idempotent). */
  | { type: 'addTag'; tag: string }
  /** Remove a tag from the draft. */
  | { type: 'removeTag'; tag: string }
  /** Set `browser.humanize`, or remove it and drop an empty `browser` block. */
  | { type: 'setHumanize'; on: boolean }
  | { type: 'setVar'; name: string; value: string }
  /** Replace the URL template; an invalid template leaves the draft unchanged. */
  | { type: 'setUrl'; url: string }
  /** Add a variable nothing uses yet; an invalid or taken name leaves the draft unchanged. */
  | { type: 'addVar'; name: string }
  /** Rename a variable and each `{from}` in the template and `fill` step values. */
  | { type: 'renameVar'; from: string; to: string }
  /** Remove a variable; each use becomes its value, encoded in the template and raw in steps. */
  | { type: 'removeVar'; name: string }
  /** Add a variable with a value and kind, for a fill that creates it; the name must be free. */
  | { type: 'declareVar'; name: string; value: string; secret?: boolean; path?: boolean }
  /** Mark a variable secret or not, or switch it between text and path; an external variable is left alone. */
  | { type: 'setVarKind'; name: string; secret?: boolean; varType?: 'string' | 'path'; raw?: boolean }
  /** Add a capture; its name is made unique against tables, captures, and `downloads`. */
  | { type: 'addCapture'; capture: Pick<DraftCapture, 'name' | 'match'> & Partial<Pick<DraftCapture, 'count' | 'optional' | 'description'>> }
  | { type: 'updateCapture'; index: number; patch: Partial<Pick<DraftCapture, 'name' | 'match' | 'count' | 'optional' | 'description'>> }
  | { type: 'removeCapture'; index: number }
  /** Unified step-tree path-addressed actions across main `steps` and `flows[].steps`. */
  | { type: 'insertStepAt'; owner: StepOwner; parentPath?: StepPathSegment[]; branch?: StepBranch; at?: number; step: DraftStep }
  | { type: 'updateStepAt'; owner: StepOwner; path: StepPath; patch: StepPatch }
  | { type: 'removeStepAt'; owner: StepOwner; path: StepPath }
  | { type: 'moveStepAt'; owner: StepOwner; from: StepPath; toParentPath?: StepPathSegment[]; toBranch?: StepBranch; toIndex: number }
  | { type: 'toggleStepDisabledAt'; owner: StepOwner; path: StepPath }
  | { type: 'setStepTargetAt'; owner: StepOwner; path: StepPath; target: DraftStepTarget | null; count?: number | null; scopedCount?: { matched: number; total: number } | null }
  | { type: 'setScopedCountAt'; owner: StepOwner; path: StepPath; scopedCount: { matched: number; total: number } | null }
  /** Top-level reusable named lists actions. */
  | { type: 'addList'; list: Omit<DraftList, 'count' | 'total' | 'error'> & Partial<Pick<DraftList, 'count' | 'total'>> }
  | {
      type: 'updateList';
      index: number;
      patch: {
        name?: string;
        selectors?: ProtocolCandidate[];
        within?: ProtocolCandidate[] | null;
        withinFingerprint?: DraftList['withinFingerprint'];
        exclude?: ProtocolCandidate[];
        frame?: FrameTarget | null;
        fingerprint?: DraftList['fingerprint'];
      };
    }
  | { type: 'removeList'; index: number }
  | { type: 'promoteInlineList'; source: { kind: 'each'; owner: StepOwner; path: StepPath } | { kind: 'table'; table: number }; name?: string }
  | { type: 'setListCounts'; counts: { count: number | null; total: number | null; withinCount?: number | null }[] }
  /** Switch a table's row source between `per-extract`, `named-list`, and `inline-list`. */
  | { type: 'setTableRowSource'; table?: number; mode: 'per-extract' | 'named-list' | 'inline-list'; list?: string }
  /** Select the active browse-recording target: `'main'` (Steps tree) or flow index. */
  | { type: 'selectRecordingTarget'; target: StepOwner }
  | { type: 'markSaved' };

/** The object with its `description` set to `text`, or removed when `text` is empty. */
function withDescription<T extends { description?: string }>(value: T, text: string): T {
  const { description: _, ...rest } = value;
  return (text ? { ...rest, description: text } : rest) as T;
}

/** Actions that only refresh live data and do not make the draft dirty. */
const CLEAN_ACTIONS = new Set<DraftAction['type']>([
  'setItemCounts',
  'setFieldCounts',
  'setStepCounts',
  'setListCounts',
  'setScopedCountAt',
  'markSaved',
  'selectTable',
  'selectFlow',
  'selectRecordingTarget',
]);

/** Primary selector as a key, to tell whether two steps act on the same element. */
const targetKey = (step: { target?: DraftStepTarget }) => {
  if (!isDraftSelectorTarget(step.target)) return null;
  const primary = step.target.selectors[0];
  return primary ? `${primary.strategy}=${primary.value}` : null;
};

function applyStepPatch(step: DraftStep, patch: StepPatch): DraftStep {
  const next: DraftStep = { ...step };
  const kindChanged = patch.kind !== undefined && patch.kind !== step.kind;
  if (patch.kind !== undefined) next.kind = patch.kind;
  if (patch.window !== undefined) next.window = patch.window;
  if (patch.optional !== undefined) next.optional = patch.optional;
  if (patch.pickOption !== undefined) {
    if (patch.pickOption) next.pickOption = true;
    else delete next.pickOption;
  }
  if (patch.disabled !== undefined) next.disabled = patch.disabled;
  if (patch.until === null) delete next.until;
  else if (patch.until !== undefined) next.until = patch.until;
  if (patch.target === null) {
    delete next.target;
    next.count = null;
    delete next.scopedCount;
  } else if (patch.target !== undefined) {
    next.target = patch.target;
    next.count = null;
    delete next.scopedCount;
  }
  if (patch.scope === 'page') delete next.scope;
  else if (patch.scope !== undefined) next.scope = patch.scope;
  if (patch.submit === 'ask') delete next.submit;
  else if (patch.submit !== undefined) next.submit = patch.submit;
  if (patch.timeoutMs === null) delete next.timeoutMs;
  else if (patch.timeoutMs !== undefined) next.timeoutMs = patch.timeoutMs;
  if (patch.value === null) delete next.value;
  else if (patch.value !== undefined) next.value = patch.value;
  if (patch.goal !== undefined) next.goal = patch.goal;
  if (patch.llm === null || patch.llm === '') delete next.llm;
  else if (patch.llm !== undefined) next.llm = patch.llm;
  if (patch.maxTurns === null) delete next.maxTurns;
  else if (patch.maxTurns !== undefined) next.maxTurns = patch.maxTurns;
  if (patch.label === null || patch.label === '') delete next.label;
  else if (patch.label !== undefined) next.label = patch.label;
  // Control-flow & data step patches
  if (patch.table !== undefined) next.table = patch.table;
  if (patch.flow !== undefined) next.flow = patch.flow;
  if (patch.list === null) delete next.list;
  else if (patch.list !== undefined) {
    next.list = patch.list;
    delete next.item;
  }
  if (patch.item === null) delete next.item;
  else if (patch.item !== undefined) {
    next.item = patch.item;
    delete next.list;
  }
  if (patch.within === null || patch.within === '') delete next.within;
  else if (patch.within !== undefined) next.within = patch.within;
  if (patch.as !== undefined) next.as = patch.as;
  if (patch.index === null || patch.index === '') delete next.index;
  else if (patch.index !== undefined) next.index = patch.index;
  if (patch.condition !== undefined) next.condition = patch.condition;
  if (patch.hasElse === true && next.else === undefined) next.else = [];
  else if (patch.hasElse === false) delete next.else;
  if (patch.mode !== undefined) next.mode = patch.mode;
  if (patch.param === null) delete next.param;
  else if (patch.param !== undefined) next.param = patch.param;
  if (patch.limit !== undefined) next.limit = patch.limit;
  if (patch.stopRules !== undefined) next.stopRules = patch.stopRules;
  if (patch.delayMs !== undefined) next.delayMs = patch.delayMs;
  if (patch.driving === null || patch.driving === '') delete next.driving;
  else if (patch.driving !== undefined) next.driving = patch.driving;

  if (kindChanged) {
    if (next.kind !== 'fill') delete next.pickOption;
    if (next.kind !== 'agent') {
      delete next.goal;
      delete next.llm;
      delete next.maxTurns;
      delete next.scope;
      delete next.submit;
    }
    switch (next.kind) {
      case 'agent':
        next.goal = next.goal ?? '';
        if (next.until === 'networkidle' || next.until === 'response') delete next.until;
        if (next.until !== 'appears' && next.until !== 'disappears') {
          delete next.target;
          next.count = null;
        }
        break;
      case 'await-user':
        delete next.value;
        if (next.until !== 'appears' && next.until !== 'disappears') next.until = 'appears';
        break;
      case 'click':
        delete next.value;
        delete next.until;
        break;
      case 'fill':
        delete next.until;
        if (next.value === undefined && patch.value === undefined) next.value = '';
        break;
      case 'press':
        delete next.until;
        if (!next.value && patch.value === undefined) next.value = 'Enter';
        break;
      case 'wait':
        if (next.until !== 'appears' && next.until !== 'disappears' && next.until !== 'networkidle' && next.until !== 'response') delete next.until;
        if (next.until === 'appears' || next.until === 'disappears') {
          delete next.value;
        } else if (next.until === 'networkidle') {
          delete next.target;
          next.count = null;
          delete next.value;
        } else if (next.until === 'response') {
          delete next.target;
          next.count = null;
          if (patch.value === undefined && (!next.value || /^\d+$/.test(next.value))) next.value = '';
        } else if (!next.target && patch.value === undefined && !(typeof next.value === 'string' && /^\d+$/.test(next.value))) {
          next.value = '1000';
        }
        break;
      case 'download':
        delete next.until;
        break;
    }
  }

  // Switching wait mode via `until` updates target/value cleanly.
  if (next.kind === 'wait' && patch.until !== undefined) {
    if (patch.until === null) {
      delete next.target;
      next.count = null;
      if (patch.value === undefined && !(typeof next.value === 'string' && /^\d+$/.test(next.value))) next.value = '1000';
    } else if (patch.until === 'appears' || patch.until === 'disappears') {
      if (patch.value === undefined) delete next.value;
    } else if (patch.until === 'networkidle') {
      delete next.target;
      next.count = null;
      delete next.value;
    } else if (patch.until === 'response') {
      delete next.target;
      next.count = null;
      if (patch.value === undefined && (!next.value || /^\d+$/.test(next.value))) next.value = '';
    }
  }

  // Clearing a wait step's target falls back to a valid millisecond delay only when no `until` mode is set.
  if (next.kind === 'wait' && !next.until && patch.target === null && !(typeof next.value === 'string' && /^\d+$/.test(next.value))) {
    next.value = '1000';
  }
  // An agent step watches a target only for until appears or disappears.
  if (next.kind === 'agent' && patch.until !== undefined && next.until !== 'appears' && next.until !== 'disappears') {
    delete next.target;
    next.count = null;
  }
  return next;
}

function move<T>(list: readonly T[], from: number, to: number): T[] {
  const out = [...list];
  if (from < 0 || from >= out.length) return out;
  const [entry] = out.splice(from, 1);
  out.splice(Math.max(0, Math.min(to, out.length)), 0, entry!);
  return out;
}

function applyFieldPatch(field: DraftField, patch: FieldPatch): DraftField {
  const next: DraftField = { ...field };
  if (patch.name !== undefined) next.name = patch.name;
  if (patch.type !== undefined) next.type = patch.type;
  if (patch.scope !== undefined) {
    next.scope = patch.scope;
    if (patch.scope === 'item' || patch.scope === 'page') delete next.self;
  }
  if (patch.self !== undefined) {
    if (patch.self) {
      next.self = true;
      next.selectors = [];
      delete next.value;
    } else {
      delete next.self;
    }
  }
  if (patch.value === null) delete next.value;
  else if (patch.value !== undefined) {
    next.value = patch.value;
    next.selectors = [];
    delete next.self;
    delete next.attr;
  }
  if (patch.optional !== undefined) next.optional = patch.optional;
  if (patch.key !== undefined) next.key = patch.key;
  if (patch.fallback !== undefined) next.fallback = patch.fallback;
  if (patch.hover !== undefined) next.hover = patch.hover;
  if (patch.attr === null || patch.attr === '') delete next.attr;
  else if (patch.attr !== undefined) next.attr = patch.attr;
  if (patch.recipe === null || patch.recipe === '') delete next.recipe;
  else if (patch.recipe !== undefined) next.recipe = patch.recipe;
  if (patch.overrideUrl === null) delete next.overrideUrl;
  else if (patch.overrideUrl !== undefined) next.overrideUrl = patch.overrideUrl;
  if (patch.vars === null) delete next.vars;
  else if (patch.vars !== undefined) next.vars = patch.vars;
  if (patch.delayMs === null || patch.delayMs === 0) delete next.delayMs;
  else if (patch.delayMs !== undefined) next.delayMs = patch.delayMs;
  if (patch.timeoutMs === null) delete next.timeoutMs;
  else if (patch.timeoutMs !== undefined) next.timeoutMs = patch.timeoutMs;
  return next;
}

function toDraftField(f: NewField): DraftField {
  return {
    name: f.name,
    type: f.type,
    scope: f.scope,
    selectors: f.self || f.value !== undefined ? [] : f.selectors,
    ...(f.self ? { self: true } : {}),
    ...(f.value !== undefined ? { value: f.value } : {}),
    ...(f.attr && f.value === undefined ? { attr: f.attr } : {}),
    optional: f.optional ?? false,
    key: f.key ?? false,
    ...(f.fallback ? { fallback: true } : {}),
    ...(f.hover ? { hover: true } : {}),
    ...(f.fingerprint ? { fingerprint: f.fingerprint } : {}),
    ...(f.recipe ? { recipe: f.recipe } : {}),
    ...(f.overrideUrl !== undefined ? { overrideUrl: f.overrideUrl } : {}),
    ...(f.vars ? { vars: f.vars } : {}),
    ...(f.delayMs !== undefined && f.delayMs > 0 ? { delayMs: f.delayMs } : {}),
    ...(f.timeoutMs !== undefined ? { timeoutMs: f.timeoutMs } : {}),
    count: f.count ?? null,
    ...(f.coverage !== undefined ? { coverage: f.coverage } : {}),
    sample: f.sample ?? null,
  };
}

/**
 * A table that just got its first field: a name the recorder chose becomes
 * `items` for a list or `page` for a page table, unless one of `others` has it.
 */
export function followMode(table: DraftTable, others: readonly DraftTable[]): DraftTable {
  if (!table.defaultName || table.fields.length === 0) return table;
  const { defaultName: _d, ...rest } = table;
  const name = tableMode(table) === 'list' ? SHORTHAND_TABLE : 'page';
  if (!others.some((t) => t.name === name)) return { ...rest, name };
  // A default name that says the other mode (a list still called `page`) gives way to a free `table-N`.
  const wrong = (name === SHORTHAND_TABLE && rest.name === 'page') || (name === 'page' && rest.name === SHORTHAND_TABLE);
  if (!wrong) return rest;
  const taken = new Set(others.map((t) => t.name));
  for (let n = others.length + 1; ; n++) if (!taken.has(`table-${n}`)) return { ...rest, name: `table-${n}` };
}

/** The draft with a flow's steps replaced. */
function withFlowSteps(draft: Draft, index: number, steps: DraftStep[]): Draft {
  return { ...draft, flows: draft.flows.map((f, i) => (i === index ? { ...f, steps } : f)) };
}

/** In a custom sequence or step tree, rename (or drop, with null) the blocks/steps naming a flow or table. */
function withSequenceNames(draft: Draft, kind: 'flow' | 'extract', from: string, to: string | null): Draft {
  const rewriteTree = (steps: readonly DraftStep[]): DraftStep[] => {
    const out: DraftStep[] = [];
    for (const s of steps) {
      if (kind === 'flow' && s.kind === 'call' && s.flow === from) {
        if (to !== null) out.push({ ...s, flow: to });
        continue;
      }
      if (kind === 'extract' && s.kind === 'extract' && s.table === from) {
        if (to !== null) out.push({ ...s, table: to });
        continue;
      }
      if (s.kind === 'each' && s.do) out.push({ ...s, do: rewriteTree(s.do) });
      else if (s.kind === 'if') out.push({ ...s, ...(s.then ? { then: rewriteTree(s.then) } : {}), ...(s.else ? { else: rewriteTree(s.else) } : {}) });
      else if (s.kind === 'paginate' && s.do) out.push({ ...s, do: rewriteTree(s.do) });
      else out.push(s);
    }
    return out;
  };
  let next = draft;
  if (next.sequence.custom) {
    next = { ...next, sequence: { custom: true, blocks: mapBlocks(next.sequence.blocks, kind, (name) => (name === from ? to : name)) } };
  }
  if (next.stepsCustom) {
    next = { ...next, steps: rewriteTree(next.steps ?? []) };
  }
  next = { ...next, flows: next.flows.map((f) => ({ ...f, steps: rewriteTree(f.steps) })) };
  return next;
}

/** The draft with table `index` replaced. */
function withTable(draft: Draft, index: number, table: DraftTable): Draft {
  return { ...draft, tables: draft.tables.map((t, i) => (i === index ? table : t)) };
}

/** The pure draft state machine. Every result is re-validated. */
export function reduceDraft(draft: Draft, action: DraftAction): Draft {
  let next: Draft = draft;
  const at = draft.activeTable;
  const table = currentTable(draft);
  const setActive = (patch: Partial<DraftTable>) => withTable(draft, at, { ...table, ...patch });
  switch (action.type) {
    case 'addTable':
      if (tableNameError(draft, action.name)) return draft;
      next = {
        ...draft,
        tables: [...draft.tables, { name: action.name, item: null, fields: [], ...(action.defaultName ? { defaultName: true } : {}) }],
        activeTable: draft.tables.length,
      };
      // A custom sequence extracts the new table at its end, so it stays valid.
      if (draft.sequence.custom) next = { ...next, sequence: { custom: true, blocks: [...draft.sequence.blocks, { extract: action.name }] } };
      break;
    case 'renameTable': {
      if (tableNameError(draft, action.name, at)) return draft;
      if (action.name === table.name) return draft;
      const { defaultName: _d, ...rest } = table;
      next = withSequenceNames(withTable(draft, at, { ...rest, name: action.name }), 'extract', table.name, action.name);
      break;
    }
    case 'clearTable': {
      const { frame: _frame, ...rest } = table;
      next = withTable(draft, at, { ...rest, item: null, fields: [] });
      break;
    }
    case 'setTableFrame': {
      const { frame: _frame, ...rest } = table;
      next = withTable(draft, at, action.frame ? { ...rest, frame: action.frame } : rest);
      break;
    }
    case 'replaceFrame': {
      const swap = <T extends { frame?: FrameTarget }>(owner: T): T => {
        const primary = owner.frame?.selectors[0];
        return primary && `${primary.strategy}=${primary.value}` === action.key ? { ...owner, frame: action.frame } : owner;
      };
      const pagination = draft.pagination;
      const swapStepFrames = (steps: readonly DraftStep[]): DraftStep[] =>
        mapSteps(steps, (st) => (isDraftSelectorTarget(st.target) ? { ...st, target: swap(st.target) } : st));
      next = {
        ...draft,
        lists: (draft.lists ?? []).map(swap),
        steps: swapStepFrames(draft.steps ?? []),
        tables: draft.tables.map(swap),
        flows: draft.flows.map((f) => ({
          ...f,
          ...(f.trigger ? { trigger: swap(f.trigger) } : {}),
          steps: swapStepFrames(f.steps),
        })),
        pagination: pagination?.target ? { ...pagination, target: swap(pagination.target) } : pagination,
      };
      break;
    }
    case 'moveFieldToPage': {
      const field = table.fields[action.index];
      if (!field) return draft;
      const { coverage: _c, ...moved } = field;
      let tables = draft.tables.map((t, i) => (i === at ? { ...t, fields: t.fields.filter((_, j) => j !== action.index) } : t));
      let target = tables.findIndex((t) => t.item === null);
      if (target === -1) {
        tables = [...tables, { name: defaultTableName({ tables }), item: null, fields: [], defaultName: true }];
        target = tables.length - 1;
      }
      const into = tables[target]!;
      const name = uniqueName(moved.name, into.fields.map((f) => f.name));
      const fields = [...into.fields, { ...moved, name, scope: 'page' as const, ...(moved.key && into.fields.some((f) => f.key) ? { key: false } : {}) }];
      const others = tables.filter((_, i) => i !== target);
      tables = tables.map((t, i) => (i === target ? followMode({ ...into, fields }, others) : t));
      next = { ...draft, tables };
      break;
    }
    case 'removeTable': {
      if (draft.tables.length < 2) return draft;
      const tables = draft.tables.filter((_, i) => i !== at);
      next = withSequenceNames({ ...draft, tables, activeTable: Math.min(at, tables.length - 1) }, 'extract', table.name, null);
      if (next.pagination?.table === table.name) {
        const { table: _t, ...settings } = next.pagination;
        next = { ...next, pagination: settings };
      }
      break;
    }
    case 'selectTable':
      if (!draft.tables[action.index] || action.index === at) return draft;
      next = { ...draft, activeTable: action.index };
      break;
    case 'moveTable': {
      if (!draft.tables[action.from] || action.from === action.to) return draft;
      const tables = move(draft.tables, action.from, action.to);
      next = { ...draft, tables, activeTable: tables.indexOf(draft.tables[at]!) };
      break;
    }
    case 'setTableOptional': {
      const current = draft.tables[at]!;
      if (!!current.optional === action.optional) return draft;
      const { optional: _, ...rest } = current;
      const updated: DraftTable = action.optional ? { ...rest, optional: true } : rest;
      next = { ...draft, tables: draft.tables.map((t, i) => (i === at ? updated : t)) };
      break;
    }
    case 'addField': {
      const field = toDraftField(action.field);
      let fields = [...table.fields, field];
      if (field.key) fields = fields.map((other, i) => (i === fields.length - 1 ? other : { ...other, key: false }));
      const others = draft.tables.filter((_, i) => i !== at);
      const updatedTable = followMode({ ...table, fields }, others);
      next = withTable(draft, at, updatedTable);
      if (updatedTable.name !== table.name) {
        next = withSequenceNames(next, 'extract', table.name, updatedTable.name);
      }
      break;
    }
    case 'replaceField': {
      const prev = table.fields[action.index];
      if (!prev) return draft;
      // The fallback and hover flags are set on the field row, not in the selection form: keep them unless the field says otherwise.
      const field = toDraftField({
        ...action.field,
        fallback: action.field.fallback ?? prev.fallback ?? false,
        hover: action.field.hover ?? prev.hover ?? false,
      });
      const fields = table.fields.map((f, i) => (i === action.index ? field : field.key ? { ...f, key: false } : f));
      next = setActive({ fields });
      break;
    }
    case 'updateField': {
      let fields = table.fields.map((f, i) => (i === action.index ? applyFieldPatch(f, action.patch) : f));
      if (action.patch.key) fields = fields.map((f, i) => (i === action.index ? f : { ...f, key: false }));
      next = setActive({ fields });
      break;
    }
    case 'replaceSelectors':
      next = setActive({
        fields: table.fields.map((f, i) => {
          if (i !== action.index) return f;
          const { fingerprint: _fp, ...rest } = f;
          return {
            ...rest,
            selectors: action.selectors,
            ...(action.fingerprint ? { fingerprint: action.fingerprint } : {}),
            count: action.count,
            ...(action.coverage !== undefined ? { coverage: action.coverage } : {}),
            sample: action.sample,
          };
        }),
      });
      break;
    case 'removeField':
      next = setActive({ fields: table.fields.filter((_, i) => i !== action.index) });
      break;
    case 'moveField':
      next = setActive({ fields: move(table.fields, action.from, action.to) });
      break;
    case 'setItem':
      next = setActive({
        item: action.item,
        fields: action.item ? table.fields : table.fields.map((f) => (f.scope === 'item' ? { ...f, scope: 'page' as const } : f)),
      });
      break;
    case 'addExclusion':
      if (!table.item) return draft;
      next = setActive({ item: { ...table.item, exclude: [...table.item.exclude, action.candidate] } });
      break;
    case 'removeExclusion':
      if (!table.item) return draft;
      next = setActive({ item: { ...table.item, exclude: table.item.exclude.filter((_, i) => i !== action.index) } });
      break;
    case 'setItemCounts': {
      const t = action.table ?? at;
      const target = draft.tables[t];
      if (!target?.item) return draft;
      next = withTable(draft, t, {
        ...target,
        item: { ...target.item, count: action.count, total: action.total, ...(action.withinCount !== undefined && target.item.within ? { withinCount: action.withinCount } : {}) },
      });
      break;
    }
    case 'setWithin': {
      if (!table.item) return draft;
      const { within: _w, withinFingerprint: _f, withinCount: _c, withinInferred: _i, ...rest } = table.item;
      next = setActive({
        item: action.within && action.within.length > 0
          ? {
              ...rest,
              within: action.within,
              ...(action.fingerprint ? { withinFingerprint: action.fingerprint } : {}),
              withinCount: action.within[0]!.count ?? null,
              ...(action.inferred ? { withinInferred: true } : {}),
            }
          : rest,
      });
      break;
    }
    case 'setFieldCounts': {
      const t = action.table ?? at;
      const target = draft.tables[t];
      if (!target) return draft;
      next = withTable(draft, t, { ...target, fields: target.fields.map((f, i) => (action.counts[i] ? { ...f, ...action.counts[i] } : f)) });
      break;
    }
    case 'setPagination': {
      next = { ...draft, pagination: action.pagination };
      const blocks = draft.sequence.blocks;
      if (draft.sequence.custom && action.pagination && !blocks.some((b) => 'paginate' in b)) {
        // Marking pagination wraps the driving table's extract block in a new paginate block, where it stood.
        const driving = action.pagination.table ?? table.name;
        const at = blocks.findIndex((b) => 'extract' in b && b.extract === driving);
        const wrapped: DraftBlock[] = at < 0 ? [...blocks, { paginate: { do: [{ extract: driving }] } }] : blocks.map((b, i) => (i === at ? { paginate: { do: [{ extract: driving }] } } : b));
        next = { ...next, sequence: { custom: true, blocks: wrapped } };
      } else if (draft.sequence.custom && !action.pagination) {
        // Clearing pagination keeps the blocks it repeated, in place.
        next = { ...next, sequence: { custom: true, blocks: blocks.flatMap((b) => ('paginate' in b ? b.paginate.do : [b])) } };
      }
      break;
    }
    case 'updatePagination': {
      if (!draft.pagination) return draft;
      const { table: driving, target: targetPatch, timeoutMs: timeoutPatch, ...patch } = action.patch;
      const { table: _t, target: existingTarget, timeoutMs: existingTimeout, ...settings } = draft.pagination;
      next = {
        ...draft,
        pagination: {
          ...settings,
          ...patch,
          ...(targetPatch === null ? {} : existingTarget ? { target: existingTarget } : {}),
          ...(timeoutPatch === null ? {} : timeoutPatch !== undefined ? { timeoutMs: timeoutPatch } : existingTimeout !== undefined ? { timeoutMs: existingTimeout } : {}),
          ...(driving === null ? {} : driving !== undefined ? { table: driving } : draft.pagination.table ? { table: draft.pagination.table } : {}),
        },
      };
      break;
    }
    case 'addFlow': {
      if (flowNameError(draft, action.name)) return draft;
      const flows = [...draft.flows, { name: action.name, steps: [] }];
      next = { ...draft, flows, activeFlow: flows.length - 1 };
      if (draft.sequence.custom) {
        const blocks = [...draft.sequence.blocks];
        blocks.splice(flowInsertAt(blocks), 0, { flow: action.name });
        next = { ...next, sequence: { custom: true, blocks } };
      }
      break;
    }
    case 'updateFlow': {
      const flow = draft.flows[action.index];
      if (!flow) return draft;
      const { patch } = action;
      let updated: DraftFlow = { ...flow };
      if (patch.name !== undefined && patch.name !== flow.name) {
        if (flowNameError(draft, patch.name, action.index)) return draft;
        updated.name = patch.name;
      }
      if (patch.trigger === null) {
        const { trigger: _t, maxRetries: _m, recover: _r, ...rest } = updated;
        updated = rest;
      }
      if (patch.maxRetries === null) delete updated.maxRetries;
      else if (patch.maxRetries !== undefined) updated.maxRetries = patch.maxRetries;
      if (patch.recover === null) delete updated.recover;
      else if (patch.recover !== undefined) updated.recover = patch.recover;
      next = { ...draft, flows: draft.flows.map((f, i) => (i === action.index ? updated : f)) };
      if (updated.name !== flow.name) next = withSequenceNames(next, 'flow', flow.name, updated.name);
      if (flow.trigger && !updated.trigger && next.sequence.custom) {
        // A flow made called again runs where called flows start.
        const blocks = [...next.sequence.blocks];
        blocks.splice(flowInsertAt(blocks), 0, { flow: updated.name });
        next = { ...next, sequence: { custom: true, blocks } };
      }
      break;
    }
    case 'setTrigger': {
      const flow = draft.flows[action.index];
      if (!flow) return draft;
      next = withSequenceNames({ ...draft, flows: draft.flows.map((f, i) => (i === action.index ? { ...f, trigger: action.trigger } : f)) }, 'flow', flow.name, null);
      break;
    }
    case 'removeFlow': {
      const flow = draft.flows[action.index];
      if (!flow) return draft;
      const flows = draft.flows.filter((_, i) => i !== action.index);
      const active = draft.activeFlow;
      const activeFlow = flows.length === 0 ? null : active === null ? 0 : active > action.index ? active - 1 : Math.min(active, flows.length - 1);
      next = withSequenceNames({ ...draft, flows, activeFlow }, 'flow', flow.name, null);
      break;
    }
    case 'duplicateFlow': {
      const flow = draft.flows[action.index];
      if (!flow) return draft;
      const copy: DraftFlow = { ...structuredClone(flow), name: defaultFlowName(draft, `${flow.name}-copy`) };
      const flows = [...draft.flows.slice(0, action.index + 1), copy, ...draft.flows.slice(action.index + 1)];
      next = { ...draft, flows, activeFlow: action.index + 1 };
      if (draft.sequence.custom && !copy.trigger) {
        const blocks = [...draft.sequence.blocks];
        blocks.splice(flowInsertAt(blocks), 0, { flow: copy.name });
        next = { ...next, sequence: { custom: true, blocks } };
      }
      break;
    }
    case 'selectFlow':
      if (!draft.flows[action.index] || action.index === draft.activeFlow) return draft;
      next = { ...draft, activeFlow: action.index };
      break;
    case 'moveBlock':
      next = { ...draft, sequence: { custom: true, blocks: moveBlock(draftSequence(draft), action.from, action.to) } };
      break;
    case 'customizeSequence':
      if (draft.sequence.custom) return draft;
      next = { ...draft, sequence: { custom: true, blocks: draftSequence(draft) } };
      break;
    case 'resetSequence':
      if (!draft.sequence.custom) return draft;
      next = { ...draft, sequence: { custom: false, blocks: defaultDraftSequence(draft) } };
      break;
    case 'addStep': {
      const s = action.step;
      const step: DraftStep = {
        kind: s.kind,
        ...(s.target
          ? { target: { selectors: s.target.selectors, ...(s.target.fingerprint ? { fingerprint: s.target.fingerprint } : {}), ...(s.target.frame ? { frame: s.target.frame } : {}) } }
          : {}),
        ...(s.value !== undefined ? { value: s.value } : {}),
        ...(s.until ? { until: s.until } : {}),
        ...(s.timeoutMs !== undefined ? { timeoutMs: s.timeoutMs } : {}),
        ...(s.goal !== undefined ? { goal: s.goal } : {}),
        ...(s.llm !== undefined ? { llm: s.llm } : {}),
        ...(s.maxTurns !== undefined ? { maxTurns: s.maxTurns } : {}),
        ...(s.scope !== undefined ? { scope: s.scope } : {}),
        ...(s.submit !== undefined ? { submit: s.submit } : {}),
        ...(s.label !== undefined ? { label: s.label } : {}),
        window: s.window ?? 'same',
        optional: s.optional ?? false,
        ...(s.pickOption ? { pickOption: true } : {}),
        disabled: false,
        count: s.count ?? null,
      };
      let base = draft;
      let index = action.flow ?? draft.activeFlow;
      if (index === null || !draft.flows[index]) {
        // The first recorded step creates a called flow, makes it active, and puts it in the sequence.
        base = reduceDraft(draft, { type: 'addFlow', name: defaultFlowName(draft) });
        index = base.flows.length - 1;
      }
      const flow = base.flows[index]!;
      const last = flow.steps.at(-1);
      // Typing into the same input again replaces the value instead of adding a step.
      const replaces =
        action.insertAt === undefined &&
        step.kind === 'fill' &&
        last?.kind === 'fill' &&
        targetKey(last) !== null &&
        targetKey(last) === targetKey(step) &&
        last.window === step.window;
      let steps: DraftStep[];
      if (replaces) {
        const { pickOption: _prev, ...restLast } = last;
        steps = [...flow.steps.slice(0, -1), { ...restLast, value: step.value ?? '', ...(step.pickOption ? { pickOption: true } : {}) }];
      } else if (action.insertAt !== undefined) {
        const pos = Math.max(0, Math.min(action.insertAt, flow.steps.length));
        steps = [...flow.steps.slice(0, pos), step, ...flow.steps.slice(pos)];
      } else {
        steps = [...flow.steps, step];
      }
      next = withFlowSteps(base, index, steps);
      break;
    }
    case 'updateStep': {
      const flow = draft.flows[action.flow];
      if (!flow) return draft;
      next = withFlowSteps(draft, action.flow, flow.steps.map((s, i) => (i === action.index ? applyStepPatch(s, action.patch) : s)));
      break;
    }
    case 'replaceStepTarget': {
      const flow = draft.flows[action.flow];
      if (!flow) return draft;
      next = withFlowSteps(
        draft,
        action.flow,
        flow.steps.map((s, i) =>
          i === action.index
            ? { ...s, target: { selectors: action.selectors, ...(action.fingerprint ? { fingerprint: action.fingerprint } : {}), ...(action.frame ? { frame: action.frame } : {}) }, count: action.count }
            : s,
        ),
      );
      break;
    }
    case 'removeStep': {
      const flow = draft.flows[action.flow];
      if (!flow) return draft;
      next = withFlowSteps(draft, action.flow, flow.steps.filter((_, i) => i !== action.index));
      break;
    }
    case 'moveStep': {
      const flow = draft.flows[action.flow];
      if (!flow) return draft;
      next = withFlowSteps(draft, action.flow, move(flow.steps, action.from, action.to));
      break;
    }
    case 'setStepCounts':
      next = {
        ...draft,
        flows: draft.flows.map((f, fi) => ({ ...f, steps: f.steps.map((s, i) => (action.counts[fi]?.[i] !== undefined ? { ...s, count: action.counts[fi]![i]! } : s)) })),
      };
      break;
    case 'setName':
      next = { ...draft, name: action.name };
      break;
    case 'setDescription': {
      const text = action.text.trim();
      const target = action.target;
      if (target.kind === 'recipe') next = withDescription(draft, text);
      else if (target.kind === 'table') {
        if (!draft.tables[target.index]) return draft;
        next = { ...draft, tables: draft.tables.map((t, i) => (i === target.index ? withDescription(t, text) : t)) };
      } else {
        if (!draft.vars.some((v) => v.name === target.name)) return draft;
        next = { ...draft, vars: draft.vars.map((v) => (v.name === target.name ? withDescription(v, text.replace(/\s*[\r\n]+\s*/g, ' ')) : v)) };
      }
      break;
    }
    case 'addTag': {
      const existing = draft.tags ?? [];
      if (existing.includes(action.tag)) return draft;
      next = { ...draft, tags: [...existing, action.tag] };
      break;
    }
    case 'removeTag': {
      const existing = draft.tags ?? [];
      if (!existing.includes(action.tag)) return draft;
      next = { ...draft, tags: existing.filter((t) => t !== action.tag) };
      break;
    }
    case 'setHumanize': {
      const { humanize: _, ...rest } = draft.browser ?? {};
      const browser = action.on ? { ...rest, humanize: true } : rest;
      const { browser: __, ...others } = draft;
      next = Object.keys(browser).length > 0 ? { ...others, browser } : others;
      break;
    }
    case 'setVar':
      if (draft.vars.some((v) => v.name === action.name && v.origin)) return draft;
      next = { ...draft, vars: draft.vars.map((v) => (v.name === action.name ? { ...v, value: action.value } : v)) };
      break;
    case 'declareVar':
      if (varNameError(draft, action.name)) return draft;
      next = {
        ...draft,
        vars: [...draft.vars, { name: action.name, value: action.value, added: true, ...(action.secret ? { secret: true as const } : {}), ...(action.path ? { type: 'path' as const } : {}) }],
      };
      break;
    case 'setVarKind': {
      const variable = draft.vars.find((v) => v.name === action.name);
      if (!variable || variable.origin) return draft;
      const { secret: _s, type: _t, raw: _r, ...rest } = variable;
      // A variable has one kind: raw clears secret and path, and either of them clears raw.
      const raw = action.raw === true || (action.raw === undefined && variable.raw === true && !action.secret && action.varType !== 'path');
      const secret = !raw && (action.secret ?? variable.secret === true);
      const path = !raw && (action.varType !== undefined ? action.varType === 'path' : variable.type === 'path');
      // A path is never secret: paths are saved as defaults.
      const updated = { ...rest, ...(raw ? { raw: true as const } : {}), ...(secret && !path ? { secret: true as const } : {}), ...(path ? { type: 'path' as const } : {}) };
      next = { ...draft, vars: draft.vars.map((v) => (v === variable ? updated : v)) };
      break;
    }
    case 'setUrl':
      if (action.url === draft.url || templateProblem(action.url)) return draft;
      next = { ...draft, url: action.url };
      break;
    case 'addVar':
      if (varNameError(draft, action.name)) return draft;
      next = { ...draft, vars: [...draft.vars, { name: action.name, value: '', added: true }] };
      break;
    case 'renameVar': {
      const { from, to } = action;
      if (from === to || !draft.vars.some((v) => v.name === from) || varNameError(draft, to)) return draft;
      next = {
        ...draft,
        url: renameVariable(draft.url, from, to),
        steps: rewriteStepTree(draft.steps ?? [], (value) => renameVariable(value, from, to)),
        flows: rewriteSteps(draft.flows, (value) => renameVariable(value, from, to)),
        vars: draft.vars.map((v) => (v.name === from ? { ...v, name: to } : v)),
      };
      break;
    }
    case 'removeVar': {
      const variable = draft.vars.find((v) => v.name === action.name);
      if (!variable) return draft;
      next = {
        ...draft,
        // A secret's value never lands in the recipe.
        url: inlineVariable(draft.url, variable.name, variable.secret ? '' : variable.value, !variable.raw),
        steps: rewriteStepTree(draft.steps ?? [], (value) => inlineVariable(value, variable.name, variable.secret ? '' : variable.value, false)),
        flows: rewriteSteps(draft.flows, (value) => inlineVariable(value, variable.name, variable.secret ? '' : variable.value, false)),
        vars: draft.vars.filter((v) => v !== variable),
      };
      break;
    }
    case 'addCapture': {
      const { capture } = action;
      const name = uniqueCaptureName(capture.name, captureNamesTaken(draft));
      next = {
        ...draft,
        captures: [
          ...draft.captures,
          { name, match: capture.match, count: capture.count ?? 1, optional: capture.optional ?? false, ...(capture.description ? { description: capture.description } : {}) },
        ],
      };
      break;
    }
    case 'updateCapture': {
      const current = draft.captures[action.index];
      if (!current) return draft;
      const { description, ...patch } = action.patch;
      let updated: DraftCapture = { ...current, ...patch };
      if (description !== undefined) updated = withDescription(updated, description.trim());
      next = { ...draft, captures: draft.captures.map((c, i) => (i === action.index ? updated : c)) };
      break;
    }
    case 'removeCapture':
      if (!draft.captures[action.index]) return draft;
      next = { ...draft, captures: draft.captures.filter((_, i) => i !== action.index) };
      break;
    case 'insertStepAt': {
      const updateOwner = (steps: readonly DraftStep[]) =>
        insertStepAt(steps, action.parentPath ?? [], action.branch, action.at, action.step);
      if (action.owner === 'main') {
        const base = draft.stepsCustom ? (draft.steps ?? []) : defaultDraftSteps(draft);
        next = { ...draft, stepsCustom: true, steps: updateOwner(base) };
      } else {
        const flow = draft.flows[action.owner];
        if (!flow) return draft;
        next = withFlowSteps(draft, action.owner, updateOwner(flow.steps));
      }
      break;
    }
    case 'updateStepAt': {
      if (action.owner === 'main') {
        const base = draft.stepsCustom ? (draft.steps ?? []) : defaultDraftSteps(draft);
        next = { ...draft, stepsCustom: true, steps: updateStepAt(base, action.path, (s) => applyStepPatch(s, action.patch)) };
      } else {
        const flow = draft.flows[action.owner];
        if (!flow) return draft;
        next = withFlowSteps(draft, action.owner, updateStepAt(flow.steps, action.path, (s) => applyStepPatch(s, action.patch)));
      }
      break;
    }
    case 'removeStepAt': {
      if (action.owner === 'main') {
        const base = draft.stepsCustom ? (draft.steps ?? []) : defaultDraftSteps(draft);
        next = { ...draft, stepsCustom: true, steps: removeStepAt(base, action.path) };
      } else {
        const flow = draft.flows[action.owner];
        if (!flow) return draft;
        next = withFlowSteps(draft, action.owner, removeStepAt(flow.steps, action.path));
      }
      break;
    }
    case 'moveStepAt': {
      if (action.owner === 'main') {
        const base = draft.stepsCustom ? (draft.steps ?? []) : defaultDraftSteps(draft);
        next = { ...draft, stepsCustom: true, steps: moveStepAt(base, action.from, action.toParentPath ?? [], action.toBranch, action.toIndex) };
      } else {
        const flow = draft.flows[action.owner];
        if (!flow) return draft;
        next = withFlowSteps(draft, action.owner, moveStepAt(flow.steps, action.from, action.toParentPath ?? [], action.toBranch, action.toIndex));
      }
      break;
    }
    case 'toggleStepDisabledAt': {
      const toggle = (s: DraftStep): DraftStep => ({ ...s, disabled: !s.disabled });
      if (action.owner === 'main') {
        const base = draft.stepsCustom ? (draft.steps ?? []) : defaultDraftSteps(draft);
        next = { ...draft, stepsCustom: true, steps: updateStepAt(base, action.path, toggle) };
      } else {
        const flow = draft.flows[action.owner];
        if (!flow) return draft;
        next = withFlowSteps(draft, action.owner, updateStepAt(flow.steps, action.path, toggle));
      }
      break;
    }
    case 'setStepTargetAt': {
      const applyTarget = (s: DraftStep): DraftStep => {
        const { target: _t, scopedCount: _sc, ...rest } = s;
        return {
          ...rest,
          ...(action.target ? { target: action.target } : {}),
          count: action.count !== undefined ? action.count : null,
          ...(action.scopedCount !== undefined ? { scopedCount: action.scopedCount } : {}),
        };
      };
      if (action.owner === 'main') {
        const base = draft.stepsCustom ? (draft.steps ?? []) : defaultDraftSteps(draft);
        next = { ...draft, stepsCustom: true, steps: updateStepAt(base, action.path, applyTarget) };
      } else {
        const flow = draft.flows[action.owner];
        if (!flow) return draft;
        next = withFlowSteps(draft, action.owner, updateStepAt(flow.steps, action.path, applyTarget));
      }
      break;
    }
    case 'setScopedCountAt': {
      const applyCount = (s: DraftStep): DraftStep => ({ ...s, scopedCount: action.scopedCount });
      if (action.owner === 'main') {
        next = { ...draft, steps: updateStepAt(draft.steps ?? [], action.path, applyCount) };
      } else {
        const flow = draft.flows[action.owner];
        if (!flow) return draft;
        next = withFlowSteps(draft, action.owner, updateStepAt(flow.steps, action.path, applyCount));
      }
      break;
    }
    case 'addList': {
      const name = listNameError(draft, action.list.name) ? defaultListName(draft, action.list.name) : action.list.name;
      const list: DraftList = {
        ...action.list,
        name,
        count: action.list.count ?? null,
        total: action.list.total ?? null,
      };
      next = { ...draft, lists: [...(draft.lists ?? []), list] };
      break;
    }
    case 'updateList': {
      const lists = draft.lists ?? [];
      const current = lists[action.index];
      if (!current) return draft;
      const { patch } = action;
      let updated: DraftList = { ...current };
      let renamedFrom: string | null = null;
      if (patch.name !== undefined && patch.name !== current.name) {
        if (listNameError(draft, patch.name, action.index)) return draft;
        renamedFrom = current.name;
        updated.name = patch.name;
      }
      if (patch.selectors !== undefined) updated.selectors = patch.selectors;
      if (patch.within === null) {
        const { within: _w, withinFingerprint: _wf, withinCount: _wc, ...rest } = updated;
        updated = rest;
      } else if (patch.within !== undefined) {
        updated.within = patch.within;
        if (patch.withinFingerprint) updated.withinFingerprint = patch.withinFingerprint;
      }
      if (patch.exclude !== undefined) updated.exclude = patch.exclude;
      if (patch.frame === null) {
        const { frame: _f, ...rest } = updated;
        updated = rest;
      } else if (patch.frame !== undefined) {
        updated.frame = patch.frame;
      }
      if (patch.fingerprint !== undefined) updated.fingerprint = patch.fingerprint;
      next = { ...draft, lists: lists.map((l, i) => (i === action.index ? updated : l)) };
      if (renamedFrom) {
        next = {
          ...next,
          steps: rewriteListRefsInSteps(next.steps ?? [], renamedFrom, updated.name),
          flows: next.flows.map((f) => ({ ...f, steps: rewriteListRefsInSteps(f.steps, renamedFrom!, updated.name) })),
          tables: next.tables.map((t) => (t.list === renamedFrom ? { ...t, list: updated.name } : t)),
        };
      }
      break;
    }
    case 'removeList': {
      const lists = draft.lists ?? [];
      const removed = lists[action.index];
      if (!removed) return draft;
      next = {
        ...draft,
        lists: lists.filter((_, i) => i !== action.index),
        steps: rewriteListRefsInSteps(draft.steps ?? [], removed.name, null),
        flows: draft.flows.map((f) => ({ ...f, steps: rewriteListRefsInSteps(f.steps, removed.name, null) })),
        tables: draft.tables.map((t) => {
          if (t.list !== removed.name) return t;
          const { list: _l, ...rest } = t;
          return rest;
        }),
      };
      break;
    }
    case 'promoteInlineList': {
      if (action.source.kind === 'each') {
        const sourceSteps = action.source.owner === 'main' ? (draft.stepsCustom ? (draft.steps ?? []) : defaultDraftSteps(draft)) : draft.flows[action.source.owner]?.steps;
        const step = sourceSteps ? stepAtPath(sourceSteps, action.source.path) : undefined;
        if (!step || step.kind !== 'each' || !step.item) return draft;
        const name = defaultListName(draft, action.name ?? (step.as ? `${step.as}s` : 'list'));
        const newList: DraftList = {
          name,
          selectors: step.item.selectors,
          ...(step.item.within ? { within: step.item.within, withinCount: step.item.withinCount ?? null } : {}),
          ...(step.item.withinFingerprint ? { withinFingerprint: step.item.withinFingerprint } : {}),
          exclude: step.item.exclude,
          ...(step.item.fingerprint ? { fingerprint: step.item.fingerprint } : {}),
          count: step.item.count,
          total: step.item.total,
        };
        const updatedSteps = updateStepAt(sourceSteps!, action.source.path, (s) => {
          const { item: _i, ...rest } = s;
          return { ...rest, list: name };
        });
        next =
          action.source.owner === 'main'
            ? { ...draft, lists: [...(draft.lists ?? []), newList], stepsCustom: true, steps: updatedSteps }
            : { ...withFlowSteps(draft, action.source.owner, updatedSteps), lists: [...(draft.lists ?? []), newList] };
      } else {
        const targetTable = draft.tables[action.source.table];
        if (!targetTable || !targetTable.item) return draft;
        const name = defaultListName(draft, action.name ?? `${targetTable.name}-items`);
        const newList: DraftList = {
          name,
          selectors: targetTable.item.selectors,
          ...(targetTable.item.within ? { within: targetTable.item.within, withinCount: targetTable.item.withinCount ?? null } : {}),
          ...(targetTable.item.withinFingerprint ? { withinFingerprint: targetTable.item.withinFingerprint } : {}),
          exclude: targetTable.item.exclude,
          ...(targetTable.frame ? { frame: targetTable.frame } : {}),
          ...(targetTable.item.fingerprint ? { fingerprint: targetTable.item.fingerprint } : {}),
          count: targetTable.item.count,
          total: targetTable.item.total,
        };
        next = {
          ...withTable(draft, action.source.table, { ...targetTable, item: null, list: name }),
          lists: [...(draft.lists ?? []), newList],
        };
      }
      break;
    }
    case 'setListCounts': {
      next = {
        ...draft,
        lists: (draft.lists ?? []).map((l, i) =>
          action.counts[i]
            ? {
                ...l,
                count: action.counts[i]!.count,
                total: action.counts[i]!.total,
                ...(action.counts[i]!.withinCount !== undefined && l.within ? { withinCount: action.counts[i]!.withinCount } : {}),
              }
            : l,
        ),
      };
      break;
    }
    case 'setTableRowSource': {
      const tIdx = action.table ?? at;
      const targetTable = draft.tables[tIdx];
      if (!targetTable) return draft;
      if (action.mode === 'per-extract') {
        const { list: _l, ...rest } = targetTable;
        next = withTable(draft, tIdx, {
          ...rest,
          item: null,
          fields: targetTable.fields.map((f) => (f.scope === 'item' ? { ...f, scope: 'page' } : f)),
        });
      } else if (action.mode === 'named-list') {
        const listName = action.list ?? draft.lists?.[0]?.name;
        if (!listName) return draft;
        next = withTable(draft, tIdx, { ...targetTable, item: null, list: listName });
      } else {
        const { list: _l, ...rest } = targetTable;
        const fromNamed = targetTable.list ? (draft.lists ?? []).find((l) => l.name === targetTable.list) : undefined;
        const item: DraftItem =
          targetTable.item ??
          (fromNamed
            ? {
                selectors: fromNamed.selectors,
                ...(fromNamed.within ? { within: fromNamed.within, withinCount: fromNamed.withinCount ?? null } : {}),
                exclude: fromNamed.exclude,
                count: fromNamed.count,
                total: fromNamed.total,
              }
            : { selectors: [{ strategy: 'css', value: '.item', stability: 'fragile' }], exclude: [], count: null, total: null });
        next = withTable(draft, tIdx, { ...rest, item });
      }
      break;
    }
    case 'selectRecordingTarget': {
      if (action.target === 'main') {
        next = { ...draft, recordingTarget: 'main' };
      } else if (draft.flows[action.target]) {
        next = { ...draft, recordingTarget: 'flow', activeFlow: action.target };
      }
      break;
    }
    case 'markSaved':
      next = { ...draft, dirty: false };
      break;
  }
  if (!CLEAN_ACTIONS.has(action.type)) next = { ...next, dirty: true };
  return validateDraft(syncVars(next));
}

/** Whether the draft can be saved: it validates with the recipe schema. Errors under a table name it, and the field when there is one. */
export function draftErrors(draft: Draft): { path: string; message: string; table?: number; index?: number }[] {
  const result = validateRecipe(draftToRecipe(draft));
  return result.errors.map((e) => {
    const target = errorTarget(e.path);
    return target ? { ...e, table: target.table, ...(target.index !== undefined ? { index: target.index } : {}) } : e;
  });
}

export interface PaginationTarget {
  tag: string;
  attrs: Record<string, string>;
  role?: string;
}

export type DetectedPagination = Pick<DraftPagination, 'kind' | 'param'>;

const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;

function numericParamChange(current: URL, target: URL): DraftPagination['param'] | null {
  const keys = new Set([...current.searchParams.keys(), ...target.searchParams.keys()]);
  let found: DraftPagination['param'] | null = null;
  for (const key of keys) {
    const a = current.searchParams.get(key);
    const b = target.searchParams.get(key);
    if (a === b) continue;
    if (found || b === null || !/^\d+$/.test(b) || (a !== null && !/^\d+$/.test(a)) || !IDENT.test(key)) return null;
    const start = a === null ? 1 : Number(a);
    const step = Number(b) - start;
    if (step === 0) return null;
    found = { name: key, start, step };
  }
  return found;
}

function numericSegmentChange(current: URL, target: URL): DraftPagination['param'] | null {
  const a = current.pathname.split('/');
  const b = target.pathname.split('/');
  if (current.search !== target.search) return null;
  let found: DraftPagination['param'] | null = null;
  if (a.length === b.length) {
    for (let i = 0; i < a.length; i++) {
      if (a[i] === b[i]) continue;
      if (found || !/^\d+$/.test(a[i]!) || !/^\d+$/.test(b[i]!)) return null;
      const previous = b[i - 1] ?? '';
      const start = Number(a[i]);
      found = { name: IDENT.test(previous) ? previous : 'page', start, step: Number(b[i]) - start };
    }
  }
  return found && found.step !== 0 ? found : null;
}

/**
 * Guess the pagination kind from the element marked as the target: `url` for
 * a link that differs from the current URL only by a numeric query parameter
 * or path segment, `next` for any other link, `more` for a button.
 */
export function detectPagination(target: PaginationTarget, currentUrl: string): DetectedPagination {
  const isButton =
    target.tag === 'button' ||
    target.role === 'button' ||
    (target.tag === 'input' && ['button', 'submit'].includes(target.attrs.type ?? ''));
  if (isButton) return { kind: 'more' };
  const href = target.attrs.href;
  if (target.tag === 'a' && href !== undefined) {
    try {
      const current = new URL(currentUrl);
      const next = new URL(href, currentUrl);
      if (current.origin === next.origin) {
        const param =
          current.pathname === next.pathname ? numericParamChange(current, next) : numericSegmentChange(current, next);
        if (param) return { kind: 'url', param };
      }
    } catch {
      // Not a URL we can compare; fall through to `next`.
    }
    return { kind: 'next' };
  }
  return { kind: 'more' };
}
