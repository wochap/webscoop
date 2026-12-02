# ai-skill Specification

## Purpose

Ships an agent skill that lets AI harnesses discover the user's webscoop recipes, choose the one that fits a request, run it, and report the result, without the user naming recipes or flags.

## Requirements

### Requirement: Skill file
The repository SHALL contain `skills/webscoop-use-recipe/SKILL.md`, a Markdown file with YAML frontmatter holding `name: webscoop-use-recipe` and a `description` that says the skill scrapes web data with the user's saved webscoop recipes and when to use it (the user asks for data from a site or a search that a recipe may cover, or names webscoop). The body SHALL instruct the agent to:
- run `webscoop recipes --json` (optionally filtered with repeatable `--tag <tag>` using OR semantics, or inspect available tags with `webscoop recipes tags --json`) and choose a recipe by its `tags`, `description`, its tables' descriptions and fields, its captures' names and descriptions, and its variables' descriptions, and, when no recipe fits, tell the user so instead of guessing, and suggest recording one with `webscoop record <url>` run by the user;
- pass each variable with `--var name=value`, supplying every variable without a default;
- run `webscoop run <recipe> --jsonl --quiet`, adding `--table <name>` when only one table is needed, and read one JSON row per stdout line, each with the table's fields plus `_page` and `_index`, and `_table` when the recipe has several tables and `--table` is not given;
- know that a capture is a table named after it whose rows are request URLs seen while the page loaded, each with `url`, `method`, `status`, `mime`, and `frame`, used for data such as video playlist URLs that are not on the page itself;
- know that a recipe may hold an `agent` step, listed by `recipes --json` as `agent: true`, which drives the page with a language model: such runs take longer, may cost model calls, and end with exit 3 when the model could not reach the goal, which is not a recipe repair case;
- know that a `downloads` table lists files a run saved, each with `file`, the absolute path, and that a download-only recipe prints only that table;
- interpret exit codes: 0 success; 1 an error to report with its stderr; 2 the browser needed the user (login or captcha) and nobody answered in time, so ask the user to handle the browser window and retry; 3 the page changed and a required field or capture was not found, so tell the user the recipe needs repair with `webscoop edit <recipe>`, unless the recipe has an `agent` step, in which case the model gave up on that page;
- know that runs may be started in parallel and are queued or shared by webscoop, and that a run may pause while the user answers a prompt in the browser;
- never edit recipe files and never run `record`, `edit`, or `daemon stop` itself.

#### Scenario: Frontmatter present
- **WHEN** the skill file is parsed
- **THEN** its frontmatter has `name` equal to `webscoop-use-recipe` and a non-empty `description`

#### Scenario: Agent finds a search recipe
- **WHEN** an agent with the skill is asked "search cats" and `webscoop recipes --json` lists `bing-search` with `tags: ["websearch"]`, described "Bing web search results for a query" with variable `query` described "search terms"
- **THEN** the skill's instructions lead to `webscoop run bing-search --var query=cats --jsonl --quiet`

#### Scenario: Agent discovers recipes by tag
- **WHEN** an agent with the skill wants to list recipes for a category such as `job-listing`
- **THEN** the skill documents filtering with `webscoop recipes --tag job-listing --json` and discovering tags with `webscoop recipes tags --json`

#### Scenario: Agent finds a video URL recipe
- **WHEN** an agent is asked for the stream URL of lesson 42 and `webscoop recipes --json` lists `lesson-video` with variable `id` and capture `videos` described "HLS playlist URL"
- **THEN** the skill's instructions lead to `webscoop run lesson-video --var id=42 --jsonl --quiet` and reading `url` from the `videos` row

#### Scenario: Agent finds a PDF recipe
- **WHEN** an agent is asked for the PDF behind a URL and `webscoop recipes --json` lists `grab-pdf` described "download the PDF a page offers" with variable `url` and `agent: true`
- **THEN** the skill's instructions lead to `webscoop run grab-pdf --var url=<url> --jsonl --quiet` and reading `file` from the `downloads` row

### Requirement: Skill stays in sync with the CLI
A test SHALL fail when the skill mentions a `webscoop` subcommand or a flag of `run` or `recipes` that the CLI does not define.

#### Scenario: Renamed flag
- **WHEN** `--jsonl` is renamed in the CLI but the skill still mentions `--jsonl`
- **THEN** the test suite fails and names `--jsonl`

### Requirement: Installed with the Nix package
The Nix package SHALL install the skill directories under `share/webscoop/skills/` so that both `skills/webscoop-use-recipe/SKILL.md` and `skills/webscoop-control-tab/SKILL.md` are present at `share/webscoop/skills/<skill-name>/SKILL.md` in the package output.

#### Scenario: Home-manager source path
- **WHEN** the Nix package is built
- **THEN** `$out/share/webscoop/skills/webscoop-use-recipe/SKILL.md` and `$out/share/webscoop/skills/webscoop-control-tab/SKILL.md` exist and match the repository files

### Requirement: Skill explains agent submit confirmations
The skill body SHALL tell the agent the following:
- An agent step may pause to ask a person to allow a form submit or a control such as Pay, Order, Delete, or Send.
- Exit 2 from such a recipe may mean that nobody answered the confirmation.
- `--submit stop` is a dry run that does not reach the goal.
- The skill SHALL NOT pass `--submit allow` unless the user asked for the submit to happen.

#### Scenario: Agent does not auto-approve
- **WHEN** an agent with the skill runs a recipe with an agent step that exits 2 after a submit confirmation timed out
- **THEN** the skill tells it to ask the user whether to allow the submit, and not to retry with `--submit allow` on its own

### Requirement: Interactive tab control skill file
The repository SHALL contain `skills/webscoop-control-tab/SKILL.md`, a Markdown file with YAML frontmatter holding `name: webscoop-control-tab` and a `description` explaining how to interactively drive browser tabs with webscoop commands (including user-shared Firefox/Chrome extension tabs via capability tokens). The body SHALL instruct the agent to:
- list active tabs with `webscoop tabs --json` and open new tabs with `webscoop tab open <url> [--label <name>] --json`;
- recognize user-provided `ws_...` capability tokens from the webscoop browser extension and pass `<token>` directly as the `<tab>` argument (for example, `webscoop tab outline ws_...`), knowing that `ext_<n>` entries with `requiresToken: true` in `webscoop tabs --json` cannot be controlled without asking the user for their `ws_...` token;
- respect extension tab capabilities: in `read-only` mode only inspection/wait commands (`outline`, `find`, `html`, `get`, `wait`) are allowed; when a `whitelist` or `blacklist` DOM scope is active, out-of-scope targets and `webscoop tab eval` are rejected (use `outline`, `find`, `get`, and `html` instead), and cross-origin navigation revokes the token;
- open multiple tabs in parallel to execute concurrent filtering or scraping across independent categories or queries, addressing tabs by id, label, or `ws_...` capability token;
- inspect page structure using `webscoop tab outline <tab>` with optional `-i` (interactive only) and `-s` (scope selector), referencing bracketed refs `e<n>`;
- perform interactions using `click`, `fill`, `press`, `scroll`, and `find`;
- extract element text, attributes, and input values directly via `webscoop tab get text|attr|value <tab> <target>`;
- batch sequential commands via `webscoop tab batch <tab> "<cmd1>" "<cmd2>"`;
- await text or URL milestones using `webscoop tab wait <tab> --text|--url`;
- block heavy ads or trackers with `webscoop tab route <tab> <pattern> --abort`;
- evaluate JavaScript in the tab document context via `webscoop tab eval <tab> "<expression>"` for structured data and table extraction when permitted;
- trigger direct file downloads with `webscoop tab download <tab> <target> --out <filepath>`;
- handle login challenges or captchas with `webscoop tab attend <tab>`;
- close daemon tabs (or disconnect extension capability tokens without closing the user's browser tab) with `webscoop tab close <tab>` upon completing a task.

#### Scenario: Tab control skill frontmatter
- **WHEN** `skills/webscoop-control-tab/SKILL.md` is parsed
- **THEN** its frontmatter has `name: webscoop-control-tab` and a non-empty `description`

#### Scenario: Tab control CLI validation
- **WHEN** the CLI test suite validates `skills/webscoop-control-tab/SKILL.md`
- **THEN** every `webscoop` command, subcommand, and option mentioned in the skill is defined by the CLI parser

#### Scenario: Extension capability token guidance present
- **WHEN** an agent reads `skills/webscoop-control-tab/SKILL.md`
- **THEN** the instructions explain how to use `ws_...` capability tokens, what `requiresToken: true` means in `webscoop tabs --json`, and why `eval` or mutating commands fail on `read-only` or scoped extension tabs

### Requirement: Recipe skill suggests tab control fallback
When `skills/webscoop-use-recipe/SKILL.md` instructs an agent on what to do when no saved recipe fits a request, it SHALL direct the agent to interactively inspect and drive the site using the `webscoop-control-tab` skill instead of giving up.

#### Scenario: Fallback instructions
- **WHEN** an agent reads `skills/webscoop-use-recipe/SKILL.md` and no recipe matches
- **THEN** the text suggests using `webscoop-control-tab` to interactively inspect and scrape the page

### Requirement: Recipe authoring skill file
The repository SHALL contain `skills/webscoop-author-recipe/SKILL.md` with YAML frontmatter holding `name: webscoop-author-recipe` and a non-empty `description`. Its body SHALL instruct agents to inspect pages with `webscoop tab`, consult `webscoop recipes schema`, author or edit recipes (including `tags`, `disabled`, `id`, and `generatedBy`), manage tags in bulk with `webscoop recipes tag`, validate with `webscoop recipes validate`, save with `webscoop recipes save`, and verify or freeze with `webscoop test`, `webscoop run`, and `webscoop freeze`.

#### Scenario: Authoring skill frontmatter
- **WHEN** `skills/webscoop-author-recipe/SKILL.md` is parsed
- **THEN** its frontmatter has `name` equal to `webscoop-author-recipe` and a non-empty `description`

#### Scenario: Authoring skill documents tags
- **WHEN** an agent reads `skills/webscoop-author-recipe/SKILL.md`
- **THEN** it explains how to set kebab-case `tags` in recipe JSON and how to add or remove tags via `webscoop recipes tag`

#### Scenario: Authoring skill packaged by Nix
- **WHEN** the Nix package is built
- **THEN** `$out/share/webscoop/skills/webscoop-author-recipe/SKILL.md` exists and matches the repository file

### Requirement: Authoring skill CLI validation
Every `webscoop` command, subcommand, and `--flag` mentioned in `skills/webscoop-author-recipe/SKILL.md` SHALL be defined by the CLI parser.

#### Scenario: Authoring skill CLI check passes
- **WHEN** the CLI test suite validates `skills/webscoop-author-recipe/SKILL.md`
- **THEN** zero unknown commands and zero unknown flags are reported

### Requirement: Recipe skill authoring handoff
`skills/webscoop-use-recipe/SKILL.md` SHALL remain read-only for normal recipe execution, and SHALL direct agents to `webscoop-author-recipe` when the user explicitly asks to create, edit, repair, or freeze a recipe.

#### Scenario: Use-recipe skill references author-recipe
- **WHEN** an agent reads `skills/webscoop-use-recipe/SKILL.md`
- **THEN** it instructs the agent to use `webscoop-author-recipe` for creating, editing, repairing, or freezing recipes rather than editing recipe files directly under `webscoop-use-recipe`
