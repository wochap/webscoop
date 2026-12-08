import { openSync } from 'node:fs';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { ReadStream, WriteStream } from 'node:tty';
import { AGENT_SUBMIT } from '@webscoop/core';
import { Argument, Command, CommanderError, InvalidArgumentError, Option } from 'commander';
import { benchCommand, type BenchCommandOptions } from './commands/bench';
import { browserCommand, type BrowserCommandOptions } from './commands/browser';
import { cooldownClearCommand, cooldownListCommand } from './commands/cooldown';
import { attentionCommand, daemonStatusCommand, daemonStopCommand } from './commands/daemon';
import { doctorCommand } from './commands/doctor';
import { freezeCommand, type FreezeCommandOptions } from './commands/freeze';
import { nativeHostCommand, type NativeHostOptions } from './commands/native-host';
import { recipesCommand, recipesRmCommand, recipesSaveCommand, recipesSchemaCommand, recipesTagCommand, recipesTagsCommand, recipesValidateCommand } from './commands/recipes';
import { recordCommand, type RecordCommandOptions } from './commands/record';
import { runCommand, testCommand, type RunCommandOptions, type TestCommandOptions } from './commands/run';
import {
  tabAttendCommand,
  tabBackCommand,
  tabClickCommand,
  tabCloseCommand,
  tabDownloadCommand,
  tabEvalCommand,
  tabFillCommand,
  tabFindCommand,
  tabGetCommand,
  tabBatchCommand,
  tabWaitCommand,
  tabRouteCommand,
  tabUnrouteCommand,
  tabGotoCommand,
  tabHtmlCommand,
  tabOpenCommand,
  tabOutlineCommand,
  tabPressCommand,
  tabsCommand,
  tabScrollCommand,
  type TabActionOptions,
  type TabAttendOptions,
  type TabCloseOptions,
  type TabCommonOptions,
  type TabDownloadOptions,
  type TabGetOptions,
  type TabBatchOptions,
  type TabWaitOptions,
  type TabRouteOptions,
  type TabUnrouteOptions,
  type TabOpenOptions,
  type TabOutlineOptions,
} from './commands/tab';
import { loadRecorderBundle } from './bundle';
import { probeVersion, resolveBrowser } from './browser';
import type { CliIo, TtyPort } from './context';
import { daemonLogPath, socketPath } from './daemon/paths';
import { connectSocket, serveDaemon, spawnDaemon } from './daemon/socket';
import { NotifySend } from './notify';
import { findBrowserPid } from './browser-pid';
import { CliError, ExitCode, reportError, type ExitCode as Code } from './exit';
import { VERSION } from './version';

export { VERSION };

function positiveInt(value: string): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0) throw new InvalidArgumentError('expected a non-negative integer (milliseconds)');
  return n;
}

/** `--pages`: `all` or a positive integer. */
export function pagesArg(value: string): number | 'all' {
  if (value === 'all') return 'all';
  const n = Number(value);
  if (!/^\d+$/.test(value) || !Number.isInteger(n) || n < 1) throw new InvalidArgumentError('expected "all" or a positive integer');
  return n;
}

/** `--max-pages`: a positive integer. */
export function maxPagesArg(value: string): number {
  const n = Number(value);
  if (!/^\d+$/.test(value) || n < 1) throw new InvalidArgumentError('expected a positive integer');
  return n;
}

function seedInt(value: string): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0) throw new InvalidArgumentError('expected a non-negative integer');
  return n;
}

function collect(value: string, previous: string[]): string[] {
  return [...previous, value];
}

/** `--proxy <url>` and `--no-proxy`, which share the `proxy` value and may not be passed together. */
function proxyOptions(command: Command): Command {
  const seen = new Set<string>();
  const note = (flag: string) => () => {
    seen.add(flag);
    if (seen.size === 2) command.error('error: option --proxy <url> cannot be used with option --no-proxy');
  };
  return command
    .option('--proxy <url>', 'route the browser through this proxy (http, https, or socks5 URL), replacing the recipe and config proxy')
    .option('--no-proxy', 'connect directly, whatever the recipe and config say')
    .on('option:proxy', note('proxy'))
    .on('option:no-proxy', note('no-proxy'));
}

/** `--humanize` and `--no-humanize`, which share the `humanize` value and may not be passed together. */
function humanizeOptions(command: Command): Command {
  const seen = new Set<string>();
  const note = (flag: string) => () => {
    seen.add(flag);
    if (seen.size === 2) command.error('error: option --humanize cannot be used with option --no-humanize');
  };
  return command
    .option('--humanize', 'move, type, and scroll like a person (slower), whatever the recipe and config say')
    .option('--no-humanize', 'act at full speed, whatever the recipe and config say')
    .on('option:humanize', note('humanize'))
    .on('option:no-humanize', note('no-humanize'));
}

/** `--visual` and `--no-visual`, which share the `visual` value and may not be passed together. */
function visualOptions(command: Command): Command {
  const seen = new Set<string>();
  const note = (flag: string) => () => {
    seen.add(flag);
    if (seen.size === 2) command.error('error: option --visual cannot be used with option --no-visual');
  };
  return command
    .option('--visual', 'render visual feedback in browser')
    .option('--no-visual', 'suppress visual feedback')
    .on('option:visual', note('visual'))
    .on('option:no-visual', note('no-visual'));
}

/** `--pdf <mode>`: `download` saves PDFs, `view` shows them in the browser's viewer. */
function pdfOption(command: Command): Command {
  return command.addOption(new Option('--pdf <mode>', 'PDF handling, replacing the recipe and config (default: download)').choices(['download', 'view']));
}

/** `--submit <policy>`: what agent steps do before an action that would submit, over each step's own `submit`. */
function submitOption(command: Command): Command {
  return command.addOption(
    new Option('--submit <policy>', 'before an agent step submits a form or presses Pay, Order, Delete, Send...: ask pauses for you, allow goes ahead, stop ends the step there (dry run); replaces each step\'s submit').choices([...AGENT_SUBMIT]),
  );
}

/** `--llm <name>` and `--no-llm`, which share the `llm` value and may not be passed together. */
function llmOptions(command: Command, noLlmHelp: string): Command {
  const seen = new Set<string>();
  const note = (flag: string) => () => {
    seen.add(flag);
    if (seen.size === 2) command.error('error: option --llm <name> cannot be used with option --no-llm');
  };
  return command
    .option('--llm <name>', 'LLM entry for the model rung: "default" (the config llm block) or a key of llms (default: default)')
    .option('--no-llm', noLlmHelp)
    .on('option:llm', note('llm'))
    .on('option:no-llm', note('no-llm'));
}

const EXIT_HELP = `
Healing:
  run heals selectors that stopped matching and rewrites the recipe after a
  successful run. --no-save keeps the file, --no-heal tries only the first
  selector, --llm <name> picks the language model entry, --no-llm skips the language model rung, --interactive asks you to
  re-pick a field nothing else could find.
  test <recipe> checks a recipe without saving; record --edit <recipe>
  --repick <field> picks one field again.

Exit codes:
  0  success
  1  error to fix or unexpected failure (bad arguments, invalid recipe, no display, browser crash)
  2  run paused on a login wall, bot check, or interstitial and nobody cleared it
     within --guard-timeout (retry later; rows of completed pages are kept)
  3  a required field could not be resolved (alert a human)
`;

/** In-browser keys, shared by `record` and `edit`. */
const RECORD_KEYS_HELP = `
In the browser: p picks an element, Esc cancels, Enter confirms the found items,
Left and Right walk the element's ancestors, Alt+Up and Alt+Down reorder fields,
Ctrl+S saves. Close the window or press Ctrl+C here to end the session.
With --repick: click the field's new location, then "Use and save"; S skips, Esc aborts.`;

export function buildProgram(io: CliIo, setCode: (code: Code) => void): Command {
  const program = new Command('webscoop')
    .enablePositionalOptions()
    .description('Record scrapers by clicking, run them unattended from the command line.')
    .version(VERSION)
    .addHelpText('after', EXIT_HELP)
    .exitOverride()
    .configureOutput({
      writeOut: (s) => io.stdout.write(s),
      writeErr: (s) => io.stderr.write(s),
    })
    .showHelpAfterError('(run webscoop --help for usage)');

  submitOption(llmOptions(humanizeOptions(pdfOption(proxyOptions(program.command('run')))), 'never ask the language model to locate a field, whatever the config and recipe say'))
    .description('run a recipe and print the extracted rows')
    .argument('<recipe>', 'recipe name in the recipes directory, or a path to a recipe file')
    .option('--url <url>', 'open this URL instead of the recipe URL template (skips URL template variables)')
    .option('--var <name=value>', 'set a URL template variable (repeatable)', collect, [])
    .option('--var-file <name=path>', 'set a variable to a file\'s content, one trailing newline removed (repeatable)', collect, [])
    .option('--var-command <name=cmd>', 'set a variable to the trimmed output of a shell command (repeatable)', collect, [])
    .option('--jsonl', 'print one JSON object per line as rows become available')
    .option('--out <path>', 'write the output to a file instead of stdout; a directory (existing, or ending with /) gets one file per table')
    .option('--table <name>', 'print only this table of a multi-table recipe, as a plain array (or plain JSONL rows)')
    .option('--profile <name>', 'browser profile name (default: resolved from recipe and config)')
    .option('--download-dir <path>', 'save downloads in this directory (default: config downloads.dir, else ~/Downloads/webscoop)')
    .addOption(new Option('--timeout <ms>', 'navigation timeout').argParser(positiveInt).default(30_000))
    .addOption(new Option('--queue-timeout <ms>', 'give up (exit 1) when the job has not started within this time (default: wait until it starts)').argParser(positiveInt))
    .option('--report', 'print the full run report to stderr')
    .option('-q, --quiet', 'print only errors and prompts to act on stderr')
    .option('--no-heal', 'try only the first stored selector per target; never heal or rewrite the recipe')
    .option('--no-save', 'heal, but do not write the healed selectors back to the recipe file')
    .option('--interactive', 'when a required field cannot be healed, show the re-pick panel and wait for you instead of exiting 3')
    .addOption(new Option('--pages <1|N|all>', 'pages to walk, replacing the recipe limit').argParser(pagesArg))
    .addOption(new Option('--max-pages <n>', 'most pages "all" walks').argParser(maxPagesArg).default(500))
    .addOption(new Option('--delay <ms>', 'wait between pages, replacing the recipe delay').argParser(positiveInt))
    .addOption(new Option('--guard-timeout <ms>', 'longest total wait for you to clear login walls and bot checks before exiting 2 (default: 600000)').argParser(positiveInt))
    .option('--no-guards', 'never pause on login walls, bot checks, or interstitials; treat them like any other page')
    .option('--ignore-cooldown', 'run the recipe even while it is cold after a login wall or bot check')
    .option('--notify', 'send a desktop notification when a guard pauses the run, whatever the config says')
    .option('--no-notify', 'do not send a desktop notification when a guard pauses the run')
    .option('--skip-flows', "run none of the recipe's flows, called or reactive; only extract and paginate, for debugging")
    .addHelpText(
      'after',
      `
Hooks: commands in the config "hooks" block run on lifecycle events, such as
attention.needed when a guard or a re-pick needs you in the browser; use them
to hide and show the window with your window manager.

Daemon: run and test execute in a background daemon that keeps one browser
per profile warm and runs each job in its own tab. daemon.concurrency.total in
the config sets how many jobs a browser runs at once (default 1), perRecipe
how many of one recipe, and recipes a cap per recipe name. Waiting jobs start
oldest first, passing over jobs whose recipe is at its cap. --queue-timeout gives up on a job that has not started in time.

Guards: when a page asks for a human (a login redirect, a bot check, or a
short or errored page where nothing resolves), the run waits until no other
run of its browser needs you, reloads to check whether the guard is still
there, then brings its tab to the front, sends a desktop notification, and
shows a banner over the page with a countdown, Continue, and Abort
(guards.banner: false turns it off). Answer in the page, at the Solved?
[Y/n/a] prompt on the terminal, or with webscoop attention continue|abort.
Nobody within --guard-timeout: exit 2.

Flows: named lists of steps recorded in the recipe (accept a cookie banner,
fill a search, open a tab). The recipe's sequence says where each called flow
runs: before an extract, or inside the paginate block on every page. A
reactive flow runs whenever its trigger element appears, in any window. A step
whose element is gone is skipped when it is optional and fails the run with
exit 3 when it is not. An await-user step waits for you in the browser like a
guard.

Pagination: the recipe says how to reach the next page (a page number in the
URL, a next link, a load-more button, or infinite scroll) and how many pages
to walk. Rows repeated from an earlier page are dropped. With --jsonl, rows
are printed as each page completes.

Tables: a recipe with several tables prints one JSON object keyed by table
name, each holding that table's rows; with --jsonl every row carries _table.
--table <name> prints one table in the plain shapes. --out ./dir/ writes
<table>.json (or <table>.jsonl) per table; a path that does not exist and
does not end with / is a file.

Healing: when stored selectors stop matching, the run tries the other stored
selectors, then the element that best matches the field's fingerprint, then
(when an LLM endpoint is configured and the recipe allows it) asks the model
to pick the element from a short list. Fields resolved that way are reported
as "healed", and after a successful run the recipe file is rewritten with the
working selector first (unless --no-save).`,
    )
    .action(async (recipe: string, opts: RunCommandOptions) => setCode(await runCommand(io, recipe, opts)));

  submitOption(llmOptions(humanizeOptions(pdfOption(proxyOptions(program.command('test')))), 'never ask the language model to locate a field'))
    .description('check a recipe on its first page: heal without saving and print each field\'s status')
    .argument('<recipe>', 'recipe name in the recipes directory, or a path to a recipe file')
    .option('--url <url>', 'open this URL instead of the recipe URL template (skips URL template variables)')
    .option('--var <name=value>', 'set a URL template variable (repeatable)', collect, [])
    .option('--var-file <name=path>', 'set a variable to a file\'s content, one trailing newline removed (repeatable)', collect, [])
    .option('--var-command <name=cmd>', 'set a variable to the trimmed output of a shell command (repeatable)', collect, [])
    .option('--profile <name>', 'browser profile name (default: resolved from recipe and config)')
    .option('--download-dir <path>', 'save downloads in this directory (default: config downloads.dir, else ~/Downloads/webscoop)')
    .addOption(new Option('--timeout <ms>', 'navigation timeout').argParser(positiveInt).default(30_000))
    .addOption(new Option('--queue-timeout <ms>', 'give up (exit 1) when the job has not started within this time (default: wait until it starts)').argParser(positiveInt))
    .option('--json', 'print the field table as a JSON array')
    .addOption(new Option('--pages <1|N|all>', 'pages to walk (default: the first page only)').argParser(pagesArg))
    .addOption(new Option('--max-pages <n>', 'most pages "all" walks').argParser(maxPagesArg).default(500))
    .addOption(new Option('--delay <ms>', 'wait between pages, replacing the recipe delay').argParser(positiveInt))
    .addOption(new Option('--guard-timeout <ms>', 'how long to wait for you to clear a login wall or bot check (default: 0, exit 2 at once)').argParser(positiveInt))
    .option('--no-guards', 'never pause on login walls, bot checks, or interstitials')
    .option('--ignore-cooldown', 'test the recipe even while it is cold after a login wall or bot check')
    .option('--notify', 'send a desktop notification when a guard is raised, whatever the config says')
    .option('--no-notify', 'do not send a desktop notification when a guard is raised')
    .option('--skip-flows', "run none of the recipe's flows, which test runs like a run by default")
    .addHelpText('after', '\nPrints no rows. Exits 0 when every required field resolved, 3 when one did not, 2 on an uncleared guard, 1 on error.')
    .action(async (recipe: string, opts: TestCommandOptions) => setCode(await testCommand(io, recipe, opts)));

  pdfOption(proxyOptions(program.command('record')))
    .description('record a recipe by clicking in a browser window')
    .argument('[url-template]', 'page to record; {name} marks a variable, e.g. "https://shop.test/c/{category}"')
    .option('--name <recipe>', 'recipe name (default: proposed from the URL host and path)')
    .option('--var <name=value>', 'set a URL template variable (repeatable); missing ones are asked for', collect, [])
    .option('--var-file <name=path>', 'set a variable to a file\'s content, one trailing newline removed (repeatable)', collect, [])
    .option('--var-command <name=cmd>', 'set a variable to the trimmed output of a shell command (repeatable)', collect, [])
    .option('--profile <name>', 'browser profile name (default: resolved from recipe and config)')
    .option('--download-dir <path>', 'save downloads in this directory (default: config downloads.dir, else ~/Downloads/webscoop)')
    .option('--edit <recipe>', 'edit an existing recipe, by name or path, instead of starting from a URL')
    .option('--repick <field>', 'with --edit: pick a new location for one field (table.field, or a name one table has), save, and exit')
    .addOption(new Option('--timeout <ms>', 'navigation timeout').argParser(positiveInt).default(30_000))
    .addOption(new Option('--lock-timeout <ms>', 'how long to wait for a busy profile').argParser(positiveInt).default(30_000))
    .option('--force', 'stop the daemon browser on the profile, and its jobs, without asking')
    .addHelpText(
      'after',
      RECORD_KEYS_HELP,
    )
    .action(async (template: string | undefined, opts: RecordCommandOptions) => setCode(await recordCommand(io, template, opts)));

  pdfOption(proxyOptions(program.command('edit')))
    .description('edit an existing recipe in a browser window (same as record --edit)')
    .argument('<recipe>', 'recipe name in the recipes directory, or a path to a recipe file')
    .option('--repick <field>', 'pick a new location for one field (table.field, or a name one table has), save, and exit')
    .option('--var <name=value>', 'set a URL template variable (repeatable); missing ones are asked for', collect, [])
    .option('--var-file <name=path>', 'set a variable to a file\'s content, one trailing newline removed (repeatable)', collect, [])
    .option('--var-command <name=cmd>', 'set a variable to the trimmed output of a shell command (repeatable)', collect, [])
    .option('--profile <name>', 'browser profile name (default: resolved from recipe and config)')
    .option('--download-dir <path>', 'save downloads in this directory (default: config downloads.dir, else ~/Downloads/webscoop)')
    .addOption(new Option('--timeout <ms>', 'navigation timeout').argParser(positiveInt).default(30_000))
    .addOption(new Option('--lock-timeout <ms>', 'how long to wait for a busy profile').argParser(positiveInt).default(30_000))
    .option('--force', 'stop the daemon browser on the profile, and its jobs, without asking')
    .addHelpText('after', RECORD_KEYS_HELP)
    .action(async (recipe: string, opts: Omit<RecordCommandOptions, 'edit'>) => setCode(await recordCommand(io, undefined, { ...opts, edit: recipe })));

  const recipes = program
    .command('recipes')
    .description('list saved recipes, manage tags, print the recipe JSON Schema, or validate/save recipe files')
    .option('--tag <tag>', 'filter recipes by tag (repeatable, OR semantics)', collect, [])
    .option('--json', 'print a JSON array')
    .action(async (opts: { json?: boolean; tag?: string[] }) => setCode(await recipesCommand(io, opts)));

  recipes
    .command('tags')
    .description('list all tags in use across saved recipes with counts')
    .option('--json', 'print a JSON array')
    .action(async (_opts: { json?: boolean }, cmd: Command) => setCode(await recipesTagsCommand(io, { json: Boolean(cmd.optsWithGlobals().json) })));

  recipes
    .command('tag')
    .description('bulk-add or bulk-remove tags on recipes')
    .argument('[recipes...]', 'recipe names in the recipes directory or paths to recipe files')
    .option('--tag <tag>', 'select saved recipes carrying this tag (repeatable, OR semantics)', collect, [])
    .option('--add <tag>', 'tag to add (repeatable)', collect, [])
    .option('--remove <tag>', 'tag to remove (repeatable)', collect, [])
    .option('--json', 'print updated recipes as JSON')
    .action(async (refs: string[], opts: { tag?: string[]; add?: string[]; remove?: string[]; json?: boolean }, cmd: Command) =>
      setCode(
        await recipesTagCommand(io, refs, {
          ...opts,
          json: Boolean(opts.json || cmd.parent?.opts().json),
        }),
      ),
    );

  recipes
    .command('schema')
    .description('print the recipe JSON Schema to stdout')
    .action(async () => setCode(await recipesSchemaCommand(io)));

  recipes
    .command('validate')
    .description('validate a recipe JSON file (or - for stdin)')
    .argument('<file>', 'path to a recipe JSON file, or - to read from stdin')
    .option('--json', 'print the validation result as JSON')
    .action(async (file: string, _opts: { json?: boolean }, cmd: Command) => setCode(await recipesValidateCommand(io, file, cmd.optsWithGlobals())));

  recipes
    .command('save')
    .description('validate and save a recipe JSON file (or - for stdin) into the recipes directory')
    .argument('<file>', 'path to a recipe JSON file, or - to read from stdin')
    .option('--json', 'print the saved recipe name and path as JSON')
    .action(async (file: string, _opts: { json?: boolean }, cmd: Command) => setCode(await recipesSaveCommand(io, file, cmd.optsWithGlobals())));

  recipes
    .command('rm')
    .alias('remove')
    .description('delete one or more saved recipes')
    .argument('<recipes...>', 'recipe names in the recipes directory or paths to recipe files')
    .option('-f, --force', 'skip confirmation prompt')
    .option('-y, --yes', 'skip confirmation prompt')
    .option('--json', 'print deleted recipes as JSON')
    .action(async (refs: string[], opts: { force?: boolean; yes?: boolean; json?: boolean }, cmd: Command) =>
      setCode(
        await recipesRmCommand(io, refs, {
          ...opts,
          json: Boolean(opts.json || cmd.parent?.opts().json),
        }),
      ),
    );

  llmOptions(humanizeOptions(pdfOption(proxyOptions(program.command('freeze')))), 'fail agent steps without calling a language model')
    .description('freeze agent steps into deterministic steps (or --refreeze / --unfreeze them)')
    .argument('<recipe>', 'recipe name in the recipes directory, or a path to a recipe file')
    .option('--step <flow:index>', 'agent step to process, 0-based within the flow (repeatable)', collect, [])
    .option('--all', 'process all eligible agent steps')
    .option('--refreeze', 're-run disabled agent step(s) and replace their generated steps')
    .option('--unfreeze', 're-enable disabled agent step(s) and remove their generated steps (no browser needed)')
    .option('--var <name=value>', 'template variable (repeatable)', collect, [])
    .option('--var-file <name=path>', 'variable value from a file, one trailing newline removed (repeatable)', collect, [])
    .option('--var-command <name=cmd>', 'variable value from the trimmed output of /bin/sh -c <cmd> (repeatable)', collect, [])
    .addOption(new Option('--submit <mode>', 'what an agent step does before submitting a form').choices([...AGENT_SUBMIT]))
    .option('--profile <name>', 'browser profile name (default: resolved from recipe and config)')
    .addOption(new Option('--timeout <ms>', 'navigation timeout').argParser(positiveInt).default(30_000))
    .addOption(new Option('--lock-timeout <ms>', 'how long to wait for a busy profile').argParser(positiveInt).default(30_000))
    .addOption(new Option('--guard-timeout <ms>', 'longest total wait for guards').argParser(positiveInt))
    .option('--no-guards', 'turn off guard detection')
    .option('--notify', 'send desktop notifications on guards')
    .option('--no-notify', 'turn off desktop notifications')
    .option('--force', 'stop the daemon browser on the profile, and its jobs, without asking')
    .action(async (recipe: string, opts: FreezeCommandOptions) => setCode(await freezeCommand(io, recipe, opts)));

  llmOptions(humanizeOptions(pdfOption(proxyOptions(program.command('bench')))), 'never ask the language model to locate a field')
    .description('run a playground recipe on every playground tier and report which rung resolved each field')
    .argument('<recipe>', 'recipe with a {port} variable, e.g. the playground-catalog fixture')
    .option('--tiers <range>', 'tiers to run, e.g. 0-4, 3, or 0,3-4', '0-4')
    .addOption(new Option('--seed <n>', 'playground seed').argParser(seedInt).default(1))
    .option('--json', 'print the results as JSON')
    .option('--profile <name>', 'browser profile name (default: resolved from recipe and config)')
    .addOption(new Option('--timeout <ms>', 'navigation timeout').argParser(positiveInt).default(30_000))
    .addOption(new Option('--lock-timeout <ms>', 'how long to wait for a busy profile').argParser(positiveInt).default(30_000))
    .option('--force', 'stop the daemon browser on the profile, and its jobs, without asking')
    .addHelpText(
      'after',
      `
Starts the playground on a free port, fills the recipe's {port} (and {tier}
and {seed}, when the recipe has them) and runs it once per tier without
writing anything back. Rungs: candidate, fuzzy, model, user, unresolved.
Exits 0 whatever healed, 1 when a run broke. Needs a development checkout.`,
    )
    .action(async (recipe: string, opts: BenchCommandOptions) => setCode(await benchCommand(io, recipe, opts)));

  program
    .command('browser')
    .description('fire the browser.show or browser.hide hooks for the browser running on a profile')
    .addArgument(new Argument('<action>', 'show or hide').choices(['show', 'hide']))
    .option('--profile <name>', 'browser profile name (default: profiles.default from the config, else default)')
    .addHelpText(
      'after',
      `
Finds the running browser of the profile and runs the configured hooks for
browser.show or browser.hide with WEBSCOOP_BROWSER_PID set, for example to
bring a hidden browser back from a key binding. Exits 1 when no browser runs
on the profile.`,
    )
    .action(async (action: 'show' | 'hide', opts: BrowserCommandOptions) => setCode(await browserCommand(io, action, opts)));

  const daemon = program
    .command('daemon')
    .description('show or stop the background daemon that runs run and test jobs')
    .addHelpText(
      'after',
      `
status prints whether a daemon runs, its pid and version, and per browser the
profile, the browser process id, the running and queued runs, and the run
holding attention; it exits 0 either way. stop makes the daemon refuse new
jobs, waits for the others (or cancels them with --force), closes every
browser, and exits.`,
    );
  daemon
    .command('status')
    .description('print whether a daemon runs, and its browsers and jobs')
    .option('--json', 'print JSON')
    .action(async (opts: { json?: boolean }) => setCode(await daemonStatusCommand(io, opts)));
  daemon
    .command('stop')
    .description('stop the daemon after its jobs end, closing every browser')
    .option('--force', 'cancel running and queued jobs instead of waiting for them')
    .action(async (opts: { force?: boolean }) => setCode(await daemonStopCommand(io, opts)));
  daemon
    .command('serve', { hidden: true })
    .description('run the daemon in the foreground; started by run and test')
    .action(async () => {
      if (!io.serveDaemon) throw new CliError('cannot serve a daemon here');
      setCode(await io.serveDaemon());
    });

  const cooldown = program
    .command('cooldown')
    .description('list or clear recipes kept off their site after a login wall or bot check')
    .addHelpText(
      'after',
      `
A recipe goes cold when a run ends on a login wall or bot check nobody
cleared. While cold, run and test refuse it with exit 2 and make no request;
--ignore-cooldown runs it anyway. list prints the cold recipes; clear warms
one up (or every one with --all) and closes its cold tab. Neither starts the
daemon.`,
    );
  cooldown
    .command('list')
    .description('print the cold recipes: guard kind, page, URL, warm-up time, and streak')
    .option('--json', 'print JSON')
    .action(async (opts: { json?: boolean }) => setCode(await cooldownListCommand(io, opts)));
  cooldown
    .command('clear')
    .description('warm a cold recipe up now, closing its cold tab')
    .argument('[recipe]', 'the recipe to warm up')
    .option('--all', 'warm every cold recipe up')
    .action(async (recipe: string | undefined, opts: { all?: boolean }) => setCode(await cooldownClearCommand(io, recipe, opts)));

  program
    .command('attention')
    .description('answer the run waiting for you in the browser: continue re-checks its guard now, abort ends it')
    .addArgument(new Argument('<action>', 'continue or abort').choices(['continue', 'abort']))
    .argument('[run-id]', 'the run to answer (default: the only run holding attention)')
    .addHelpText('after', '\nExits 1 listing the run ids when none or several runs hold attention and no run id is given.')
    .action(async (action: 'continue' | 'abort', runId: string | undefined) => setCode(await attentionCommand(io, action, runId)));

  const tab = program
    .command('tab')
    .description('interactively control browser tabs and popups through the daemon');

  humanizeOptions(visualOptions(tab.command('open')))
    .description('open a new interactive tab in a shared profile browser')
    .argument('[url]', 'initial URL to navigate to')
    .option('--label <name>', 'memorable label for the tab')
    .option('--profile <name>', 'browser profile name')
    .option('--timeout <ms>', 'navigation timeout in ms', positiveInt)
    .option('--json', 'print JSON output')
    .action(async (url: string | undefined, opts: TabOpenOptions) => setCode(await tabOpenCommand(io, url, opts)));

  tab
    .command('list')
    .description('list all active interactive tabs and popups')
    .option('--profile <name>', 'filter by profile name')
    .option('--json', 'print JSON output')
    .action(async (opts: TabCommonOptions) => setCode(await tabsCommand(io, opts)));

  tab
    .command('goto')
    .description('navigate a tab to a new URL')
    .argument('<tabId>', 'identifier of the tab')
    .argument('<url>', 'destination URL')
    .option('--timeout <ms>', 'navigation timeout in ms', positiveInt)
    .option('--json', 'print JSON output')
    .action(async (tabId: string, url: string, opts: TabActionOptions) => setCode(await tabGotoCommand(io, tabId, url, opts)));

  tab
    .command('back')
    .description('navigate a tab back in its document history')
    .argument('<tabId>', 'identifier of the tab')
    .option('--timeout <ms>', 'settle timeout in ms', positiveInt)
    .option('--json', 'print JSON output')
    .action(async (tabId: string, opts: TabActionOptions) => setCode(await tabBackCommand(io, tabId, opts)));

  tab
    .command('outline')
    .description('produce an accessible DOM outline with [e<n>] element references')
    .argument('<tabId>', 'identifier of the tab')
    .option('-i, --interactive', 'include only interactive elements')
    .option('-s, --scope <selector>', 'scope outline to a CSS selector subtree')
    .option('-d, --depth <n>', 'limit nesting depth', positiveInt)
    .option('--budget <tokens>', 'token budget for the outline', positiveInt)
    .option('--json', 'print JSON output')
    .action(async (tabId: string, opts: TabOutlineOptions) => setCode(await tabOutlineCommand(io, tabId, opts)));

  tab
    .command('find')
    .description('search cached outline lines case-insensitively')
    .argument('<tabId>', 'identifier of the tab')
    .argument('<text>', 'text to search for')
    .option('--json', 'print JSON output')
    .action(async (tabId: string, text: string, opts: TabCommonOptions) => setCode(await tabFindCommand(io, tabId, text, opts)));

  tab
    .command('html')
    .description('print outer HTML of target element')
    .argument('<tabId>', 'identifier of the tab')
    .argument('<target>', 'element ref (e<n>) or selector')
    .option('--json', 'print JSON output')
    .action(async (tabId: string, target: string, opts: TabCommonOptions) => setCode(await tabHtmlCommand(io, tabId, target, opts)));

  visualOptions(tab.command('click'))
    .description('click an element in the tab')
    .argument('<tabId>', 'identifier of the tab')
    .argument('<target>', 'element ref (e<n>) or selector')
    .option('--timeout <ms>', 'settle timeout in ms', positiveInt)
    .option('--json', 'print JSON output')
    .action(async (tabId: string, target: string, opts: TabActionOptions) => setCode(await tabClickCommand(io, tabId, target, opts)));

  visualOptions(tab.command('fill'))
    .description('fill form controls or select options in the tab')
    .argument('<tabId>', 'identifier of the tab')
    .argument('<target>', 'element ref (e<n>) or selector')
    .argument('<value>', 'value to fill')
    .option('--timeout <ms>', 'settle timeout in ms', positiveInt)
    .option('--json', 'print JSON output')
    .action(async (tabId: string, target: string, value: string, opts: TabActionOptions) => setCode(await tabFillCommand(io, tabId, target, value, opts)));

  visualOptions(tab.command('press'))
    .description('press a key on an element or the document')
    .argument('<tabId>', 'identifier of the tab')
    .argument('<key>', 'key to press (e.g. Enter, Escape, Tab)')
    .argument('[target]', 'optional element ref or selector')
    .option('--timeout <ms>', 'settle timeout in ms', positiveInt)
    .option('--json', 'print JSON output')
    .action(async (tabId: string, key: string, target: string | undefined, opts: TabActionOptions) => setCode(await tabPressCommand(io, tabId, key, target, opts)));

  tab
    .command('scroll')
    .description('scroll the tab viewport')
    .argument('<tabId>', 'identifier of the tab')
    .addArgument(new Argument('<direction>', 'scroll direction').choices(['down', 'up', 'bottom']))
    .option('--timeout <ms>', 'settle timeout in ms', positiveInt)
    .option('--json', 'print JSON output')
    .action(async (tabId: string, direction: string, opts: TabActionOptions) => setCode(await tabScrollCommand(io, tabId, direction, opts)));

  tab
    .command('eval')
    .description('evaluate JavaScript in the tab main world')
    .argument('<tabId>', 'identifier of the tab')
    .argument('<expression>', 'expression or script to evaluate')
    .option('--json', 'print JSON output')
    .action(async (tabId: string, expression: string, opts: TabCommonOptions) => setCode(await tabEvalCommand(io, tabId, expression, opts)));

  visualOptions(tab.command('download'))
    .description('trigger and save a download directly to destination path')
    .argument('<tabId>', 'identifier of the tab')
    .argument('[target]', 'element ref or selector to click for download')
    .requiredOption('--out <path>', 'destination file path (relative to current directory)')
    .option('--url <url>', 'direct download URL instead of clicking')
    .option('--timeout <ms>', 'download timeout in ms', positiveInt)
    .option('--json', 'print JSON output')
    .action(async (tabId: string, target: string | undefined, opts: TabDownloadOptions) => setCode(await tabDownloadCommand(io, tabId, target, opts)));

  tab
    .command('attend')
    .description('request user attention on an interactive tab')
    .argument('<tabId>', 'identifier of the tab')
    .option('--reason <reason>', 'reason message for attention')
    .option('--timeout <ms>', 'attention timeout in ms', positiveInt)
    .option('--json', 'print JSON output')
    .action(async (tabId: string, opts: TabAttendOptions) => setCode(await tabAttendCommand(io, tabId, opts)));

  tab
    .command('get')
    .description('get text, attribute, or value of target element')
    .argument('<mode>', 'what to get: text, attr, or value')
    .argument('<tabId>', 'identifier or label of the tab')
    .argument('<target>', 'element ref (e<n>) or selector')
    .argument('[attr]', 'attribute name when mode is attr')
    .option('--json', 'print JSON output')
    .action(async (mode: string, tabId: string, target: string, attr: string | undefined, opts: TabGetOptions) =>
      setCode(await tabGetCommand(io, mode, tabId, target, attr, opts)),
    );

  visualOptions(tab.command('batch'))
    .description('execute a sequence of tab commands under a single tab lock')
    .argument('<tabId>', 'identifier or label of the tab')
    .argument('<actions...>', 'action commands to execute sequentially')
    .option('--timeout <ms>', 'action timeout in ms', positiveInt)
    .option('--json', 'print JSON output')
    .action(async (tabId: string, actions: string[], opts: TabBatchOptions) =>
      setCode(await tabBatchCommand(io, tabId, actions, opts)),
    );

  tab
    .command('wait')
    .description('wait for milliseconds, text, or a URL pattern')
    .argument('<tabId>', 'identifier or label of the tab')
    .argument('[ms]', 'milliseconds to sleep')
    .option('--text <string>', 'wait for text to appear on page')
    .option('--url <pattern>', 'wait for URL to match pattern')
    .option('--timeout <ms>', 'wait timeout in ms', positiveInt)
    .option('--json', 'print JSON output')
    .action(async (tabId: string, ms: string | undefined, opts: TabWaitOptions) =>
      setCode(await tabWaitCommand(io, tabId, ms, opts)),
    );

  tab
    .command('route')
    .description('intercept and abort network requests matching pattern')
    .argument('<tabId>', 'identifier or label of the tab')
    .argument('<pattern>', 'URL pattern or glob to intercept')
    .option('--abort', 'abort matching requests (default: true)')
    .option('--json', 'print JSON output')
    .action(async (tabId: string, pattern: string, opts: TabRouteOptions) =>
      setCode(await tabRouteCommand(io, tabId, pattern, opts)),
    );

  tab
    .command('unroute')
    .description('remove route interception on tab')
    .argument('<tabId>', 'identifier or label of the tab')
    .argument('[pattern]', 'URL pattern to remove, or omit to remove all')
    .option('--json', 'print JSON output')
    .action(async (tabId: string, pattern: string | undefined, opts: TabUnrouteOptions) =>
      setCode(await tabUnrouteCommand(io, tabId, pattern, opts)),
    );

  tab
    .command('close')
    .description('close an interactive tab and its popups')
    .argument('[tabId]', 'identifier of the tab to close')
    .option('--all', 'close all interactive tabs')
    .option('--profile <name>', 'filter by profile name when closing all')
    .option('--json', 'print JSON output')
    .action(async (tabId: string | undefined, opts: TabCloseOptions) => setCode(await tabCloseCommand(io, tabId, opts)));

  program
    .command('tabs')
    .description('list all active interactive tabs and popups across profiles')
    .option('--profile <name>', 'filter by profile name')
    .option('--json', 'print JSON output')
    .action(async (opts: TabCommonOptions) => setCode(await tabsCommand(io, opts)));

  program
    .command('native-host [args...]')
    .description('bridge browser extension native messaging to the daemon')
    .option('--print-manifest <browser>', 'print native messaging host manifest JSON (firefox, chrome, chromium, brave)')
    .option('--extension-id <id>', 'override extension id in printed manifest')
    .option('--binary <path>', 'absolute path to webscoop-native-host in printed manifest')
    .action(async (_args: string[], opts: NativeHostOptions) => setCode(await nativeHostCommand(io, opts)));

  program
    .command('doctor')
    .description('check paths, display, browser, proxy, profiles, hooks, and LLM configuration')
    .action(async () => setCode(await doctorCommand(io)));

  return program;
}

/** Run the CLI with the given arguments (without the node and script entries). Returns the exit code. */
export async function main(args: readonly string[], io: CliIo): Promise<Code> {
  let code: Code = ExitCode.Ok;
  const program = buildProgram(io, (c) => (code = c));
  try {
    await program.parseAsync(args, { from: 'user' });
    return code;
  } catch (error) {
    if (error instanceof CommanderError) {
      return error.exitCode === 0 ? ExitCode.Ok : ExitCode.Error;
    }
    return reportError(io, error);
  }
}

/** The controlling terminal, opened for the attention prompt when standard error is one. */
function openTty(): TtyPort | null {
  if (!process.stderr.isTTY) return null;
  let input: ReadStream;
  let output: WriteStream;
  try {
    input = new ReadStream(openSync('/dev/tty', 'r'));
    output = new WriteStream(openSync('/dev/tty', 'w'));
  } catch {
    return null;
  }
  const rl = createInterface({ input, terminal: false });
  return {
    write: (text) => void output.write(text),
    onLine(cb) {
      rl.on('line', cb);
      return () => void rl.off('line', cb);
    },
    close() {
      rl.close();
      input.destroy();
      output.destroy();
    },
  };
}

/** The real world: process streams, environment, Playwright. */
export function defaultIo(): CliIo {
  const programPath = resolve(process.argv[1] ?? 'webscoop');
  const socket = () => socketPath(process.env, process.getuid?.() ?? 0);
  const logPath = () => daemonLogPath(process.env, homedir());
  return {
    stdout: process.stdout,
    stderr: process.stderr,
    env: process.env,
    cwd: process.cwd(),
    homedir: homedir(),
    async createBrowser(_config, _env, browser) {
      const { PlaywrightBrowser } = await import('@webscoop/browser');
      return new PlaywrightBrowser({ driver: browser.driver, ...(browser.executablePath ? { executablePath: browser.executablePath } : {}) });
    },
    async chromium(config, env) {
      const { expectedChromiumPath } = await import('@webscoop/browser');
      const choice = await resolveBrowser(config, env, { expectedPath: expectedChromiumPath });
      if (!choice.path) return { ...choice, installed: false, error: 'not found' };
      const probe = await probeVersion(choice.path);
      return { ...choice, installed: probe.version !== undefined, ...probe };
    },
    onInterrupt(handler) {
      process.on('SIGINT', handler);
      return () => process.off('SIGINT', handler);
    },
    async prompt(question) {
      if (!process.stdin.readable) return null;
      const { createInterface } = await import('node:readline/promises');
      const rl = createInterface({ input: process.stdin, output: process.stderr, terminal: process.stdin.isTTY });
      const closed = new Promise<null>((resolve) => rl.once('close', () => resolve(null)));
      try {
        return await Promise.race([rl.question(question), closed]);
      } finally {
        rl.close();
      }
    },
    recorderBundle: loadRecorderBundle,
    createNotify: (env, stderr) => new NotifySend({ stderr: stderr ?? process.stderr, env }),
    findBrowserPid: (profileDir, deadlineMs) => findBrowserPid(profileDir, { deadlineMs }),
    terminal: Boolean(process.stdin.isTTY && process.stderr.isTTY),
    tty: openTty,
    async launchBrowser(_config, _env, browser, profileDir, opts) {
      const { SharedBrowser } = await import('@webscoop/browser');
      return SharedBrowser.launch({ driver: browser.driver, ...(browser.executablePath ? { executablePath: browser.executablePath } : {}) }, profileDir, opts);
    },
    daemon: {
      programPath,
      connect: () => connectSocket(socket()),
      spawn: async () => spawnDaemon(programPath, process.env, logPath()),
    },
    async serveDaemon() {
      await serveDaemon({ socketPath: socket(), logPath: logPath(), base: defaultIo(), version: VERSION, programPath });
      return ExitCode.Ok;
    },
  };
}
