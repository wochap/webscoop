import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { LocaleSchema, parseProxyUrl, PROFILE_NAME, PROXY_SCHEMES, TimezoneSchema } from '@webscoop/core';
import { z } from 'zod';
import { CliError } from './exit';
import type { Paths } from './paths';

const ProxyUrlSchema = z.string().refine((v) => parseProxyUrl(v) !== null, { error: (issue) => `invalid proxy URL, expected ${PROXY_SCHEMES.join(', ')}://host:port (got a value of ${String(issue.input).length} characters)` });

/** Lifecycle events a hook can run on. */
export const HOOK_EVENTS = [
  'run.queued',
  'browser.starting',
  'browser.started',
  'browser.closed',
  'run.start',
  'run.done',
  'run.failed',
  'attention.needed',
  'attention.resolved',
  'browser.show',
  'browser.hide',
  'download.saved',
] as const;

export type HookEvent = (typeof HOOK_EVENTS)[number];

/** Default `daemon.idleMs`: how long an idle daemon browser stays open. */
export const DEFAULT_IDLE_MS = 600_000;

/** Default `guards.cooldownMs`: how long a recipe stays cold after its first wall. */
export const DEFAULT_COOLDOWN_MS = 60_000;
/** Default `guards.cooldownMaxMs`: the longest cold period, however often the recipe hits a wall. */
export const DEFAULT_COOLDOWN_MAX_MS = 1_800_000;

/** Default `hookTimeoutMs`. */
export const DEFAULT_HOOK_TIMEOUT_MS = 5000;

const HookCommandsSchema = z.union([z.string().min(1), z.array(z.string().min(1)).min(1)]);

const ProfileNameSchema = z.string().regex(PROFILE_NAME, 'invalid profile name: start with a letter or digit, then letters, digits, ., _, or -');

const PatternSchema = z.string().superRefine((value, ctx) => {
  try {
    new RegExp(value);
  } catch (error) {
    ctx.addIssue({ code: 'custom', message: `invalid regular expression: ${(error as Error).message}` });
  }
});

/** A profile rule: `host` and `name` are unanchored regular expressions; every key present must match. */
export const ProfileRuleSchema = z
  .object({ host: PatternSchema.optional(), name: PatternSchema.optional(), profile: ProfileNameSchema })
  .refine((r) => r.host !== undefined || r.name !== undefined, { message: 'a profile rule needs host, name, or both' });

/** Where a variable's value comes from: exactly one of a literal, a file, or a command. */
export const VarBindingSchema = z
  .object({
    value: z.string().optional(),
    /** Relative to the config file directory; `~/` is the home directory. */
    file: z.string().min(1).optional(),
    /** Shell command (`sh -c`, run in the config file directory) whose trimmed stdout is the value. */
    command: z.string().min(1).optional(),
  })
  .strict()
  .refine((b) => [b.value, b.file, b.command].filter((v) => v !== undefined).length === 1, {
    message: 'set exactly one of value, file, command',
  });

export type VarBinding = z.infer<typeof VarBindingSchema>;

const KEBAB_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

const EffortSchema = z.enum(['none', 'low', 'medium', 'high', 'default']);

/** The keys of one LLM entry: the `llm` block and each value of `llms`. */
export const LlmEntrySchema = z
  .object({
    /** OpenAI-compatible base URL ending before `/chat/completions`, e.g. `http://127.0.0.1:11434/v1`. */
    endpoint: z.url().optional(),
    model: z.string().min(1).optional(),
    /** Sent as a bearer token when set. */
    apiKey: z.string().optional(),
    /** File whose trimmed contents are the bearer token. Relative to the config file directory; `~/` is the home directory. */
    apiKeyFile: z.string().min(1).optional(),
    /** Shell command (`sh -c`, run in the config file directory) whose trimmed stdout is the bearer token. No default. */
    apiKeyCommand: z.string().min(1).optional(),
    /** Context window of the model; prompts are budgeted to 40 percent of it. Default 32768. */
    contextTokens: z.number().int().positive().optional(),
    /** Output token cap per request. Default 4096. */
    maxOutputTokens: z.number().int().positive().optional(),
    /** Request field that carries the output cap. Default `max_tokens`. */
    maxTokensField: z.enum(['max_tokens', 'max_completion_tokens']).optional(),
    /** Reasoning effort; `default` sends nothing. Default `default`. */
    effort: EffortSchema.optional(),
    /** Per-request timeout. Default 60000. */
    timeoutMs: z.number().int().positive().optional(),
    /** Time spent retrying busy answers (429, 502, 503, 504, 529); 0 disables. Default 60000. */
    retryBudgetMs: z.number().int().nonnegative().optional(),
    /** Sampling temperature. Default 0. */
    temperature: z.number().min(0).max(2).optional(),
    /** Per-model overrides, applied when `model` is a key. */
    models: z
      .record(
        z.string().min(1),
        z
          .object({
            contextTokens: z.number().int().positive().optional(),
            maxOutputTokens: z.number().int().positive().optional(),
            effort: EffortSchema.optional(),
          })
          .strict(),
      )
      .optional(),
  })
  .refine((l) => [l.apiKey, l.apiKeyFile, l.apiKeyCommand].filter((v) => v !== undefined).length <= 1, {
    message: 'set at most one of apiKey, apiKeyFile, apiKeyCommand',
  });

export type LlmEntry = z.infer<typeof LlmEntrySchema>;

export const ConfigSchema = z.object({
  /** The default LLM entry. */
  llm: LlmEntrySchema.default({}),
  /** Further named LLM entries, selected with `--llm <name>`. */
  llms: z
    .record(z.string().regex(KEBAB_NAME, 'LLM entry names must be kebab-case'), LlmEntrySchema)
    .refine((m) => !('default' in m), { path: ['default'], message: 'the "llm" block is the default entry; pick another name' })
    .default({}),
  browser: z
    .object({
      /** Chromium binary to use instead of the build Playwright downloaded. */
      executablePath: z.string().min(1).optional(),
      /** Automation driver: `playwright` (default) or `patchright`. */
      driver: z.enum(['playwright', 'patchright']).default('playwright'),
      /** `chromium` or `chrome`; defaults to `chromium` with Playwright and `chrome` with Patchright. */
      channel: z.enum(['chromium', 'chrome']).optional(),
      /** Default proxy: a URL, or an object with the URL and a bypass list. Credentials may sit in the URL. */
      proxy: z.union([ProxyUrlSchema, z.object({ server: ProxyUrlSchema, bypass: z.union([z.string().min(1), z.array(z.string().min(1))]).optional() })]).optional(),
      timezone: TimezoneSchema.optional(),
      locale: LocaleSchema.optional(),
      /** Humanized input by default for `run`, `test`, and `bench`. */
      humanize: z.boolean().optional(),
      /** PDF mode by default: `download` (default) saves PDFs, `view` shows them in the viewer. */
      pdf: z.enum(['download', 'view'], { error: 'expected "download" or "view"' }).optional(),
      /** Extra Chromium arguments for every launch, e.g. `--class=webscoop` for a window manager rule. */
      args: z.array(z.string().min(1)).optional(),
    })
    .default({ driver: 'playwright' }),
  /** The background daemon that runs `run` and `test` jobs. */
  daemon: z
    .object({
      /** Jobs one browser runs at once, in total, per recipe, and per host. */
      concurrency: z
        .object({
          /** Jobs one browser runs at once. Default 1. */
          total: z.number().int().positive().default(1),
          /** Jobs of one recipe one browser runs at once; unset means no cap. */
          perRecipe: z.number().int().positive().optional(),
          /** Recipe name to its own cap, replacing `perRecipe`. */
          recipes: z.record(z.string(), z.number().int().positive()).default({}),
          /** Domain suffix (e.g. `aliexpress.com`) to its cap across matching hosts and subdomains. */
          hosts: z.record(z.string().min(1), z.number().int().positive()).default({}),
        })
        .default({ total: 1, recipes: {}, hosts: {} }),
      /** Milliseconds an idle browser stays open; 0 closes it after its last job. Default 600000. */
      idleMs: z.number().int().nonnegative().default(DEFAULT_IDLE_MS),
      /** Milliseconds an idle interactive or extension tab stays open before reaping. Default 1800000. */
      idleTabTimeoutMs: z.number().int().positive().optional(),
    })
    .default({ concurrency: { total: 1, recipes: {}, hosts: {} }, idleMs: DEFAULT_IDLE_MS }),
  /** False sends no desktop notification when a guard needs you; `--notify` or `--no-notify` overrides it. Default true. */
  notify: z.boolean().optional(),
  guards: z
    .object({
      /** False shows no banner over a page waiting for a guard, and injects nothing. Default true. */
      banner: z.boolean().optional(),
      /** Milliseconds a recipe stays cold after a run ends on a login or captcha wall; doubles per repeat. 0 turns cooldowns off. Default 60000. */
      cooldownMs: z.number().int().nonnegative().optional(),
      /** Longest cold period. Default 1800000. */
      cooldownMaxMs: z.number().int().positive().optional(),
    })
    .refine((g) => (g.cooldownMaxMs ?? DEFAULT_COOLDOWN_MAX_MS) >= (g.cooldownMs ?? DEFAULT_COOLDOWN_MS), {
      message: 'must not be lower than guards.cooldownMs',
      path: ['cooldownMaxMs'],
    })
    .optional(),
  /** Shell commands per lifecycle event: one command line or a list, run in order. */
  hooks: z.partialRecord(z.enum(HOOK_EVENTS), HookCommandsSchema).optional(),
  /** Variable values per recipe name, then variable name. */
  vars: z.record(z.string(), z.record(z.string(), VarBindingSchema)).optional(),
  /** Longest a hook command may run before it is killed. Default 5000. */
  hookTimeoutMs: z.number().int().positive().optional(),
  /** No longer supported; loaded with a warning and ignored. */
  window: z.unknown().optional(),
  downloads: z
    .object({
      /** Where downloads are saved. Relative to the config file directory; `~/` is the home directory. Default `~/Downloads/webscoop`. */
      dir: z.string().min(1).optional(),
    })
    .optional(),
  profiles: z
    .object({
      /** Profile used when no rule matches; without it, the recipe name. */
      default: ProfileNameSchema.optional(),
      /** Ordered rules; the first that matches the recipe wins. */
      rules: z.array(ProfileRuleSchema).default([]),
    })
    .default({ rules: [] }),
});

export type Config = z.infer<typeof ConfigSchema>;
export type DaemonConcurrency = Config['daemon']['concurrency'];

/** Cold periods of a config: the base and the cap, in milliseconds. A base of 0 turns cooldowns off. */
export interface CooldownSettings {
  baseMs: number;
  maxMs: number;
}

export function cooldownSettings(config: Config): CooldownSettings {
  return { baseMs: config.guards?.cooldownMs ?? DEFAULT_COOLDOWN_MS, maxMs: config.guards?.cooldownMaxMs ?? DEFAULT_COOLDOWN_MAX_MS };
}

const configDirs = new WeakMap<Config, string>();

/** Directory of the file a config was loaded from; undefined for defaults or a config built in code. */
export function configDirOf(config: Config): string | undefined {
  return configDirs.get(config);
}

/** Absolute form of `path`: a leading `~/` expands to `home`, a relative path resolves against `base`. */
export function expandPath(path: string, base: string, home: string): string {
  if (path === '~') return home;
  if (path.startsWith('~/')) return join(home, path.slice(2));
  return isAbsolute(path) ? path : resolve(base, path);
}

/**
 * The download directory of a command: `--download-dir` against the working
 * directory, then config `downloads.dir` (already absolute once loaded), then
 * `~/Downloads/webscoop`.
 */
export function resolveDownloadDir(flag: string | undefined, config: Config, cwd: string, home: string): string {
  if (flag !== undefined) return expandPath(flag, cwd, home);
  const dir = config.downloads?.dir;
  if (dir !== undefined) return expandPath(dir, configDirOf(config) ?? cwd, home);
  return join(home, 'Downloads', 'webscoop');
}

export interface CompiledProfileRule {
  host?: RegExp;
  name?: RegExp;
  profile: string;
}

const compiledRules = new WeakMap<Config, CompiledProfileRule[]>();

/** The profile rules of a config as `RegExp` values, compiled once per config object. */
export function profileRules(config: Config): CompiledProfileRule[] {
  let rules = compiledRules.get(config);
  if (!rules) {
    rules = (config.profiles?.rules ?? []).map((r) => ({
      ...(r.host !== undefined ? { host: new RegExp(r.host) } : {}),
      ...(r.name !== undefined ? { name: new RegExp(r.name) } : {}),
      profile: r.profile,
    }));
    compiledRules.set(config, rules);
  }
  return rules;
}

/** The commands configured for an event, in order. */
export function hookCommands(config: Config, event: HookEvent): string[] {
  const commands = config.hooks?.[event];
  if (commands === undefined) return [];
  return typeof commands === 'string' ? [commands] : commands;
}

/** Warning for a config that still has a `window` block. */
export const WINDOW_CONFIG_WARNING = 'warning: the config "window" block is no longer supported and is ignored; use "hooks" (for example attention.needed and attention.resolved) instead';

/**
 * Load the config file; a missing file yields defaults, an invalid one is an
 * error. `warn` receives the warning for a leftover `window` block.
 */
export async function loadConfig(paths: Paths, warn?: (message: string) => void): Promise<Config> {
  let text: string;
  try {
    text = await readFile(paths.configFile, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return ConfigSchema.parse({});
    throw error;
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (error) {
    throw new CliError(`${paths.configFile}: invalid JSON: ${(error as Error).message}`);
  }
  const parsed = ConfigSchema.safeParse(json);
  if (!parsed.success) {
    const lines = parsed.error.issues.map((i) => `  ${['$', ...i.path].join('.')}: ${i.message}`);
    throw new CliError(`${paths.configFile}: invalid config\n${lines.join('\n')}`);
  }
  profileRules(parsed.data);
  const configDir = dirname(paths.configFile);
  for (const entry of [parsed.data.llm, ...Object.values(parsed.data.llms)]) {
    if (entry.apiKeyFile) entry.apiKeyFile = expandPath(entry.apiKeyFile, configDir, homedir());
  }
  if (parsed.data.downloads?.dir !== undefined) parsed.data.downloads.dir = expandPath(parsed.data.downloads.dir, configDir, homedir());
  for (const bindings of Object.values(parsed.data.vars ?? {})) {
    for (const binding of Object.values(bindings)) {
      if (binding.file !== undefined) binding.file = expandPath(binding.file, configDir, homedir());
    }
  }
  configDirs.set(parsed.data, configDir);
  if (parsed.data.window !== undefined) warn?.(WINDOW_CONFIG_WARNING);
  return parsed.data;
}
