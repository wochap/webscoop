import type { RecipeVar, SelectorCandidate, Strategy } from './recipe/schema';

/** A `{name}` variable: group 1 is the name. */
export const VARIABLE = /\{([A-Za-z_][A-Za-z0-9_]*)\}/g;

/** A value as it enters a URL: unchanged for a raw variable, URL-encoded otherwise. */
export function encodeValue(raw: boolean, value: string): string {
  return raw ? value : encodeURIComponent(value);
}

/** The declaration fields `fillTemplate` reads. */
export interface TemplateVar {
  name: string;
  default?: string;
  raw?: boolean;
}

/** Names of the `{name}` variables used in a URL template, in order of first use. */
export function templateVariables(template: string): string[] {
  const names: string[] = [];
  for (const match of template.matchAll(VARIABLE)) {
    const name = match[1]!;
    if (!names.includes(name)) names.push(name);
  }
  return names;
}

export class MissingVariableError extends Error {
  constructor(readonly names: string[]) {
    super(`missing value for variable${names.length > 1 ? 's' : ''} ${names.join(', ')}`);
    this.name = 'MissingVariableError';
  }
}

/**
 * Replace every `{name}` in the template with the value, URL-encoded unless
 * the variable is declared raw, taken from
 * `values` first and the declared default second.
 */
export function fillTemplate(
  template: string,
  vars: readonly TemplateVar[],
  values: Readonly<Record<string, string>> = {},
): string {
  const resolved = new Map<string, string>();
  const missing: string[] = [];
  for (const name of templateVariables(template)) {
    const value = values[name] ?? vars.find((v) => v.name === name)?.default;
    if (value === undefined) missing.push(name);
    else resolved.set(name, value);
  }
  if (missing.length > 0) throw new MissingVariableError(missing);
  return template.replace(VARIABLE, (_, name: string) => encodeValue(vars.find((v) => v.name === name)?.raw === true, resolved.get(name)!));
}

/**
 * Replace every `{name}` in a step value with the raw value, taken from
 * `values` first and the declared default second. Unlike `fillTemplate`
 * nothing is encoded: the text is typed, not put in a URL.
 */
export function fillText(template: string, vars: readonly RecipeVar[], values: Readonly<Record<string, string>> = {}): string {
  const missing = templateVariables(template).filter((name) => (values[name] ?? vars.find((v) => v.name === name)?.default) === undefined);
  if (missing.length > 0) throw new MissingVariableError(missing);
  return template.replace(VARIABLE, (_, name: string) => values[name] ?? vars.find((v) => v.name === name)!.default!);
}

const WHOLE_VARIABLE = /^\{[A-Za-z_][A-Za-z0-9_]*\}$/;

/** A valid variable name: a letter or underscore, then letters, digits, or underscores. */
export const VARIABLE_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * Why a URL template cannot be opened, or null: a brace outside a `{name}`
 * variable, or not an absolute http(s) URL once its variables are filled.
 * A template that is a single variable is accepted as it is.
 * The CLI and the recorder share this rule and its messages.
 */
export function templateProblem(template: string): string | null {
  // A template that is one variable alone takes a whole URL as its value (declare it `raw`); it is checked once filled.
  if (WHOLE_VARIABLE.test(template)) return null;
  // A digit is valid wherever a variable may sit: host, port, path, or query.
  const stripped = template.replace(VARIABLE, '1');
  const brace = stripped.search(/[{}]/);
  if (brace !== -1) return `invalid URL template "${template}": unmatched "${stripped[brace]}" (variables look like {name})`;
  let url: URL;
  try {
    url = new URL(stripped);
  } catch {
    return `invalid URL template "${template}": not an absolute URL`;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return `invalid URL template "${template}": only http and https pages can be recorded`;
  }
  return null;
}

export type TemplatePart = { text: string } | { name: string };

/** Split a template into text runs and `{name}` variables. */
export function templateParts(template: string): TemplatePart[] {
  const parts: TemplatePart[] = [];
  let last = 0;
  for (const m of template.matchAll(VARIABLE)) {
    if (m.index > last) parts.push({ text: template.slice(last, m.index) });
    parts.push({ name: m[1]! });
    last = m.index + m[0].length;
  }
  if (last < template.length) parts.push({ text: template.slice(last) });
  return parts;
}

/** Replace every `{from}` with `{to}`; other text is untouched. */
export function renameVariable(text: string, from: string, to: string): string {
  return text.replace(VARIABLE, (whole, name: string) => (name === from ? `{${to}}` : whole));
}

/** Replace every `{name}` with the value, URL-encoded when `encode` is set. */
export function inlineVariable(text: string, name: string, value: string, encode: boolean): string {
  return text.replace(VARIABLE, (whole, found: string) => (found !== name ? whole : encodeValue(!encode, value)));
}

/** Whether a selector candidate list contains any `{name}` variable placeholder. */
export function isParameterizedTarget(selectors: readonly Pick<SelectorCandidate, 'value'>[]): boolean {
  return selectors.some((c) => templateVariables(c.value).length > 0);
}

/** Escape a non-raw variable value for CSS/class attribute or string contexts. */
function escapeCssString(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/'/g, "\\'");
}

/** Turn a string into a valid XPath 1.0 string literal expression, using concat() if it contains both quote kinds. */
function xpathLiteral(value: string): string {
  if (!value.includes('"')) return `"${value}"`;
  if (!value.includes("'")) return `'${value}'`;
  const parts = value.split('"').map((p) => `"${p}"`);
  return `concat(${parts.join(', \'"\', ')})`;
}

/**
 * Substitute `{name}` placeholders inside a selector candidate's `value`.
 * Rejects `secret` variables. Escapes values for `css`/`class` and `xpath`
 * unless the variable is declared `raw: true`.
 */
export function interpolateSelector(
  candidate: SelectorCandidate,
  vars: readonly RecipeVar[],
  values: Readonly<Record<string, string>> = {},
): SelectorCandidate {
  const names = templateVariables(candidate.value);
  if (names.length === 0) return candidate;

  const resolved = new Map<string, { value: string; raw: boolean }>();
  const missing: string[] = [];
  for (const name of names) {
    const decl = vars.find((v) => v.name === name);
    if (decl?.secret) {
      throw new Error(`secret variable "${name}" cannot be used in a target selector`);
    }
    const val = values[name] ?? decl?.default;
    if (val === undefined) missing.push(name);
    else resolved.set(name, { value: val, raw: decl?.raw === true });
  }
  if (missing.length > 0) throw new MissingVariableError(missing);

  const strategy: Strategy = candidate.strategy;
  if (strategy === 'xpath') {
    // Handle quoted literals containing `{var}` so XPath 1.0 stays valid even with embedded quotes.
    const replacedQuoted = candidate.value.replace(/(["'])([^"']*?\{[A-Za-z_][A-Za-z0-9_]*\}[^"']*?)\1/g, (whole, quote: string, inner: string) => {
      let hasNonRaw = false;
      const expanded = inner.replace(VARIABLE, (_, name: string) => {
        const entry = resolved.get(name)!;
        if (!entry.raw) hasNonRaw = true;
        return entry.value;
      });
      if (!hasNonRaw) return `${quote}${expanded}${quote}`;
      if (!expanded.includes(quote)) return `${quote}${expanded}${quote}`;
      return xpathLiteral(expanded);
    });
    // Replace any remaining unquoted `{var}` tokens.
    const finalValue = replacedQuoted.replace(VARIABLE, (_, name: string) => {
      const entry = resolved.get(name)!;
      return entry.raw ? entry.value : xpathLiteral(entry.value);
    });
    return { ...candidate, value: finalValue };
  }

  const finalValue = candidate.value.replace(VARIABLE, (_, name: string) => {
    const entry = resolved.get(name)!;
    if (entry.raw) return entry.value;
    if (strategy === 'css' || strategy === 'class') return escapeCssString(entry.value);
    return entry.value;
  });
  return { ...candidate, value: finalValue };
}

/** Substitute `{name}` placeholders across a list of selector candidates. */
export function interpolateSelectors(
  selectors: readonly SelectorCandidate[],
  vars: readonly RecipeVar[],
  values: Readonly<Record<string, string>> = {},
): SelectorCandidate[] {
  return selectors.map((c) => interpolateSelector(c, vars, values));
}

function occurrences(text: string, needle: string): number[] {
  const found: number[] = [];
  for (let i = text.indexOf(needle); i !== -1; i = text.indexOf(needle, i + 1)) found.push(i);
  return found;
}

/**
 * Turn a page URL back into a template: each variable with a non-empty value
 * whose value occurs exactly once becomes `{name}`. A raw variable tries its
 * unchanged value; any other tries the URL-encoded and form-encoded (`+` for
 * spaces) values, then the unchanged value when it differs from both, which
 * marks it raw unless it has an `origin`. Longer values are tried first, and a
 * matched span is not reused. Other variables are left out. `raw` lists the
 * variables matched by their unchanged value that were not raw.
 */
export function retemplateUrl(
  url: string,
  vars: readonly { name: string; value: string; raw?: boolean; origin?: unknown }[],
): { url: string; raw: string[] } {
  let parts: TemplatePart[] = [{ text: url }];
  const marked: string[] = [];
  const candidates = vars.filter((v) => v.value !== '').sort((a, b) => b.value.length - a.value.length);
  for (const v of candidates) {
    const tries: { encoded: string; unchanged: boolean }[] = [];
    if (v.raw) tries.push({ encoded: v.value, unchanged: false });
    else {
      const full = encodeURIComponent(v.value);
      const form = new URLSearchParams({ v: v.value }).toString().slice(2);
      tries.push({ encoded: full, unchanged: false }, { encoded: form, unchanged: false });
      if (v.origin === undefined && v.value !== full && v.value !== form) tries.push({ encoded: v.value, unchanged: true });
    }
    for (const { encoded, unchanged } of tries) {
      const hits = parts.flatMap((part, p) => ('text' in part ? occurrences(part.text, encoded).map((at) => ({ p, at })) : []));
      if (hits.length !== 1) continue;
      const { p, at } = hits[0]!;
      const text = (parts[p] as { text: string }).text;
      const split = [{ text: text.slice(0, at) }, { name: v.name }, { text: text.slice(at + encoded.length) }].filter((s) => !('text' in s) || s.text !== '');
      parts = [...parts.slice(0, p), ...split, ...parts.slice(p + 1)];
      if (unchanged) marked.push(v.name);
      break;
    }
  }
  return { url: parts.map((part) => ('text' in part ? part.text : `{${part.name}}`)).join(''), raw: marked };
}

export interface UrlDiff {
  /** The differing middle of the opened URL. */
  from: string;
  /** The differing middle of the rendered URL. */
  to: string;
}

/** The part two URLs differ in, after stripping their common prefix and suffix; null when equal. */
export function urlDiff(opened: string, rendered: string): UrlDiff | null {
  if (opened === rendered) return null;
  let start = 0;
  while (start < opened.length && start < rendered.length && opened[start] === rendered[start]) start++;
  let end = 0;
  while (end < opened.length - start && end < rendered.length - start && opened[opened.length - 1 - end] === rendered[rendered.length - 1 - end]) end++;
  return { from: opened.slice(start, opened.length - end), to: rendered.slice(start, rendered.length - end) };
}

/** Short text for a URL difference: "`x` added", "`x` removed", or "`a` → `b`". */
export function describeUrlDiff(diff: UrlDiff): string {
  if (diff.from === '') return `${diff.to} added`;
  if (diff.to === '') return `${diff.from} removed`;
  return `${diff.from} → ${diff.to}`;
}
