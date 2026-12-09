/** Recipe enumerations, kept free of zod so the injected page can import them cheaply. */
export const SCHEMA_VERSION = 3 as const;
/** Longest recipe, table, or variable description. */
export const DESCRIPTION_MAX = 2000;
/** Valid recipe tag: lowercase kebab-case (alphanumeric segments separated by single hyphens). */
export const TAG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
/** Whether a string is a valid recipe tag. */
export function isValidTag(value: string): boolean {
  return TAG_PATTERN.test(value);
}

export const STRATEGIES = ['role', 'testid', 'id', 'text', 'css', 'class', 'xpath'] as const;
export const STABILITIES = ['stable', 'medium', 'fragile'] as const;
export const FIELD_TYPES = ['text', 'number', 'url', 'image', 'date', 'html', 'markdown', 'recipe'] as const;
export const FIELD_SCOPES = ['item', 'page'] as const;
/** Maximum nested sub-recipe call depth unless overridden. */
export const DEFAULT_MAX_SUB_RECIPE_DEPTH = 5;
/** `none` stands for a recipe without a paginate block. */
export const PAGINATION_KINDS = ['none', 'url', 'next', 'more', 'scroll'] as const;
export const PAGINATE_MODES = ['url', 'next', 'more', 'scroll'] as const;
export const PAGINATE_KINDS = PAGINATE_MODES;
export const STOP_RULES = ['no-new-items', 'first-item-repeats', 'target-missing'] as const;
export const GUARD_KINDS = ['login', 'captcha', 'zero-fields'] as const;
export const STEP_KINDS = [
  'click',
  'fill',
  'press',
  'wait',
  'await-user',
  'download',
  'agent',
  'extract',
  'each',
  'if',
  'paginate',
  'call',
] as const;
export const CONDITION_KINDS = [
  'exists',
  'visible',
  'enabled',
  'disabled',
  'matches',
  'text',
  'attr',
  'count',
  'and',
  'or',
  'not',
] as const;
export const STRING_CONDITION_OPS = ['equals', 'not-equals', 'contains', 'not-contains', 'matches'] as const;
export const ATTR_CONDITION_OPS = ['exists', 'equals', 'not-equals', 'contains', 'not-contains', 'matches'] as const;
export const COUNT_CONDITION_OPS = ['eq', 'ne', 'gt', 'gte', 'lt', 'lte'] as const;
export const STEP_WINDOWS = ['same', 'popup'] as const;
export const STEP_UNTILS = ['appears', 'disappears', 'download', 'networkidle', 'response'] as const;
/** Reach of an `agent` step: the page it starts on, or any page of that page's origin. */
export const AGENT_SCOPES = ['page', 'site'] as const;
/** What an `agent` step does before an action that would submit: pause for the user, go ahead, or end the step there. */
export const AGENT_SUBMIT = ['ask', 'allow', 'stop'] as const;
/** Turns an `agent` step may take unless it says otherwise. */
export const DEFAULT_MAX_TURNS = 20;
/** Times a reactive flow may fire between two successful extractions, unless it says otherwise. */
export const DEFAULT_MAX_RETRIES = 2;
