---
name: webscoop-author-recipe
description: Author, edit, repair, and freeze webscoop recipes. Use when the user asks to create a new recipe, fix or update selectors and flows in an existing recipe, or freeze, refreeze, or unfreeze agent steps.
---

# Author a webscoop recipe

Use this skill when the user wants to create, edit, repair, or freeze a webscoop recipe. It combines live DOM inspection (`webscoop tab`), schema-driven JSON authoring (`webscoop recipes schema|validate|save`), verification (`webscoop test`, `webscoop run`), and agent-step freezing (`webscoop freeze`).

## 1. Check existing recipes and the live schema

List saved recipes to see existing names, file paths, variables, tables, and `agent` flags:

```sh
webscoop recipes --json
```

Print the live JSON Schema for `schemaVersion: 2` recipes whenever you need exact property names, step kinds, selector strategies, or enum values:

```sh
webscoop recipes schema
```

Never guess schema fields—consult `webscoop recipes schema` as the source of truth.

## 2. Inspect the live page with `webscoop tab`

Open the target URL in a daemon-managed tab and inspect its live DOM to find real item containers, field selectors, pagination controls, and interactive elements:

```sh
webscoop tab open <url> --json
webscoop tab outline <tabId> --json
webscoop tab find <tabId> <text> --json
webscoop tab html <tabId> <target> --json
webscoop tab eval <tabId> <expression> --json
```

Guidelines for choosing selectors:
- Prefer resilient strategies in order: `testid`, `id`, `aria`, `role`, `css`, `text`.
- Include multiple ranked selector candidates per target/field when available, each with `strategy`, `value`, and `stability` (`high`, `medium`, or `low`).
- For list tables, verify that the `item` container selector matches every row and that each `item`-scoped field resolves cleanly inside an item container.
- Close temporary tabs when done: `webscoop tab close <tabId>`.

## 3. Draft, edit, or repair the recipe JSON

When editing or repairing an existing recipe, read the file at the `path` returned by `webscoop recipes --json` so you preserve working selectors, fingerprints, and step metadata.

Key recipe rules:
- Set `"schemaVersion": 2` and a kebab-case `"name"`.
- Optionally set `"tags"` to a list of unique lowercase kebab-case strings (for example `["websearch"]` or `["job-listing"]`) to group recipes by purpose. You can also bulk-add or bulk-remove tags on saved recipes with `webscoop recipes tag <recipes...> --add <tag> --remove <tag> --json` (or target recipes by existing tag with `--tag <tag>`).
- Declare every `{var}` used in `url`, `fill` values, `download` values, or `agent` goals inside `vars`. Never put `secret: true` variables in `url` or give them a `default`.
- Declare either top-level `fields` (+ optional `item`) or `tables`, and reference every table in `sequence` via `{ "extract": "<table-name>" }` (or inside a `{ "paginate": { ..., "do": [...] } }` block).
- Put interactive steps in `flows` and invoke them in `sequence` via `{ "flow": "<flow-name>" }`.
- Step lifecycle fields:
  - `disabled: true` skips a step during replay without deleting it (for example, keeping a saved `agent` goal after freezing or temporarily disabling a broken step).
  - `id` gives a step a stable identifier within its flow.
  - `generatedBy` links deterministic steps compiled from a frozen `agent` step back to that source step's `id`.

## 4. Validate and save

Validate a draft file (or `-` for stdin) before saving:

```sh
webscoop recipes validate draft.json --json
```

If it exits `1`, inspect every `{ path, message }` entry in `errors`, fix the JSON, and re-run until it exits `0` with `{"ok":true,"name":"..."}`.

Save the validated recipe into the user's recipes directory (never hardcode XDG paths):

```sh
webscoop recipes save draft.json --json
```

You can also validate or save directly from stdin using `-`:

```sh
webscoop recipes validate - --json
webscoop recipes save - --json
```

`webscoop recipes save` writes canonical JSON to `<recipesDir>/<name>.json` and prints `{"name":"...","path":"..."}` on success; invalid recipes exit `1` without writing.

## 5. Verify on the live site

Run a first-page check without modifying the saved recipe:

```sh
webscoop test <recipe> --var name=value --json
```

Then run the recipe end-to-end and inspect the extracted rows:

```sh
webscoop run <recipe> --var name=value --jsonl --quiet
```

If `test` or `run` exits `3` (missing required field or capture), inspect the live page again with `webscoop tab`, update the selectors or flows, re-validate, and re-save.

## 6. Freeze, refreeze, or unfreeze `agent` steps

When a recipe uses `agent` steps, you can compile them into deterministic steps (faster, no LLM cost on replay). Freezing runs the agent step, disables it (`disabled: true`) with an `id`, and inserts deterministic steps tagged with `generatedBy`:

```sh
webscoop freeze <recipe> --all --var name=value
```

To target specific agent steps, pass `--step <flow:index>` (0-based within the flow, repeatable).

When the site changes and frozen steps break, re-run the saved `agent` step and replace its generated steps:

```sh
webscoop freeze <recipe> --refreeze --all --var name=value
```

To revert back to the live `agent` step and remove its generated steps (no browser needed):

```sh
webscoop freeze <recipe> --unfreeze --all
```

Always re-verify with `webscoop test <recipe>` after freezing or refreezing.

## Never

- Never write recipe files directly to disk by guessing storage paths; always save through `webscoop recipes save`.
- Never pass `--submit allow` unless the user explicitly requested it.
- Never run `webscoop record`, `webscoop edit`, or `webscoop daemon stop` yourself; these are interactive commands for the user.
