import { z } from 'zod';
import {
  AGENT_SCOPES,
  AGENT_SUBMIT,
  ATTR_CONDITION_OPS,
  CONDITION_KINDS,
  COUNT_CONDITION_OPS,
  DEFAULT_MAX_RETRIES,
  DEFAULT_MAX_SUB_RECIPE_DEPTH,
  DEFAULT_MAX_TURNS,
  DESCRIPTION_MAX,
  FIELD_SCOPES,
  FIELD_TYPES,
  GUARD_KINDS,
  PAGINATE_KINDS,
  PAGINATE_MODES,
  PAGINATION_KINDS,
  SCHEMA_VERSION,
  STABILITIES,
  STEP_KINDS,
  STEP_UNTILS,
  STEP_WINDOWS,
  STOP_RULES,
  STRATEGIES,
  STRING_CONDITION_OPS,
  TAG_PATTERN,
  isValidTag,
} from './constants';

export {
  AGENT_SCOPES,
  AGENT_SUBMIT,
  ATTR_CONDITION_OPS,
  CONDITION_KINDS,
  COUNT_CONDITION_OPS,
  DEFAULT_MAX_RETRIES,
  DEFAULT_MAX_SUB_RECIPE_DEPTH,
  DEFAULT_MAX_TURNS,
  DESCRIPTION_MAX,
  FIELD_SCOPES,
  FIELD_TYPES,
  GUARD_KINDS,
  PAGINATE_KINDS,
  PAGINATE_MODES,
  PAGINATION_KINDS,
  SCHEMA_VERSION,
  STABILITIES,
  STEP_KINDS,
  STEP_UNTILS,
  STEP_WINDOWS,
  STOP_RULES,
  STRATEGIES,
  STRING_CONDITION_OPS,
  TAG_PATTERN,
  isValidTag,
};

const KEBAB = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;
const LOOP_VAR_REF = /^\$[A-Za-z_][A-Za-z0-9_]*$/;
const STEP_ID = /^[A-Za-z0-9_-]+$/;
const ACTION_STEP_KINDS = ['click', 'fill', 'press', 'wait', 'await-user', 'download', 'agent'] as const;

function oneOf<T extends readonly [string, ...string[]]>(what: string, values: T) {
  return z.enum(values, {
    error: (issue) => `unknown ${what} ${JSON.stringify(issue.input)}, expected one of ${values.join(', ')}`,
  });
}

export const SelectorCandidateSchema = z.object({
  strategy: oneOf('strategy', STRATEGIES),
  value: z.string().min(1),
  stability: oneOf('stability', STABILITIES),
});

export const FingerprintSchema = z.object({
  tag: z.string().min(1),
  role: z.string().optional(),
  name: z.string().optional(),
  textSample: z.string().max(80),
  attrs: z.record(z.string(), z.string()),
  ancestors: z.array(z.string()).max(6),
  bbox: z.object({
    x: z.number(),
    y: z.number(),
    w: z.number(),
    h: z.number(),
  }),
});

/** Plain text for people and AI models; never changes how a recipe runs. */
export const DescriptionSchema = z.string().min(1, 'a description cannot be empty').max(DESCRIPTION_MAX, `a description is at most ${DESCRIPTION_MAX} characters`);

/** One kebab-case recipe tag (lowercase letters, digits, and single hyphen separators). */
export const TagSchema = z.string().regex(TAG_PATTERN, 'tags must be lowercase kebab-case (letters, digits, and hyphens)');

export const VarSchema = z.object({
  name: z.string().regex(IDENTIFIER, 'variable names must be identifiers'),
  /** `path`: one or more file paths separated by `:`. */
  type: z.enum(['string', 'path']),
  /** Never saved with a default, printed, logged, or passed to hooks. */
  secret: z.boolean().optional(),
  /** Substituted into the URL unchanged, with no encoding. */
  raw: z.boolean().optional(),
  default: z.string().optional(),
  description: DescriptionSchema.refine((value) => !/[\r\n]/.test(value), 'a variable description is one line').optional(),
}).superRefine((v, ctx) => {
  if (v.raw && v.secret) ctx.addIssue({ code: 'custom', path: ['raw'], message: `variable "${v.name}" cannot be both raw and secret` });
  if (v.raw && v.type === 'path') ctx.addIssue({ code: 'custom', path: ['raw'], message: `variable "${v.name}" cannot be both raw and a path` });
});

/** An `<iframe>` in the top document whose document holds the elements to resolve. One level only. */
export const FrameSchema = z.object({
  selectors: z.array(SelectorCandidateSchema).min(1),
  fingerprint: FingerprintSchema.optional(),
});

export const ItemSchema = z.object({
  selectors: z.array(SelectorCandidateSchema).min(1),
  /** The list parent: containers are resolved inside the first element its first resolving candidate matches. */
  within: z.array(SelectorCandidateSchema).min(1).optional(),
  withinFingerprint: FingerprintSchema.optional(),
  exclude: z.array(SelectorCandidateSchema).optional(),
  fingerprint: FingerprintSchema.optional(),
});

/** A reusable structural list definition declared at top level under `lists`. */
export const ListSchema = z.object({
  name: z.string().regex(KEBAB, 'list names must be kebab-case'),
  selectors: z.array(SelectorCandidateSchema).min(1),
  /** Optional static list parent: containers are resolved inside the first matching element. */
  within: z.array(SelectorCandidateSchema).min(1).optional(),
  withinFingerprint: FingerprintSchema.optional(),
  exclude: z.array(SelectorCandidateSchema).optional(),
  frame: FrameSchema.optional(),
  fingerprint: FingerprintSchema.optional(),
});

export const LoopVarRefSchema = z.string().regex(LOOP_VAR_REF, 'loop variable reference must start with "$" followed by an identifier (e.g. "$opt")');

/** A selector-based target: ranked selectors plus optional fingerprint, frame, and dynamic loop-var scoping. */
export const TargetSchema = z.object({
  selectors: z.array(SelectorCandidateSchema).min(1),
  fingerprint: FingerprintSchema.optional(),
  frame: FrameSchema.optional(),
  within: LoopVarRefSchema.optional(),
});

/** A direct reference to an enclosing `each` loop element (`{ ref: "$opt" }`). */
export const RefTargetSchema = z.object({
  ref: LoopVarRefSchema,
}).strict();

/** A step target: either a selector target or a direct `$var` loop-element reference. */
export const StepTargetSchema = z.union([TargetSchema, RefTargetSchema]);

export const OverrideUrlSchema = z.union([
  z.literal('element'),
  z.object({ field: z.string().regex(IDENTIFIER, 'field names must be identifiers') }).strict(),
]);

export const SubRecipeVarBindingSchema = z.union([
  z.string(),
  z.object({ field: z.string().regex(IDENTIFIER, 'field names must be identifiers') }).strict(),
  z.object({ var: z.string().regex(IDENTIFIER, 'variable names must be identifiers') }).strict(),
]);

export const FieldSchema = z.object({
  name: z.string().regex(IDENTIFIER, 'field names must be identifiers'),
  type: oneOf('field type', FIELD_TYPES),
  /** `"item"`, `"page"`, or an enclosing loop variable name (defaults from the table: `item` when list-backed, else `page`). */
  scope: z.string().regex(IDENTIFIER, 'field scope must be "item", "page", or a loop variable name').optional(),
  selectors: z.array(SelectorCandidateSchema).min(1).optional(),
  /** When true, read directly from the bound loop variable element (valid only when `scope` is a loop variable). */
  self: z.boolean().optional(),
  /** Template string referencing declared `vars` or enclosing loop `index` variables (e.g. `"{ci}"`). */
  value: z.string().optional(),
  attr: z.string().min(1).optional(),
  optional: z.boolean().default(false),
  /** Walk the settled candidates per row instead of using only the settled primary; omitted on save when false. */
  fallback: z.boolean().default(false),
  /** Move the real mouse over the element before reading it; omitted on save when false. */
  hover: z.boolean().default(false),
  key: z.boolean().optional(),
  fingerprint: FingerprintSchema.optional(),
  /** For `type: "recipe"`: target standalone recipe name (kebab-case). */
  recipe: z.string().regex(KEBAB, 'recipe names must be kebab-case').optional(),
  /** For `type: "recipe"`: override the child recipe's starting URL from picked element `href` or a sibling field. */
  overrideUrl: OverrideUrlSchema.optional(),
  /** For `type: "recipe"`: bindings into the child recipe's declared `vars`. */
  vars: z.record(z.string().regex(IDENTIFIER, 'variable names must be identifiers'), SubRecipeVarBindingSchema).optional(),
  /** For `type: "recipe"`: delay in ms between consecutive sub-recipe invocations. */
  delayMs: z.number().int().nonnegative().optional(),
  /** For `type: "recipe"`: per-invocation timeout in ms. */
  timeoutMs: z.number().int().positive().optional(),
}).superRefine((f, ctx) => {
  const isLoopScope = f.scope !== undefined && f.scope !== 'item' && f.scope !== 'page';
  if (f.self === true && !isLoopScope) {
    ctx.addIssue({ code: 'custom', path: ['self'], message: `field "${f.name}" sets self: true, which requires scope to be a loop variable name` });
  }
  if (f.self === true && f.selectors && f.selectors.length > 0) {
    ctx.addIssue({ code: 'custom', path: ['selectors'], message: `field "${f.name}" cannot set both self: true and selectors` });
  }
  if (f.value !== undefined) {
    if (f.type === 'recipe') {
      ctx.addIssue({ code: 'custom', path: ['value'], message: `recipe field "${f.name}" cannot set value` });
    }
    if (f.selectors && f.selectors.length > 0) {
      ctx.addIssue({ code: 'custom', path: ['selectors'], message: `field "${f.name}" cannot set both value and selectors` });
    }
    if (f.self === true) {
      ctx.addIssue({ code: 'custom', path: ['self'], message: `field "${f.name}" cannot set both value and self` });
    }
    if (f.attr !== undefined) {
      ctx.addIssue({ code: 'custom', path: ['attr'], message: `field "${f.name}" cannot set both value and attr` });
    }
  }
  if (f.type === 'recipe') {
    if (!f.recipe) {
      ctx.addIssue({ code: 'custom', path: ['recipe'], message: `recipe field "${f.name}" requires a target recipe name` });
    }
    if (f.key === true) {
      ctx.addIssue({ code: 'custom', path: ['key'], message: `recipe field "${f.name}" cannot set key: true` });
    }
    if (f.overrideUrl === 'element' && (!f.selectors || f.selectors.length === 0)) {
      ctx.addIssue({ code: 'custom', path: ['selectors'], message: `recipe field "${f.name}" with overrideUrl "element" requires selectors` });
    }
  } else {
    const needsSelectors = f.self !== true && f.value === undefined;
    if (needsSelectors && (!f.selectors || f.selectors.length === 0)) {
      ctx.addIssue({ code: 'custom', path: ['selectors'], message: `field "${f.name}" requires at least one selector candidate` });
    }
    for (const key of ['recipe', 'overrideUrl', 'vars', 'delayMs', 'timeoutMs'] as const) {
      if (f[key] !== undefined) {
        ctx.addIssue({ code: 'custom', path: [key], message: `field "${f.name}" sets ${key}, which only recipe fields take` });
      }
    }
  }
});

/** Page variable of `url` pagination. */
export const PageParamSchema = z.object({
  name: z.string().regex(IDENTIFIER),
  start: z.number().int(),
  step: z.number().int(),
});

/** Pagination settings, as the runner and the strategies see them; `none` stands for a recipe without a paginate step. */
export const PaginationSchema = z.object({
  kind: oneOf('pagination kind', PAGINATION_KINDS).default('none'),
  target: TargetSchema.optional(),
  param: PageParamSchema.optional(),
  limit: z.union([z.number().int().positive(), z.literal('all')]).default(1),
  stopRules: z.array(oneOf('stop rule', STOP_RULES)).default([]),
  delayMs: z.number().int().nonnegative().default(0),
  /** Per-page advancement timeout in ms; inherits the run's navigation timeout when absent. */
  timeoutMs: z.number().int().positive().optional(),
});

export const GuardSchema = z.object({
  kind: oneOf('guard kind', GUARD_KINDS),
  enabled: z.boolean(),
});

export const HealingSchema = z.object({
  fuzzyThreshold: z.number().min(0).max(1).default(0.7),
  llm: z.boolean().default(true),
});

export type StringConditionOp = (typeof STRING_CONDITION_OPS)[number];
export type AttrConditionOp = (typeof ATTR_CONDITION_OPS)[number];
export type CountConditionOp = (typeof COUNT_CONDITION_OPS)[number];
export type ConditionKind = (typeof CONDITION_KINDS)[number];
export type Target = z.infer<typeof TargetSchema>;
export type RefTarget = z.infer<typeof RefTargetSchema>;
export type StepTarget = z.infer<typeof StepTargetSchema>;

export function isRefTarget(target: StepTarget): target is RefTarget {
  return 'ref' in target;
}

export function isSelectorTarget(target: StepTarget): target is Target {
  return 'selectors' in target;
}

export type Condition =
  | { kind: 'exists'; target?: Target; list?: string; ref?: string; within?: string }
  | { kind: 'visible'; target?: Target; ref?: string; within?: string }
  | { kind: 'enabled'; target?: Target; ref?: string; within?: string }
  | { kind: 'disabled'; target?: Target; ref?: string; within?: string }
  | { kind: 'matches'; target?: Target; ref?: string; within?: string; selector: string }
  | { kind: 'text'; target?: Target; ref?: string; within?: string; op: StringConditionOp; value: string }
  | { kind: 'attr'; target?: Target; ref?: string; within?: string; name: string; op: AttrConditionOp; value?: string }
  | { kind: 'count'; list?: string; target?: Target; within?: string; op: CountConditionOp; value: number }
  | { kind: 'and'; conditions: Condition[] }
  | { kind: 'or'; conditions: Condition[] }
  | { kind: 'not'; condition: Condition };

const ExistsConditionSchema = z.object({
  kind: z.literal('exists'),
  target: TargetSchema.optional(),
  list: z.string().regex(KEBAB, 'list names must be kebab-case').optional(),
  ref: LoopVarRefSchema.optional(),
  within: LoopVarRefSchema.optional(),
}).superRefine((c, ctx) => {
  const subjects = [c.target !== undefined, c.list !== undefined, c.ref !== undefined].filter(Boolean).length;
  if (subjects !== 1) {
    ctx.addIssue({ code: 'custom', message: 'exists condition requires exactly one of target, list, or ref' });
  }
  if (c.ref !== undefined && c.within !== undefined) {
    ctx.addIssue({ code: 'custom', path: ['within'], message: 'exists condition cannot set both ref and within' });
  }
});

function elementSubjectRefine(c: { target?: unknown; ref?: unknown; within?: unknown }, kind: string, ctx: z.RefinementCtx) {
  const subjects = [c.target !== undefined, c.ref !== undefined].filter(Boolean).length;
  if (subjects !== 1) {
    ctx.addIssue({ code: 'custom', message: `${kind} condition requires exactly one of target or ref` });
  }
  if (c.ref !== undefined && c.within !== undefined) {
    ctx.addIssue({ code: 'custom', path: ['within'], message: `${kind} condition cannot set both ref and within` });
  }
}

const VisibleConditionSchema = z.object({
  kind: z.literal('visible'),
  target: TargetSchema.optional(),
  ref: LoopVarRefSchema.optional(),
  within: LoopVarRefSchema.optional(),
}).superRefine((c, ctx) => elementSubjectRefine(c, 'visible', ctx));

const EnabledConditionSchema = z.object({
  kind: z.literal('enabled'),
  target: TargetSchema.optional(),
  ref: LoopVarRefSchema.optional(),
  within: LoopVarRefSchema.optional(),
}).superRefine((c, ctx) => elementSubjectRefine(c, 'enabled', ctx));

const DisabledConditionSchema = z.object({
  kind: z.literal('disabled'),
  target: TargetSchema.optional(),
  ref: LoopVarRefSchema.optional(),
  within: LoopVarRefSchema.optional(),
}).superRefine((c, ctx) => elementSubjectRefine(c, 'disabled', ctx));

const MatchesConditionSchema = z.object({
  kind: z.literal('matches'),
  target: TargetSchema.optional(),
  ref: LoopVarRefSchema.optional(),
  within: LoopVarRefSchema.optional(),
  selector: z.string().min(1),
}).superRefine((c, ctx) => elementSubjectRefine(c, 'matches', ctx));

const TextConditionSchema = z.object({
  kind: z.literal('text'),
  target: TargetSchema.optional(),
  ref: LoopVarRefSchema.optional(),
  within: LoopVarRefSchema.optional(),
  op: oneOf('text condition op', STRING_CONDITION_OPS),
  value: z.string(),
}).superRefine((c, ctx) => elementSubjectRefine(c, 'text', ctx));

const AttrConditionSchema = z.object({
  kind: z.literal('attr'),
  target: TargetSchema.optional(),
  ref: LoopVarRefSchema.optional(),
  within: LoopVarRefSchema.optional(),
  name: z.string().min(1),
  op: oneOf('attr condition op', ATTR_CONDITION_OPS),
  value: z.string().optional(),
}).superRefine((c, ctx) => {
  elementSubjectRefine(c, 'attr', ctx);
  if (c.op !== 'exists' && c.value === undefined) {
    ctx.addIssue({ code: 'custom', path: ['value'], message: `attr condition with op "${c.op}" requires a value` });
  }
});

const CountConditionSchema = z.object({
  kind: z.literal('count'),
  list: z.string().regex(KEBAB, 'list names must be kebab-case').optional(),
  target: TargetSchema.optional(),
  within: LoopVarRefSchema.optional(),
  op: oneOf('count condition op', COUNT_CONDITION_OPS),
  value: z.number().int().nonnegative(),
}).superRefine((c, ctx) => {
  const subjects = [c.list !== undefined, c.target !== undefined].filter(Boolean).length;
  if (subjects !== 1) {
    ctx.addIssue({ code: 'custom', message: 'count condition requires exactly one of list or target' });
  }
});

export const ConditionSchema: z.ZodType<Condition> = z.lazy(() =>
  z.discriminatedUnion('kind', [
    ExistsConditionSchema,
    VisibleConditionSchema,
    EnabledConditionSchema,
    DisabledConditionSchema,
    MatchesConditionSchema,
    TextConditionSchema,
    AttrConditionSchema,
    CountConditionSchema,
    z.object({
      kind: z.literal('and'),
      conditions: z.array(ConditionSchema).min(1, 'and condition needs at least one sub-condition'),
    }),
    z.object({
      kind: z.literal('or'),
      conditions: z.array(ConditionSchema).min(1, 'or condition needs at least one sub-condition'),
    }),
    z.object({
      kind: z.literal('not'),
      condition: ConditionSchema,
    }),
  ]),
);

const StepMetaFields = {
  id: z.string().regex(STEP_ID, 'step ids may contain letters, digits, hyphens, and underscores').optional(),
  disabled: z.boolean().optional(),
  generatedBy: z.string().regex(STEP_ID, 'generatedBy must be a valid step id').optional(),
  label: z.string().min(1).optional(),
};

/** A recorded browser action step. */
export const ActionStepSchema = z.object({
  kind: oneOf('step kind', ACTION_STEP_KINDS),
  target: StepTargetSchema.optional(),
  value: z.string().optional(),
  /** For `await-user`: whether the step waits for its target to appear or to disappear; for `agent`: also `download`. */
  until: oneOf('step until', STEP_UNTILS).optional(),
  /** For `await-user`: a private wait budget instead of the run's guard timeout. */
  timeoutMs: z.number().int().positive().optional(),
  /** For `agent`: what the language model is to achieve; may use `{var}`. */
  goal: z.string().optional(),
  /** For `agent`: name of the LLM entry; the run's entry when absent. */
  llm: z.string().min(1).optional(),
  /** For `agent`: most turns the loop takes. Default `DEFAULT_MAX_TURNS`. */
  maxTurns: z.number().int().positive().optional(),
  /** For `agent`: how far the model may navigate: `page` (default) or `site`, the start URL's origin. */
  scope: oneOf('agent scope', AGENT_SCOPES).optional(),
  /** For `agent`: what happens before an action that would submit: `ask` (default), `allow`, or `stop`. */
  submit: oneOf('agent submit', AGENT_SUBMIT).optional(),
  window: oneOf('step window', STEP_WINDOWS).default('same'),
  optional: z.boolean().default(false),
  /** For `fill`: click the matching visible `role="option"` after typing into an editable combobox; omitted on save when false. */
  pickOption: z.boolean().optional(),
  ...StepMetaFields,
});

export type ActionStep = z.output<typeof ActionStepSchema>;

export interface ExtractStep {
  kind: 'extract';
  table: string;
  id?: string;
  disabled?: boolean;
  generatedBy?: string;
  label?: string;
}

export interface EachStep {
  kind: 'each';
  list?: string;
  item?: z.output<typeof ItemSchema>;
  within?: string;
  as: string;
  index?: string;
  optional: boolean;
  do: Step[];
  id?: string;
  disabled?: boolean;
  generatedBy?: string;
  label?: string;
}

export interface IfStep {
  kind: 'if';
  condition: Condition;
  then: Step[];
  else?: Step[];
  id?: string;
  disabled?: boolean;
  generatedBy?: string;
  label?: string;
}

export interface PaginateStep {
  kind: 'paginate';
  mode: (typeof PAGINATE_MODES)[number];
  target?: Target;
  param?: z.output<typeof PageParamSchema>;
  limit: number | 'all';
  stopRules: (typeof STOP_RULES)[number][];
  delayMs: number;
  timeoutMs?: number;
  driving?: string;
  do: Step[];
  id?: string;
  disabled?: boolean;
  generatedBy?: string;
  label?: string;
}

export interface CallStep {
  kind: 'call';
  flow: string;
  id?: string;
  disabled?: boolean;
  generatedBy?: string;
  label?: string;
}

export type Step = ActionStep | ExtractStep | EachStep | IfStep | PaginateStep | CallStep;

export const ExtractStepSchema = z.object({
  kind: z.literal('extract'),
  table: z.string().min(1),
  ...StepMetaFields,
});

export const CallStepSchema = z.object({
  kind: z.literal('call'),
  flow: z.string().min(1),
  ...StepMetaFields,
});

export const StepSchema: z.ZodType<Step> = z.lazy(() =>
  z.discriminatedUnion('kind', [
    ActionStepSchema,
    ExtractStepSchema,
    CallStepSchema,
    z.object({
      kind: z.literal('each'),
      list: z.string().regex(KEBAB, 'list names must be kebab-case').optional(),
      item: ItemSchema.optional(),
      within: LoopVarRefSchema.optional(),
      as: z.string().regex(IDENTIFIER, 'loop variable name must be an identifier'),
      index: z.string().regex(IDENTIFIER, 'loop index variable name must be an identifier').optional(),
      optional: z.boolean().default(false),
      do: z.array(StepSchema).min(1, 'an each step needs at least one step in do'),
      ...StepMetaFields,
    }).superRefine((s, ctx) => {
      const hasList = s.list !== undefined;
      const hasItem = s.item !== undefined;
      if (hasList === hasItem) {
        ctx.addIssue({ code: 'custom', message: 'each step requires exactly one of list or item' });
      }
      if (s.as === 'item' || s.as === 'page') {
        ctx.addIssue({ code: 'custom', path: ['as'], message: `loop variable name "${s.as}" is reserved` });
      }
      if (s.index !== undefined && (s.index === 'item' || s.index === 'page')) {
        ctx.addIssue({ code: 'custom', path: ['index'], message: `loop index name "${s.index}" is reserved` });
      }
      if (s.index !== undefined && s.index === s.as) {
        ctx.addIssue({ code: 'custom', path: ['index'], message: `loop index "${s.index}" cannot match loop variable "${s.as}"` });
      }
    }),
    z.object({
      kind: z.literal('if'),
      condition: ConditionSchema,
      then: z.array(StepSchema).min(1, 'an if step needs at least one step in then'),
      else: z.array(StepSchema).min(1, 'an if else branch needs at least one step').optional(),
      ...StepMetaFields,
    }),
    z.object({
      kind: z.literal('paginate'),
      mode: oneOf('paginate mode', PAGINATE_MODES),
      target: TargetSchema.optional(),
      param: PageParamSchema.optional(),
      limit: z.union([z.number().int().positive(), z.literal('all')]).default(1),
      stopRules: z.array(oneOf('stop rule', STOP_RULES)).default([]),
      delayMs: z.number().int().nonnegative().default(0),
      timeoutMs: z.number().int().positive().optional(),
      driving: z.string().min(1).optional(),
      do: z.array(StepSchema).min(1, 'a paginate step needs at least one step in do'),
      ...StepMetaFields,
    }),
  ]),
) as unknown as z.ZodType<Step>;

/** A named, ordered step tree; with a trigger it is reactive and fires whenever its target appears. */
export const FlowSchema = z.object({
  name: z.string().regex(KEBAB, 'flow names must be kebab-case'),
  description: DescriptionSchema.optional(),
  trigger: z.object({ appears: TargetSchema }).optional(),
  maxRetries: z.number().int().positive().optional(),
  recover: z.boolean().optional(),
  steps: z.array(StepSchema).min(1, 'a flow needs at least one step'),
});

/** One flat output: one row per item container (via `list` or `item`), or one row per `extract` call (`Per extract`). */
export const TableSchema = z.object({
  name: z.string().regex(KEBAB, 'table names must be kebab-case'),
  description: DescriptionSchema.optional(),
  /** When true, missing list parent / item container / iframe or 0 rows yields an empty table with a warning instead of failing. */
  optional: z.boolean().optional(),
  /** The table's item block and fields resolve inside this iframe's document. */
  frame: FrameSchema.optional(),
  /** Reference to a top-level named list in `lists`. Mutually exclusive with `item`. */
  list: z.string().regex(KEBAB, 'list names must be kebab-case').optional(),
  item: ItemSchema.optional(),
  fields: z.array(FieldSchema).min(1, 'a table needs at least one field'),
}).superRefine((t, ctx) => {
  if (t.list !== undefined && t.item !== undefined) {
    ctx.addIssue({ code: 'custom', path: ['item'], message: `table "${t.name}" cannot declare both list and item` });
  }
});

/** Proxy URL schemes a browser accepts. */
export const PROXY_SCHEMES = ['http', 'https', 'socks5'] as const;

/** Parse a proxy URL; null when it is not one of the accepted schemes with a host. */
export function parseProxyUrl(value: string): URL | null {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  const scheme = url.protocol.replace(/:$/, '');
  if (!(PROXY_SCHEMES as readonly string[]).includes(scheme) || !url.hostname) return null;
  return url;
}

/** Whether a value is an IANA timezone the runtime knows, canonical or alias. */
export function isTimezone(value: string): boolean {
  if (!value.includes('/') && value !== 'UTC') return false;
  try {
    new Intl.DateTimeFormat('en', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

/** Whether a value is a well-formed BCP 47 language tag. */
export function isLocale(value: string): boolean {
  try {
    return Intl.getCanonicalLocales(value).length === 1;
  } catch {
    return false;
  }
}

export const TimezoneSchema = z.string().refine(isTimezone, { error: (issue) => `unknown timezone ${JSON.stringify(issue.input)}, expected an IANA identifier such as Europe/Madrid` });
export const LocaleSchema = z.string().refine(isLocale, { error: (issue) => `invalid locale ${JSON.stringify(issue.input)}, expected a BCP 47 tag such as es-ES` });

/** A profile name: a directory name under the profiles directory, never a path. */
export const PROFILE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

export const RecipeBrowserSchema = z.object({
  proxy: z
    .object({
      server: z.string().superRefine((value, ctx) => {
        const url = parseProxyUrl(value);
        if (!url) ctx.addIssue({ code: 'custom', message: `invalid proxy URL ${JSON.stringify(value)}, expected ${PROXY_SCHEMES.join(', ')}://host:port` });
        else if (url.username || url.password) ctx.addIssue({ code: 'custom', message: 'credentials are not allowed in recipes; put them in the config or WEBSCOOP_PROXY_USERNAME and WEBSCOOP_PROXY_PASSWORD' });
      }),
      bypass: z.array(z.string().min(1)).optional(),
    })
    .optional(),
  timezone: TimezoneSchema.optional(),
  locale: LocaleSchema.optional(),
  /** Humanized input for runs of this recipe. */
  humanize: z.boolean().optional(),
  /** PDF mode for runs of this recipe. */
  pdf: z.enum(['download', 'view'], { error: 'expected "download" or "view"' }).optional(),
  /** Profile name the recipe's browser commands use unless `--profile` is given. */
  profile: z.string().regex(PROFILE_NAME, 'invalid profile name: start with a letter or digit, then letters, digits, ., _, or -').optional(),
});

/** A rule that turns request URLs seen during a run into rows of a table named after it. */
export const CaptureSchema = z.object({
  name: z.string().regex(KEBAB, 'capture names must be kebab-case'),
  /** Regex source, compiled without flags, tested against the full request URL. */
  match: z.string().min(1),
  count: z.number().int().min(1).default(1),
  optional: z.boolean().default(false),
  description: DescriptionSchema.optional(),
});

const defaultGuards = () => GUARD_KINDS.map((kind) => ({ kind, enabled: true }));

const RecipeObjectSchema = z.object({
  schemaVersion: z.literal(SCHEMA_VERSION),
  name: z.string().regex(KEBAB, 'recipe names must be kebab-case'),
  description: DescriptionSchema.optional(),
  tags: z.array(TagSchema).optional(),
  url: z.string().min(1),
  vars: z.array(VarSchema).default([]),
  /** Reusable structural list definitions referenced by `each`, `if`, `paginate`, and `tables`. */
  lists: z.array(ListSchema).default([]),
  /** Shorthand for a single table named `items`; a recipe declares either this or `tables`. */
  list: z.string().regex(KEBAB, 'list names must be kebab-case').optional(),
  item: ItemSchema.optional(),
  frame: FrameSchema.optional(),
  fields: z.array(FieldSchema).min(1, 'a recipe needs at least one field').optional(),
  tables: z.array(TableSchema).optional(),
  flows: z.array(FlowSchema).default([]),
  /** Unified top-level step tree; empty only in a recipe with captures. */
  steps: z.array(StepSchema).default([]),
  captures: z.array(CaptureSchema).min(1, 'captures needs at least one capture').optional(),
  guards: z.array(GuardSchema).default(defaultGuards),
  healing: HealingSchema.default(() => HealingSchema.parse({})),
  browser: RecipeBrowserSchema.optional(),
});

type ParsedField = z.output<typeof FieldSchema>;
type ParsedRecipe = z.output<typeof RecipeObjectSchema>;

/** Fill each field's scope from its table: `item` when the table is list-backed, else `page`, and default `selectors` to `[]`. */
function withScopes(fields: readonly ParsedField[], listBacked: boolean): RecipeField[] {
  return fields.map((f) => ({
    ...f,
    selectors: f.selectors ?? [],
    scope: f.scope ?? (f.value !== undefined ? 'page' : listBacked ? 'item' : 'page'),
  }));
}

/** The recipe schema; parsing fills every field's `scope` from its table. */
export const RecipeSchema = RecipeObjectSchema.transform((recipe: ParsedRecipe): Recipe => {
  const { fields, tables, ...rest } = recipe;
  return {
    ...rest,
    ...(fields ? { fields: withScopes(fields, recipe.item !== undefined || recipe.list !== undefined) } : {}),
    ...(tables ? { tables: tables.map((t) => ({ ...t, fields: withScopes(t.fields, t.item !== undefined || t.list !== undefined) })) } : {}),
  } as Recipe;
});

/** Generate a JSON Schema object directly from `RecipeObjectSchema`. */
export function recipeJsonSchema(): Record<string, unknown> {
  return z.toJSONSchema(RecipeObjectSchema, { unrepresentable: 'any' }) as Record<string, unknown>;
}

export type SelectorCandidate = z.infer<typeof SelectorCandidateSchema>;
export type Strategy = SelectorCandidate['strategy'];
export type Stability = SelectorCandidate['stability'];
export type Fingerprint = z.infer<typeof FingerprintSchema>;
export type RecipeVar = z.infer<typeof VarSchema>;
export type RecipeItem = z.infer<typeof ItemSchema>;
export type ListDef = z.infer<typeof ListSchema>;
export type FieldScope = (typeof FIELD_SCOPES)[number] | (string & {});
export type OverrideUrl = z.infer<typeof OverrideUrlSchema>;
export type SubRecipeVarBinding = z.infer<typeof SubRecipeVarBindingSchema>;
export type AgentScope = (typeof AGENT_SCOPES)[number];
export type AgentSubmit = (typeof AGENT_SUBMIT)[number];
/** A field after parsing: `scope` and `selectors` are always set (`selectors` is empty for `self`, `value`, or non-element `recipe` fields). */
export type RecipeField = Omit<ParsedField, 'scope' | 'selectors'> & { scope: FieldScope; selectors: SelectorCandidate[] };
export type FieldType = RecipeField['type'];
export type RecipeTable = Omit<z.output<typeof TableSchema>, 'fields'> & { fields: RecipeField[] };
export type Frame = z.infer<typeof FrameSchema>;
export type StepKind = Step['kind'];
export type StepWindow = ActionStep['window'];
export type Flow = z.output<typeof FlowSchema>;
export type PaginateMode = (typeof PAGINATE_MODES)[number];
export type Pagination = z.infer<typeof PaginationSchema>;
export type PaginationKind = Pagination['kind'];
export type Guard = z.infer<typeof GuardSchema>;
export type GuardKind = Guard['kind'];
export type Healing = z.infer<typeof HealingSchema>;
export type Capture = z.output<typeof CaptureSchema>;
export type RecipeBrowser = z.infer<typeof RecipeBrowserSchema>;
export type Recipe = Omit<ParsedRecipe, 'fields' | 'tables'> & { fields?: RecipeField[]; tables?: RecipeTable[] };
/** Recipe as written on disk, before defaults are filled in. */
export type RecipeInput = z.input<typeof RecipeSchema>;
