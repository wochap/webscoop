import {
  compileAgentActions,
  DEFAULT_GUARD_TIMEOUT_MS,
  freezeAgentStep,
  FreezeError,
  NoopLlm,
  NoopNotify,
  RunEmitter,
  Runner,
  unfreezeAgentStep,
  type AgentSubmit,
  type LlmPort,
  type PdfMode,
  type Recipe,
  type RecordedAgentAction,
  type Step,
} from '@webscoop/core';
import { browserSettings, resolveHumanize, settingsOptions } from '../browser';
import { loadConfig, resolveDownloadDir } from '../config';
import { log, type CliIo } from '../context';
import { requireDisplay } from '../display';
import { CliError, ExitCode, exitCodeFor, type ExitCode as Code } from '../exit';
import { HookRunner } from '../hooks';
import { checkLlmName, resolveLlm } from '../llm';
import { acquireProfileLock } from '../lock';
import { resolvePaths } from '../paths';
import { checkProfileName, hostOf, prepareProfile, resolveProfile } from '../profiles';
import { FsStorage } from '../storage';
import { hostFiles, resolveVars } from '../vars';
import { releaseProfile } from './daemon';
import { BROWSER_PID_DEADLINE_MS } from './run';

export interface FreezeCommandOptions {
  step?: string[];
  all?: boolean;
  refreeze?: boolean;
  unfreeze?: boolean;
  var: string[];
  varFile?: string[];
  varCommand?: string[];
  llm?: boolean | string;
  profile?: string;
  submit?: AgentSubmit;
  proxy?: string | false;
  humanize?: boolean;
  pdf?: PdfMode;
  timeout: number;
  lockTimeout?: number;
  guardTimeout?: number;
  guards?: boolean;
  notify?: boolean;
  force?: boolean;
}

export interface AgentStepTarget {
  flow: string;
  index: number;
  step: Step;
}

/** Collect eligible `agent` steps: enabled ones for freeze, disabled ones for `--refreeze` / `--unfreeze`. */
export function eligibleAgentSteps(recipe: Recipe, disabled: boolean): AgentStepTarget[] {
  const out: AgentStepTarget[] = [];
  for (const flow of recipe.flows) {
    flow.steps.forEach((step, index) => {
      if (step.kind === 'agent' && Boolean(step.disabled) === disabled) {
        out.push({ flow: flow.name, index, step });
      }
    });
  }
  return out;
}

function parseStepSpec(spec: string): { flow: string; index: number } {
  const sep = spec.lastIndexOf(':');
  if (sep <= 0 || sep === spec.length - 1) {
    throw new CliError(`invalid --step "${spec}", expected <flow>:<index> (e.g. main:0)`);
  }
  const flow = spec.slice(0, sep);
  const rawIndex = spec.slice(sep + 1);
  if (!/^\d+$/.test(rawIndex)) {
    throw new CliError(`invalid --step "${spec}", step index must be a non-negative integer`);
  }
  return { flow, index: Number(rawIndex) };
}

function formatGoalPreview(step: Step): string {
  const raw = (step.kind === 'agent' ? (step.goal ?? '') : '').replace(/\s+/g, ' ').trim();
  return raw.length > 60 ? `${raw.slice(0, 59)}…` : raw;
}

async function selectTargets(
  io: CliIo,
  recipe: Recipe,
  opts: Pick<FreezeCommandOptions, 'step' | 'all' | 'refreeze' | 'unfreeze'>,
): Promise<AgentStepTarget[]> {
  const wantsDisabled = Boolean(opts.refreeze || opts.unfreeze);
  const verb = opts.unfreeze ? 'unfreeze' : opts.refreeze ? 're-freeze' : 'freeze';
  const eligible = eligibleAgentSteps(recipe, wantsDisabled);

  if (opts.step && opts.step.length > 0 && opts.all) {
    throw new CliError('--step cannot be combined with --all');
  }

  if (opts.step && opts.step.length > 0) {
    const selected: AgentStepTarget[] = [];
    const seen = new Set<string>();
    for (const raw of opts.step) {
      const { flow, index } = parseStepSpec(raw);
      const key = `${flow}:${index}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const foundFlow = recipe.flows.find((f) => f.name === flow);
      if (!foundFlow) throw new CliError(`flow "${flow}" not found in recipe "${recipe.name}"`);
      const step = foundFlow.steps[index];
      if (!step) throw new CliError(`step ${flow}:${index} does not exist in recipe "${recipe.name}"`);
      if (step.kind !== 'agent') throw new CliError(`step ${flow}:${index} is "${step.kind}", not an agent step`);
      if (wantsDisabled && !step.disabled) throw new CliError(`step ${flow}:${index} is not disabled; omit --${opts.unfreeze ? 'unfreeze' : 'refreeze'} to freeze it`);
      if (!wantsDisabled && step.disabled) throw new CliError(`step ${flow}:${index} is already disabled; pass --refreeze to re-freeze or --unfreeze to re-enable it`);
      selected.push({ flow, index, step });
    }
    return selected;
  }

  if (eligible.length === 0) {
    const kind = wantsDisabled ? 'disabled' : 'active';
    throw new CliError(`recipe "${recipe.name}" has no ${kind} agent steps to ${verb}`);
  }

  if (opts.all || eligible.length === 1) return eligible;

  if (!io.terminal) {
    const list = eligible.map((t) => `  ${t.flow}:${t.index}  "${formatGoalPreview(t.step)}"`).join('\n');
    throw new CliError(
      `recipe "${recipe.name}" has ${eligible.length} ${wantsDisabled ? 'disabled' : 'active'} agent steps; pass --step <flow:index> or --all:\n${list}`,
    );
  }

  io.stderr.write(`Select agent step(s) to ${verb} in "${recipe.name}":\n`);
  eligible.forEach((t, i) => {
    io.stderr.write(`  ${i + 1}. ${t.flow}:${t.index} — "${formatGoalPreview(t.step)}"\n`);
  });
  const answer = await io.prompt(`Enter numbers (comma-separated) or "all" [empty to cancel]: `);
  const trimmed = (answer ?? '').trim();
  if (!trimmed) throw new CliError('cancelled');
  if (trimmed.toLowerCase() === 'all') return eligible;

  const picked: AgentStepTarget[] = [];
  const seen = new Set<number>();
  for (const part of trimmed.split(/[,\s]+/).filter(Boolean)) {
    if (!/^\d+$/.test(part)) throw new CliError(`invalid selection "${part}"`);
    const idx = Number(part) - 1;
    if (idx < 0 || idx >= eligible.length) throw new CliError(`selection ${part} is out of range (1..${eligible.length})`);
    if (!seen.has(idx)) {
      seen.add(idx);
      picked.push(eligible[idx]!);
    }
  }
  if (picked.length === 0) throw new CliError('no steps selected');
  return picked;
}

/**
 * Build an in-memory recipe for `--refreeze` where selected disabled agent steps
 * are temporarily enabled and their existing `generatedBy` steps are omitted,
 * returning a map from `(flow, runStepIndex)` back to `(flow, originalStepIndex)`.
 */
function prepareRefreezeRun(
  recipe: Recipe,
  selected: readonly AgentStepTarget[],
): { runRecipe: Recipe; runToOriginal: Map<string, AgentStepTarget> } {
  const byFlow = new Map<string, Map<number, AgentStepTarget>>();
  for (const target of selected) {
    let map = byFlow.get(target.flow);
    if (!map) {
      map = new Map();
      byFlow.set(target.flow, map);
    }
    map.set(target.index, target);
  }

  const runToOriginal = new Map<string, AgentStepTarget>();
  const flows = recipe.flows.map((flow) => {
    const selectedIndices = byFlow.get(flow.name);
    if (!selectedIndices) return flow;
    const removedIds = new Set(
      [...selectedIndices.values()].map((t) => t.step.id).filter((id): id is string => typeof id === 'string'),
    );
    const steps: Step[] = [];
    flow.steps.forEach((step, origIndex) => {
      const target = selectedIndices.get(origIndex);
      if (target) {
        const runIndex = steps.length;
        runToOriginal.set(`${flow.name}:${runIndex}`, target);
        steps.push({ ...step, disabled: false });
      } else if (step.generatedBy !== undefined && removedIds.has(step.generatedBy)) {
        // Omit old generated steps for the agent steps being re-frozen.
      } else {
        steps.push(step);
      }
    });
    return { ...flow, steps };
  });

  return { runRecipe: { ...recipe, flows }, runToOriginal };
}

/** Freeze, re-freeze, or unfreeze `agent` steps in a recipe. */
export async function freezeCommand(io: CliIo, recipeRef: string, opts: FreezeCommandOptions): Promise<Code> {
  if (opts.refreeze && opts.unfreeze) {
    throw new CliError('--refreeze cannot be combined with --unfreeze');
  }

  const paths = resolvePaths(io.env, io.homedir);
  const storage = new FsStorage(paths.recipesDir, io.cwd);
  const recipe = await storage.load(recipeRef);
  const recipePath = storage.pathFor(recipeRef);

  const selected = await selectTargets(io, recipe, opts);

  if (opts.unfreeze) {
    let updated = recipe;
    let totalRemoved = 0;
    // Process in descending index order per flow so earlier indices remain valid.
    const sorted = [...selected].sort((a, b) => (a.flow === b.flow ? b.index - a.index : a.flow.localeCompare(b.flow)));
    for (const target of sorted) {
      const res = unfreezeAgentStep(updated, target.flow, target.index);
      updated = res.recipe;
      totalRemoved += res.removedCount;
    }
    await storage.saveTo(recipePath, updated);
    log(io, `unfroze ${selected.length} agent step${selected.length === 1 ? '' : 's'} in "${recipe.name}" (removed ${totalRemoved} generated step${totalRemoved === 1 ? '' : 's'})`);
    return ExitCode.Ok;
  }

  // Freeze or --refreeze: run the recipe once in a browser and compile recorded actions.
  const config = await loadConfig(paths, (message) => log(io, message));
  const resolved = await resolveVars(recipe, opts, config, io.cwd);
  const vars = resolved.values;

  if (typeof opts.llm === 'string') checkLlmName(config, opts.llm);
  const llmFlag = typeof opts.llm === 'string' ? opts.llm : undefined;
  const llmFor = (name?: string): LlmPort => {
    if (opts.llm === false) return new NoopLlm();
    return resolveLlm(config, io.env, io.cwd, { name, flag: llmFlag, log: (message) => log(io, message) });
  };

  requireDisplay(io.env);

  const settings = { ...browserSettings(config, recipe, opts, io.env), humanize: resolveHumanize(opts, recipe, config) };
  const profile = resolveProfile({ flag: opts.profile, recipePin: recipe.browser?.profile, name: recipe.name, host: hostOf(recipe.url, vars, recipe.vars), config });
  checkProfileName(profile.profile);
  const { profileDir, browser: browserInfo } = await prepareProfile(io, config, paths, profile.profile, (m) => log(io, m));
  await releaseProfile(io, profileDir, profile.profile, 'freeze', opts.force === true);
  const lock = await acquireProfileLock(profileDir, { timeoutMs: opts.lockTimeout ?? 30_000, profileName: profile.profile });
  const downloadDir = resolveDownloadDir(undefined, config, io.cwd, io.homedir);

  const runToOriginal = new Map<string, AgentStepTarget>();
  let runRecipe = recipe;
  if (opts.refreeze) {
    const prepared = prepareRefreezeRun(recipe, selected);
    runRecipe = prepared.runRecipe;
    for (const [k, v] of prepared.runToOriginal) runToOriginal.set(k, v);
  } else {
    for (const target of selected) runToOriginal.set(`${target.flow}:${target.index}`, target);
  }

  const traces = new Map<string, RecordedAgentAction[]>();
  const emitter = new RunEmitter();
  const hooks = new HookRunner(
    config,
    { command: 'freeze', profile: profile.profile, profileDir, recipe: recipe.name, vars, secrets: resolved.secrets },
    io,
  );
  hooks.attach(emitter, { run: false });
  const controller = new AbortController();
  const offInterrupt = io.onInterrupt(() => controller.abort());

  try {
    const browser = await io.createBrowser(config, io.env, browserInfo);
    const runner = new Runner({
      recipe: runRecipe,
      browser,
      profileDir,
      vars,
      files: hostFiles(io.cwd),
      timeoutMs: opts.timeout,
      emitter,
      lifecycle: hooks.lifecycle((dir) => io.findBrowserPid(dir, BROWSER_PID_DEADLINE_MS)),
      signal: controller.signal,
      openOptions: { ...settingsOptions(settings), downloadDir },
      healing: { enabled: true, writeBack: false },
      pagination: { limit: 1 },
      guards: {
        enabled: opts.guards ?? true,
        timeoutMs: opts.guardTimeout ?? DEFAULT_GUARD_TIMEOUT_MS,
        notify: (opts.notify ?? config.notify ?? true) ? io.createNotify(io.env, io.stderr) : new NoopNotify(),
      },
      llmFor,
      ...(opts.submit ? { submitPolicy: opts.submit } : {}),
      onAgentRecorded: (step, actions) => {
        const key = `${step.flow}:${step.index}`;
        const orig = runToOriginal.get(key);
        if (!orig) return;
        const origKey = `${orig.flow}:${orig.index}`;
        if (!traces.has(origKey)) traces.set(origKey, actions);
      },
    });

    const result = await runner.run();
    if (!result.ok) {
      log(io, `freeze run failed (${result.reason}): ${result.message}`);
      return exitCodeFor(result.reason);
    }
  } finally {
    offInterrupt();
    lock.release();
    await hooks.drain();
  }

  // Verify every selected step ran and compile its actions before modifying the recipe.
  const compiledByTarget: { target: AgentStepTarget; steps: Step[] }[] = [];
  for (const target of selected) {
    const key = `${target.flow}:${target.index}`;
    const trace = traces.get(key);
    if (!trace) {
      throw new CliError(`selected agent step ${key} did not execute during the run; recipe was not modified`);
    }
    try {
      const steps = compileAgentActions(trace, {
        agentStepId: target.step.id ?? 'pending',
        agentStep: target.step as Extract<Step, { kind: 'agent' }>,
        recipeVars: recipe.vars,
        resolvedVars: vars,
      });
      compiledByTarget.push({ target, steps });
    } catch (error) {
      if (error instanceof FreezeError) throw new CliError(`${key}: ${error.message}`);
      throw error;
    }
  }

  // Apply in descending index order per flow so earlier indices never shift.
  compiledByTarget.sort((a, b) =>
    a.target.flow === b.target.flow ? b.target.index - a.target.index : a.target.flow.localeCompare(b.target.flow),
  );
  let updated = recipe;
  let totalInserted = 0;
  let totalRemoved = 0;
  for (const { target, steps } of compiledByTarget) {
    const res = freezeAgentStep(updated, target.flow, target.index, steps);
    updated = res.recipe;
    totalInserted += res.insertedCount;
    totalRemoved += res.removedCount;
  }

  await storage.saveTo(recipePath, updated);
  const verb = opts.refreeze ? 're-froze' : 'froze';
  const replaced = totalRemoved > 0 ? `, replaced ${totalRemoved}` : '';
  log(
    io,
    `${verb} ${selected.length} agent step${selected.length === 1 ? '' : 's'} in "${recipe.name}" (${totalInserted} deterministic step${totalInserted === 1 ? '' : 's'} written${replaced})`,
  );
  return ExitCode.Ok;
}
