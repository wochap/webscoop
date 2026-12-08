# browser-daemon Specification

## Purpose

Lets many `webscoop run` and `webscoop test` invocations share one warm, headed browser per profile, running concurrently or queued, while at most one run per browser asks the user for help at a time.

## Requirements

### Requirement: Daemon lifecycle
`run` and `test` SHALL execute their recipe in a background daemon. When no daemon answers on the socket, the command (including `webscoop native-host` when bridging an extension tab) SHALL start one detached from its terminal and connect to it. At most one daemon SHALL serve a socket; when two commands start one at the same moment, one daemon SHALL remain and both commands SHALL use it. The socket SHALL be `$WEBSCOOP_HOME/run/daemon.sock` when `WEBSCOOP_HOME` is set, else `$XDG_RUNTIME_DIR/webscoop/daemon.sock`, else `/tmp/webscoop-<uid>/daemon.sock`, and SHALL be accessible only by the user. The daemon SHALL write its log to `daemon.log` in the webscoop state directory. The daemon SHALL exit when it has no browser open, no job, and no attached extension tab session.

#### Scenario: First run starts the daemon
- **WHEN** no daemon runs and `webscoop run shop` is executed
- **THEN** a daemon starts, runs the recipe, the command exits with the run's exit code, and the daemon keeps running

#### Scenario: Daemon exits when idle
- **WHEN** `daemon.idleMs` is 60000, no extension tabs are attached, and the last job on the last browser ended 60 seconds ago
- **THEN** that browser closes and the daemon exits

#### Scenario: Attached extension tab keeps daemon alive without a Playwright browser
- **WHEN** no Playwright browser is open and an extension tab session is pending claim or active
- **THEN** the daemon remains running until the extension tab session disconnects or expires

#### Scenario: Racing starts
- **WHEN** two `webscoop run` commands start at the same moment with no daemon running
- **THEN** exactly one daemon process remains and both runs complete

### Requirement: Browsers per profile
The daemon SHALL keep at most one browser per profile directory, launched on the first job or interactive tab for that profile, with the profile lock held for as long as the browser is open. Each job SHALL run in its own new tab of that browser and SHALL close its tab, and any popup opened from it, when it ends, except a tab kept as a cold tab as defined by the cooldown capability. Interactive tabs opened by an agent SHALL remain open until explicitly closed, the daemon stops, or their idle timeout expires. A browser SHALL close after it has had no job, no cold tab, and no interactive tab for `daemon.idleMs` milliseconds (config, default 600000; 0 closes it as soon as its last job ends, its last cold tab closes, and its last interactive tab closes). Cold tabs and interactive tabs SHALL NOT count toward `daemon.concurrency`, SHALL NOT hold attention while idle, and SHALL NOT keep a job that needs other launch settings waiting. When a browser closes for a relaunch, an exclusive command, or `daemon stop`, its cold tabs and interactive tabs SHALL close and their recipes SHALL stay cold. The launch settings of a browser are its driver, channel, binary, proxy, timezone, locale, PDF mode, and extra arguments. A job whose launch settings differ from those of its profile's open browser SHALL wait until that browser has no job, then the browser SHALL be closed and relaunched with the job's settings.

#### Scenario: Warm browser reused
- **WHEN** `webscoop run shop` ends and `webscoop run shop --var page=2` starts 10 seconds later
- **THEN** the second run opens a tab in the same browser process and does not launch a new one

#### Scenario: Different profiles run apart
- **WHEN** a job on profile `default` and a job on profile `work` run at the same time
- **THEN** two browser processes are open, one per profile

#### Scenario: Different proxy waits for a relaunch
- **WHEN** a job with proxy `socks5://a:1080` is running on profile `default` and a job on `default` with no proxy is submitted
- **THEN** the second job starts after the first ends, in a relaunched browser without the proxy

#### Scenario: Different PDF mode waits for a relaunch
- **WHEN** a job in PDF mode `download` is running on profile `default` and a job on `default` with `--pdf view` is submitted
- **THEN** the second job starts after the first ends, in a relaunched browser whose profile preference is false

#### Scenario: Default idle time
- **WHEN** the config sets no `daemon.idleMs` and the last job on a browser ended 5 minutes ago
- **THEN** the browser is still open

#### Scenario: Cold tab keeps the browser open
- **WHEN** `daemon.idleMs` is 0 and the only job on a browser ends by making its recipe cold for 60 seconds
- **THEN** the browser stays open until the cold tab closes, then closes

#### Scenario: Cold tab does not use a slot
- **WHEN** `daemon.concurrency.total` is 1, recipe `shop` has a cold tab, and `webscoop run news` is submitted
- **THEN** `news` starts at once in a new tab

#### Scenario: Relaunch closes cold tabs
- **WHEN** recipe `shop` has a cold tab on profile `default` and a job on `default` with another proxy is submitted
- **THEN** the browser relaunches, the cold tab is gone, and `shop` is still cold

#### Scenario: Interactive tab keeps browser open
- **WHEN** an interactive tab is opened on profile `default` and no jobs are running
- **THEN** the browser stays open and holds the profile lock until the interactive tab is closed

#### Scenario: Interactive tab does not block recipe jobs
- **WHEN** `daemon.concurrency.total` is 1 and an interactive tab is open on profile `default`
- **THEN** a submitted recipe job on `default` starts immediately in a new tab

### Requirement: Scheduling
Each browser SHALL run at most `daemon.concurrency.total` jobs at once (config, default 1). When `daemon.concurrency.recipes` names a job's recipe, that browser SHALL run at most that many jobs of the recipe at once; otherwise, when `daemon.concurrency.perRecipe` is set, at most `perRecipe` jobs of the recipe; otherwise the recipe SHALL have no cap of its own. When `daemon.concurrency.hosts` is set, each key SHALL be a lowercase domain or host pattern mapped to a positive integer cap; a job's target host (from `--url` when provided, else the recipe URL) SHALL match a key when the host equals the key or ends with `.<key>`, using the most specific matching key when several match, and that browser SHALL run at most that many jobs matching that key at once. `daemon.concurrency` SHALL be an object; a number SHALL fail config validation. Jobs waiting for a browser SHALL start in submission order, except that a job whose recipe or host is at its cap SHALL NOT keep later jobs of other recipes and hosts from starting: whenever a browser can start a job, it SHALL start the oldest waiting job whose recipe and host are both under their caps. Jobs of one recipe SHALL start in submission order. A waiting job that needs other launch settings than the open browser SHALL keep every later job waiting until it starts. `run` and `test` SHALL accept `--queue-timeout <ms>`: when the job has not started within that time it SHALL be removed from the queue and the command SHALL exit 1 with a message naming the profile and the number of jobs ahead. Without `--queue-timeout` a job SHALL wait until it starts. While a job waits, the command SHALL print one stderr line saying it is queued and how many jobs are ahead, unless `--quiet` is given; jobs ahead SHALL count the running jobs and the older waiting jobs of that browser.

#### Scenario: Default queue
- **WHEN** `daemon.concurrency` is `{}` and three runs on profile `default` are submitted at once
- **THEN** they run one after another in submission order, in one browser

#### Scenario: Parallel runs of one recipe
- **WHEN** `daemon.concurrency` is `{ "total": 3 }` and `webscoop run bing --var query=cat`, `--var query=dog`, and `--var query=fox` are started at once
- **THEN** the three runs extract at the same time in three tabs and each prints only its own rows

#### Scenario: Different recipes in parallel, one per recipe
- **WHEN** `daemon.concurrency` is `{ "total": 3, "perRecipe": 1 }` and two `google` runs, one `bing` run, and one `duckduckgo` run are submitted in that order on profile `default`
- **THEN** the first `google` run, the `bing` run, and the `duckduckgo` run run at the same time in three tabs, and the second `google` run starts when the first `google` run ends

#### Scenario: Recipe override
- **WHEN** `daemon.concurrency` is `{ "total": 4, "perRecipe": 1, "recipes": { "bing": 2 } }` and three `bing` runs are submitted at once
- **THEN** two `bing` runs run at the same time and the third starts when one of them ends

#### Scenario: Host cap across recipes and subdomains
- **WHEN** `daemon.concurrency` is `{ "total": 4, "perRecipe": 2, "hosts": { "aliexpress.com": 1 } }` and `aliexpress-search` (`es.aliexpress.com`), `aliexpress-item` (`www.aliexpress.com`), and `amazon-search` (`www.amazon.com`) are submitted at once on profile `default`
- **THEN** `aliexpress-search` and `amazon-search` run at the same time, and `aliexpress-item` waits until `aliexpress-search` ends

#### Scenario: Most specific host rule wins
- **WHEN** `daemon.concurrency` is `{ "total": 4, "hosts": { "aliexpress.com": 1, "es.aliexpress.com": 2 } }` and two jobs targeting `es.aliexpress.com` are submitted at once
- **THEN** both jobs run at the same time under the `es.aliexpress.com` cap of 2

#### Scenario: Host cap uses --url when provided
- **WHEN** `daemon.concurrency` is `{ "total": 4, "hosts": { "amazon.com": 1 } }` and two runs on profile `default` target `https://www.amazon.com/dp/B001` and `https://www.amazon.com/dp/B002` via `--url`
- **THEN** they run one at a time in submission order

#### Scenario: Total still caps
- **WHEN** `daemon.concurrency` is `{ "total": 2, "perRecipe": 1 }` and one `google`, one `bing`, and one `duckduckgo` run are submitted in that order
- **THEN** the `google` and `bing` runs run at the same time and the `duckduckgo` run starts when one of them ends

#### Scenario: Number form rejected
- **WHEN** the config sets `"daemon": { "concurrency": 3 }` and `webscoop run shop` is executed
- **THEN** the command exits 1 with a config error naming `daemon.concurrency`

#### Scenario: Queue timeout
- **WHEN** one job is running on profile `default`, `daemon.concurrency` is `{}`, and `webscoop run shop --queue-timeout 1000` is started and the running job lasts longer than 1 second
- **THEN** the command exits 1 with a message naming `default` and 1 job ahead

### Requirement: Lock wait is reported
A daemon job waiting for its profile's lock SHALL keep waiting until the lock is free. Once it has waited more than 3 seconds it SHALL print once to its stderr that the profile is locked, naming the profile and the holding pid (or `unknown`), even with `--quiet`.

#### Scenario: Quiet run blocked by a lock
- **WHEN** `webscoop run shop --quiet` is submitted while another live process holds the lock of `shop`'s profile
- **THEN** after about 3 seconds stderr names the profile and the holding pid and says the job is waiting, and the run proceeds when the lock is released

#### Scenario: Short wait stays silent
- **WHEN** the lock is released within 3 seconds
- **THEN** nothing about the lock is printed under `--quiet`

### Requirement: Jobs behave like local runs
A job SHALL produce the same rows, stdout, `--out` files, stderr log lines, and exit code as a run without a daemon. A job SHALL use the environment, working directory, config, and recipe files of the command that submitted it, read when the job is submitted. Interrupting the command (SIGINT) or losing its connection SHALL cancel its job, close its tab, and leave other jobs running; the command SHALL exit 1. Recipe write-backs from jobs SHALL be applied one at a time per recipe file.

#### Scenario: Ctrl+C cancels only one job
- **WHEN** two jobs run in one browser and the user presses Ctrl+C in the terminal of the first
- **THEN** the first command exits 1, its tab closes, and the second job continues

#### Scenario: Per-job environment
- **WHEN** a daemon was started from a shell without `WEBSCOOP_LLM_KEY` and a later run is started from a shell that has it
- **THEN** that run's model rung uses the key from its own shell

### Requirement: Version handshake
A command SHALL send its webscoop version and program path when it connects. When they differ from the daemon's, the daemon SHALL refuse new jobs, finish its running and queued jobs, and exit; the command SHALL wait for it to exit, start a new daemon, and submit its job there.

#### Scenario: Upgrade while warm
- **WHEN** webscoop is rebuilt to a new version while a daemon from the old version is idle, and `webscoop run shop` is executed
- **THEN** the old daemon exits and the run is served by a new daemon of the new version

### Requirement: Attention per browser
At most one job per browser SHALL hold the user's attention at a time. When a guard is raised, an `await-user` step starts, or an interactive run asks for a re-pick, the job SHALL wait for attention.
- **After waiting for a guard:** a job that had to wait SHALL, once it gets attention, reload its page, wait for it to settle, and re-check the guard. When the guard no longer matches, it SHALL release attention and continue without asking the user.
- **After waiting for an `await-user` step:** the job SHALL check the step's condition once without reloading, and continue without asking the user when it holds.
- **Otherwise** the job SHALL bring the window that needs the user to the front and emit `attention.needed`, and SHALL keep attention until `attention.resolved`.

While a job waits for attention, its command SHALL print one stderr line naming the run holding attention, unless `--quiet` is given.

#### Scenario: One solve frees the queue
- **WHEN** two runs of `bing` in one browser both hit a captcha, the first gets attention, and the user solves it
- **THEN** the second run reloads, finds no captcha, and continues without an `attention.needed` of its own

#### Scenario: Different site still asks
- **WHEN** a run of `bing` holds attention for a captcha and a run of `shop` in the same browser hits a login guard
- **THEN** the `shop` run gets attention after the `bing` attention resolves, re-checks, and, still blocked, emits `attention.needed`

#### Scenario: Shared login satisfies a waiting await-user
- **WHEN** two runs of `sunat` share a profile, both reach an `await-user` login step, and the user logs in for the first
- **THEN** the second run's condition already holds when it gets attention, and it continues without an `attention.needed` of its own

### Requirement: Answering attention
While a job holds attention it SHALL accept a continue signal, which re-checks the guard or the `await-user` condition at once, and an abort signal, which ends the run with failure reason `aborted`. The signals SHALL come from any of:
- the in-page banner defined by the guards capability;
- when the submitting command's standard error is a terminal, a prompt `Solved? [Y/n/a]` on the controlling terminal, for guards and for `await-user` steps: `Y` or Enter sends continue, `n` keeps waiting without prompting again, `a` sends abort; when a continue finds the guard or the condition still present, the command SHALL say so and prompt again;
- `webscoop attention continue [run-id]` and `webscoop attention abort [run-id]`, which act on the job with that run id, or on the only job holding attention when no id is given, and exit 1 listing the run ids when none or more than one job holds attention and no id is given.

When attention resolves by any path, a pending prompt SHALL be withdrawn. The prompt SHALL be shown even with `--quiet` and SHALL NOT be written to stdout.

#### Scenario: Terminal answer
- **WHEN** a run in a terminal holds attention for a captcha, the user solves it in the browser and presses Enter at `Solved? [Y/n/a]`
- **THEN** the guard is re-checked at once and the run continues

#### Scenario: Answer from a hook
- **WHEN** an `attention.needed` hook shows a notification whose action runs `webscoop attention continue`
- **THEN** the job holding attention re-checks its guard at once

#### Scenario: Pipe keeps the prompt off stdout
- **WHEN** `webscoop run shop | jq .` holds attention in a terminal
- **THEN** the prompt appears on the terminal and stdout carries only rows

#### Scenario: Terminal answer for await-user
- **WHEN** an `await-user` step waits, the user logs in, and presses Enter at `Solved? [Y/n/a]`
- **THEN** the condition is checked at once and the step completes

### Requirement: Exclusive commands
`record`, `edit`, and `bench` SHALL NOT use the daemon and SHALL take the profile lock themselves. When the daemon has a browser open on their profile, they SHALL, on a terminal, print the number of running and queued jobs on it and ask `Stop it? [y/N]`; `y` SHALL cancel those jobs, close that browser, and continue; any other answer SHALL exit 1 without changes. `--force` SHALL skip the question and stop the browser. Without a terminal and without `--force`, they SHALL exit 1 with a message naming the profile. Cancelled jobs SHALL end their commands with exit 1 and a message saying which command stopped them. Jobs submitted for that profile while an exclusive command holds the lock SHALL wait in the queue.

#### Scenario: Record over a busy profile
- **WHEN** 2 jobs run on profile `default` and the user starts `webscoop record https://example.com` on a terminal and answers `y`
- **THEN** both jobs are cancelled, their commands exit 1 naming `record`, the browser closes, and recording starts on `default`

#### Scenario: Unattended edit refuses
- **WHEN** a browser is open on profile `default` and `webscoop edit shop` runs without a terminal and without `--force`
- **THEN** it exits 1 naming `default`, and the jobs keep running

### Requirement: Daemon commands
`webscoop daemon status [--json]` SHALL print whether a daemon runs, its pid and version, and per browser the profile, the browser main process id, the running and queued run ids with their recipes, and the run holding attention; it SHALL exit 0 whether or not a daemon runs. `webscoop daemon stop` SHALL make the daemon refuse new jobs, wait for running and queued jobs to finish, close every browser, and exit; `--force` SHALL cancel the jobs instead of waiting.

#### Scenario: Status while busy
- **WHEN** one job runs and one is queued on profile `default` and `webscoop daemon status --json` is executed
- **THEN** it prints JSON listing the browser for `default` with one running and one queued run id

#### Scenario: Stop with force
- **WHEN** `webscoop daemon stop --force` is executed while jobs run
- **THEN** the jobs' commands exit 1, every browser closes, and the daemon exits

### Requirement: Submit confirmation signals
A job SHALL wait for attention for a submit confirmation as it does for an `await-user` step. The continue signal SHALL allow the submit, and the abort signal SHALL end the run with `aborted`. The signal sources are the banner, `webscoop attention continue|abort`, and the terminal prompt.

When the submitting command's standard error is a terminal, the prompt SHALL read `Allow submit <outline line>? [y/N/a]`:
- `y` SHALL send continue;
- `n` or Enter SHALL keep waiting without prompting again;
- `a` SHALL send abort.

The prompt SHALL be withdrawn when attention resolves by any path, and SHALL be shown even with `--quiet`.

#### Scenario: Enter does not approve
- **WHEN** a submit confirmation is pending and the user presses Enter at the prompt
- **THEN** the submit is not allowed and the job keeps waiting

#### Scenario: Allow from the command line
- **WHEN** a submit confirmation is pending and `webscoop attention continue` is run
- **THEN** the submit is allowed and the run continues

### Requirement: Interactive tab status reporting
The daemon status report SHALL include all active interactive tabs and their popups across open profile browsers, as well as any attached browser extension tab sessions (`unclaimed` or `active`). For each Playwright tab, the status report SHALL indicate its `tabId`, profile name, current URL, title, and whether it is a popup. For each attached extension tab, the status report SHALL indicate its public `tabId` (`ext_<n>`), browser family, permission mode, scope summary, claim state (`unclaimed` or `active`), current URL, and title, without exposing its `ws_...` capability token.

#### Scenario: Daemon status with active interactive tabs
- **WHEN** `webscoop daemon status` is executed while interactive tabs are open
- **THEN** the output lists each open interactive tab with its identifier, URL, and page title

#### Scenario: Daemon status with attached extension tab
- **WHEN** `webscoop daemon status --json` is executed while a Firefox tab is shared via the extension
- **THEN** the JSON output lists the attached extension tab with its `ext_<n>` identifier, mode, scope, URL, and title, and omits the `ws_...` token

