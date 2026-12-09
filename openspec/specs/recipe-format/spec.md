# recipe-format Specification

## Purpose

Defines the recipe document that describes how to scrape one site: where to go, what to extract, and how to recover when the page changes. Recipes are the source of truth that the recorder writes and the runner reads.

## Requirements

### Requirement: Recipe is a versioned JSON document
A recipe SHALL be a single JSON file with a top-level `schemaVersion` integer. The current version is 3. Loading a recipe with an unknown or missing `schemaVersion` SHALL fail with an error that names the file and the version found. Loading a version 1 or version 2 recipe SHALL fail with an error that names the file and says how to rewrite it to `schemaVersion: 3` (replacing `sequence` with top-level `steps` using `call`, `extract`, and `paginate` steps). A version 3 recipe that declares `sequence` or top-level `pagination` SHALL fail validation naming the key.

#### Scenario: Valid version loads
- **WHEN** a recipe file with `schemaVersion: 3` and otherwise valid content is loaded
- **THEN** loading succeeds and the recipe is available to the caller

#### Scenario: Unknown version is rejected
- **WHEN** a recipe file with `schemaVersion: 7` is loaded
- **THEN** loading fails with an error that includes the file path and the value 7

#### Scenario: Version 1 is rejected with guidance
- **WHEN** a recipe file with `schemaVersion: 1` and a `steps` list is loaded
- **THEN** loading fails with an error naming the file and explaining how to rewrite it for `schemaVersion: 3`

#### Scenario: Version 2 is rejected with guidance
- **WHEN** a recipe file with `schemaVersion: 2` and a `sequence` list is loaded
- **THEN** loading fails with an error naming the file and explaining how `sequence` blocks map to unified `steps`

### Requirement: Recipe identity and URL template
A recipe SHALL have a `name` (kebab-case, unique among the user's recipes) and a `url` template. The template SHALL support variables written as `{name}`. A variable's value SHALL be fully URL-encoded when it is substituted into the template: every character except `A-Z a-z 0-9 - _ . ! ~ * ' ( )` is percent-encoded. A variable declared `raw` SHALL be substituted into the template unchanged, with no encoding. In step values every variable SHALL be substituted unchanged, whether raw or not. `{+name}` SHALL NOT be a variable: like any other brace outside a `{name}` variable, it SHALL be a validation error. Every variable used in the template or in a step value SHALL be declared under `vars` with:
- a `name`
- a `type` of `string` or `path`
- an optional `secret` boolean (default false)
- an optional `raw` boolean (default false)
- an optional `default`

A template variable without a declaration SHALL be a validation error. A `secret` variable SHALL NOT have a `default`, and SHALL NOT be used in the template, as defined by the variables capability. A variable that sets `raw: true` SHALL NOT also set `secret: true` or `type: "path"`; such a declaration SHALL be a validation error naming the variable.

#### Scenario: Declared variables validate
- **WHEN** the url is `https://example.com/c/{category}?page={n}` and `vars` declares `category` and `n`
- **THEN** validation succeeds

#### Scenario: Undeclared variable is rejected
- **WHEN** the url is `https://example.com/c/{category}` and `vars` declares nothing
- **THEN** validation fails and the error names `category`

#### Scenario: Secret and path variables
- **WHEN** `vars` declares `pass` with `secret: true` and `video` with `type: "path"` and default `~/clips/demo.mp4`
- **THEN** validation succeeds

#### Scenario: Reserved variable keeps URL structure
- **WHEN** the url is `https://docs.google.com/presentation/d/{path}`, `path` is declared with `raw: true`, and its value is `ID/edit?usp=drive_link`
- **THEN** the opened URL is `https://docs.google.com/presentation/d/ID/edit?usp=drive_link`

#### Scenario: Raw variable keeps plus signs
- **WHEN** the url is `https://www.google.com/search?q={q}`, `q` is declared with `raw: true`, and its value is `a+sentence+with+plus`
- **THEN** the opened URL is `https://www.google.com/search?q=a+sentence+with+plus`

#### Scenario: Reserved variable still encodes spaces
- **WHEN** the url is `https://h.test/{p}`, `p` is declared with `raw: true`, and its value is `100%/a`
- **THEN** the URL handed to the browser is `https://h.test/100%/a`

#### Scenario: Plain variable encodes the slash
- **WHEN** the url is `https://h.test/d/{path}` and `path` is `ID/edit`
- **THEN** the opened URL is `https://h.test/d/ID%2Fedit`

#### Scenario: Reserved syntax is rejected
- **WHEN** the url is `https://h.test/d/{+path}`
- **THEN** validation fails with the unmatched brace error

#### Scenario: Secret in reserved form is rejected
- **WHEN** `vars` declares `token` with `secret: true` and `raw: true`
- **THEN** validation fails naming `token`

#### Scenario: Raw path is rejected
- **WHEN** `vars` declares `video` with `type: "path"` and `raw: true`
- **THEN** validation fails naming `video`

### Requirement: Tables
A recipe MAY declare `tables`: a non-empty list of tables, each with a `name` (kebab-case, unique within the recipe), an optional row source (`list` naming a top-level list OR an inline `item` block, not both), and a non-empty `fields` list. A table with `list` or `item` yields one row per matched container each time it is extracted; a table with neither (`Per extract` mode) yields one row per `extract` call. A recipe SHALL declare either `tables` or the top-level `item`/`list` and `fields` shorthand, not both. Within a table, a field `scope` of `item` SHALL require `list` or `item`, and at most one field per table MAY set `key: true`.

#### Scenario: Page table and list table
- **WHEN** a recipe declares a table `page` with a `heading` field and no `item`, and a table `products` with an `item` block matching 24 cards and a `title` field
- **THEN** validation succeeds, `page` yields 1 row per extract, and `products` yields 24 rows

#### Scenario: Shorthand still validates
- **WHEN** a recipe declares top level `item` and `fields` and no `tables`
- **THEN** validation succeeds and the recipe behaves as one table named `items`

#### Scenario: Both forms are rejected
- **WHEN** a recipe declares `tables` and a top level `fields`
- **THEN** validation fails and the error names both

#### Scenario: Duplicate table names are rejected
- **WHEN** two tables are both named `results`
- **THEN** validation fails and the error names `results`

#### Scenario: Item field in a table without item
- **WHEN** a table without `list` or `item` has a field with scope `item`
- **THEN** validation fails and the error names the table and the field

#### Scenario: Table referencing a named list validates
- **WHEN** a recipe declares a top-level list `companies` and a table `companies` with `list: "companies"` and an `item`-scoped field `name`
- **THEN** validation succeeds and extracting `companies` yields one row per matched container

#### Scenario: Table with both list and item is rejected
- **WHEN** a table declares both `list: "companies"` and an inline `item` block
- **THEN** validation fails naming the table

#### Scenario: Per-extract table inside a loop validates
- **WHEN** a table `variants` has neither `list` nor `item` and is extracted inside an `each $color` loop
- **THEN** validation succeeds and each `extract` call emits 1 row into `variants`

### Requirement: Item container
A table MAY declare an `item` block with `selectors` (a ranked list of selector candidates), an optional `within` list of selector candidates naming the list parent, and an optional `exclude` list of selectors. When `within` is present, containers SHALL be resolved inside the first element that the first resolving `within` candidate matches; when `within` is absent, containers SHALL be resolved against the whole document. When `item` is present, fields with scope `item` SHALL be resolved relative to each matched container, after removing any container that also matches an `exclude` selector. When `item` is absent, every field of the table SHALL have scope `page` and the table yields exactly one row per page. The shorthand recipe's top level `item` is the `item` block of its single table.

#### Scenario: Item scoped recipe
- **WHEN** `item.selectors` matches 24 elements and no `exclude` is set
- **THEN** the table yields 24 rows

#### Scenario: Excluded containers are dropped
- **WHEN** `item.selectors` matches 24 elements and `exclude` matches 2 of them
- **THEN** the table yields 22 rows

#### Scenario: Containers limited to the list parent
- **WHEN** `item.within` is `role=list`, the page has a main list of 24 `listitem` elements and a sidebar list of 4, and `item.selectors` is `role=listitem`
- **THEN** the table yields 24 rows

#### Scenario: List parent absent
- **WHEN** no `within` candidate resolves on the page
- **THEN** the item container is treated as unresolved and healing applies to `within` before the container

#### Scenario: Item field without container is rejected
- **WHEN** a field has scope `item` and its table has no `item` block
- **THEN** validation fails and the error names the field

### Requirement: Fields
Every table SHALL declare at least one field under `fields` with unique `name`, `type` among `text`, `number`, `url`, `image`, `date`, `html`, `markdown`, `recipe`, and either a selector source (`scope` of `"item"`, `"page"`, or an enclosing loop variable name; `selectors` optional for `recipe` without `"element"` or when `self: true` on a loop-variable scope; optional `attr`, `optional`, `fallback`, `hover`, `fingerprint`) or a `value` template string referencing `vars` or loop `index` variables. At most one field per table MAY set `key: true`; a `recipe` field SHALL NOT set `key: true`.

#### Scenario: Duplicate field names are rejected
- **WHEN** two fields of one table share the name `price`
- **THEN** validation fails and the error names `price`

#### Scenario: Same field name in two tables
- **WHEN** table `page` and table `products` both have a field named `title`
- **THEN** validation succeeds

#### Scenario: Two dedup keys are rejected
- **WHEN** two fields of one table both set `key: true`
- **THEN** validation fails

#### Scenario: Scope defaults from the table
- **WHEN** a field in a table with `list` or `item` omits `scope`
- **THEN** the field has scope `item`

#### Scenario: Fallback defaults to false
- **WHEN** a field omits `fallback`
- **THEN** the field has `fallback` false and a saved recipe omits the key

#### Scenario: Markdown field type is accepted
- **WHEN** a field declares `type: "markdown"`
- **THEN** validation succeeds and the saved recipe keeps `type: "markdown"`

#### Scenario: Recipe field without selectors validates when not reading element href
- **WHEN** a field declares `type: "recipe"`, `recipe: "workatastartup-job"`, and `overrideUrl: { field: "job_url" }` with no `selectors`
- **THEN** validation succeeds

#### Scenario: Recipe field cannot be a dedup key
- **WHEN** a `type: "recipe"` field sets `key: true`
- **THEN** validation fails naming the field

#### Scenario: Cross-scope and value fields validate inside nested loops
- **WHEN** table `jobs-out` has fields `company_idx` (`value: "{ci}"`), `company` (`scope: "company"`, `selectors: [...]`), `opt_label` (`scope: "opt"`, `self: true`), and `price` (`scope: "page"`, `selectors: [...]`), and every `extract` of `jobs-out` sits inside `each $company (index: ci)` and `each $opt`
- **THEN** validation succeeds

#### Scenario: Field referencing out-of-scope loop variable is rejected
- **WHEN** table `jobs-out` has a field with `scope: "company"` and an `extract` step for `jobs-out` runs outside any `each $company` loop
- **THEN** validation fails naming the table, the field, `$company`, and the `extract` step path

#### Scenario: Self flag without loop variable scope is rejected
- **WHEN** a field sets `self: true` with `scope: "page"`
- **THEN** validation fails naming the field

### Requirement: Selector candidates
Each selector candidate SHALL have a `strategy` among `role`, `testid`, `id`, `text`, `css`, `class`, `xpath`, a `value` string, and a `stability` among `stable`, `medium`, `fragile`. The order of the list is the order of preference. Candidates SHALL be self-describing so that a runner can try them without any other context. A `class` candidate's value SHALL be a CSS selector.

#### Scenario: Role candidate shape
- **WHEN** a candidate is `{ "strategy": "role", "value": "heading|Wireless Mouse", "stability": "stable" }`
- **THEN** validation succeeds and the runner can resolve it as an accessible role `heading` with accessible name `Wireless Mouse`

#### Scenario: Class candidate shape
- **WHEN** a candidate is `{ "strategy": "class", "value": "span.price.kXeqYt", "stability": "fragile" }`
- **THEN** validation succeeds and the runner resolves it as a CSS selector

#### Scenario: Unknown strategy is rejected
- **WHEN** a candidate has strategy `magic`
- **THEN** validation fails and the error names `magic`

### Requirement: Reserved blocks for later capabilities
A recipe MAY contain `guards` and `healing` blocks:
- `guards`: list of entries with `kind` among `login`, `captcha`, `zero-fields`, and `enabled` boolean.
- `healing`: `fuzzyThreshold` number between 0 and 1, default 0.7; `llm` boolean, default true.

When a block is absent, defaults SHALL apply: `guards` lists all kinds enabled, and `healing` uses its defaults.

#### Scenario: Recipe without optional blocks validates
- **WHEN** a recipe declares only `schemaVersion`, `name`, `url`, `vars`, `fields`, and a `sequence` extracting `items`
- **THEN** validation succeeds and defaults are filled in

#### Scenario: Pagination block validates
- **WHEN** a recipe declares a top-level `pagination` block
- **THEN** validation fails naming `pagination`, which now lives in the sequence's paginate block

### Requirement: Fingerprint shape
A `fingerprint` object, where present, SHALL carry `tag`, optional `role`, optional `name`, `textSample` (first 80 characters of text at record time), `attrs` (a map of the stable attributes observed), `ancestors` (an ordered list of ancestor tag or role tokens, nearest first, at most 6), and `bbox` with `x`, `y`, `w`, `h` in CSS pixels at record time. Fingerprints are data for later healing; this change SHALL only validate and preserve them.

#### Scenario: Fingerprint round-trips
- **WHEN** a recipe with a fingerprint is loaded and saved again
- **THEN** the fingerprint is byte-for-byte preserved apart from key ordering

### Requirement: Validation reports all errors
Validation SHALL collect every error in the document and report them together, each with a JSON path and a message, rather than stopping at the first.

#### Scenario: Multiple errors reported
- **WHEN** a recipe has an undeclared variable and a field with an unknown type
- **THEN** validation reports two errors with distinct JSON paths

### Requirement: Browser block
A recipe MAY contain a `browser` block with these optional keys:
- `proxy`: an object with `server`, a proxy URL with scheme `http`, `https`, or `socks5` and no user info, and optionally `bypass`, a list of host patterns
- `timezone`: an IANA timezone identifier
- `locale`: a BCP 47 language tag
- `humanize`: a boolean that turns humanized input on or off for runs of this recipe
- `pdf`: `download` or `view`, the PDF mode for runs of this recipe as defined by the browser-launch capability
- `profile`: a profile name that the recipe's browser commands use, unless `--profile` is given. A valid profile name starts with a letter or digit, followed by letters, digits, `.`, `_`, or `-`

A proxy URL with user info SHALL fail validation with a message saying that credentials belong in the config or the environment. A non-boolean `humanize` SHALL fail validation naming `browser.humanize`. A `pdf` value other than `download` or `view` SHALL fail validation naming `browser.pdf` and listing both values. A `profile` that is not a valid profile name SHALL fail validation naming `browser.profile`. An absent block or key SHALL mean no recipe-level setting for it. The block SHALL NOT change the schema version.

#### Scenario: Browser block validates
- **WHEN** a recipe declares `browser` with `proxy.server` `http://proxy-b:8080`, `timezone` `Europe/Madrid`, `locale` `es-ES`, `humanize` `true`, `pdf` `view`, and `profile` `acme`
- **THEN** validation succeeds

#### Scenario: Credentials rejected
- **WHEN** a recipe declares `browser.proxy.server` as `http://user:pass@proxy-b:8080`
- **THEN** validation fails naming `browser.proxy.server` and saying credentials are not allowed in recipes

#### Scenario: Recipe without the block
- **WHEN** a recipe has no `browser` block
- **THEN** validation succeeds and the run uses the config and flag settings

#### Scenario: Invalid humanize value
- **WHEN** a recipe declares `browser.humanize` as `"yes"`
- **THEN** validation fails naming `browser.humanize`

#### Scenario: Invalid pdf value
- **WHEN** a recipe declares `browser.pdf` as `"open"`
- **THEN** validation fails naming `browser.pdf` and listing `download` and `view`

#### Scenario: Invalid profile name
- **WHEN** a recipe declares `browser.profile` as `../other`
- **THEN** validation fails naming `browser.profile`

### Requirement: Field hover flag
A field MAY set `hover: true`. It SHALL default to false and SHALL be left out when a recipe is saved with it false, so recipes without it keep their shape. It SHALL be valid on item and page scoped fields of any type and SHALL combine with `optional`, `fallback`, and `key`.

#### Scenario: Default
- **WHEN** a field has no `hover` key
- **THEN** it loads with `hover` false and saves without a `hover` key

#### Scenario: Round trip
- **WHEN** a recipe with a field `"hover": true` is loaded and saved
- **THEN** the saved field still has `"hover": true`

#### Scenario: Wrong type
- **WHEN** a field has `"hover": "yes"`
- **THEN** validation fails naming the field's `hover`

### Requirement: Descriptions
A recipe MAY declare a `description`, each table MAY declare a `description`, and each variable under `vars` MAY declare a `description`. Each SHALL be a string of 1 to 2000 characters. Recipe and table descriptions MAY contain line breaks; a variable description SHALL NOT contain a line break. A description SHALL be plain text meant for people and for AI models: what the recipe returns, what a table holds, what a variable means. A description SHALL NOT change how a recipe runs. The top level shorthand form (`item` and `fields`) SHALL have no table description; the recipe `description` still applies to it.

#### Scenario: Described recipe validates
- **WHEN** a recipe declares `description: "Bing web search results for a query"`, a table `results` with `description: "table of search results\none row per organic result"`, and a variable `query` with `description: "search terms"`
- **THEN** validation succeeds and the run output is the same as without the descriptions

#### Scenario: Multiline variable description rejected
- **WHEN** a variable declares a `description` containing a line break
- **THEN** validation fails and the error names the variable

#### Scenario: Empty description rejected
- **WHEN** a table declares `description: ""`
- **THEN** validation fails and the error names the table

#### Scenario: Recipes without descriptions stay valid
- **WHEN** a recipe written before this change is loaded
- **THEN** validation succeeds unchanged

### Requirement: Frame targets
A recipe MAY name an `<iframe>` whose document holds elements to resolve, with a `frame` object: `selectors` (a ranked non-empty list of selector candidates) and an optional `fingerprint`, both shaped as for any target. A frame target SHALL be resolved in the top document. A `frame` object SHALL NOT itself contain `frame`.

`frame` MAY appear on:
- a table, applying to its `item` block (selectors, `within`, `exclude`) and to every field of the table
- the top-level shorthand form, applying to its single table
- a step `target`
- the pagination `target`

A recipe without any `frame` SHALL validate and run exactly as before.

#### Scenario: Table inside an iframe
- **WHEN** a table declares `frame` with an `id` candidate `iframeApplication`, an `item` block, and two fields
- **THEN** the recipe validates and the item block and fields apply inside that iframe's document

#### Scenario: Nested frame rejected
- **WHEN** a table's `frame` object contains its own `frame`
- **THEN** validation fails with an error naming the table

### Requirement: Flows block
A recipe MAY declare `flows` as defined by the flows capability, with `steps` using the unified recursive step grammar of the steps capability. Validation SHALL apply per-kind rules recursively across nested step trees, naming the flow and dotted step path in each error. A `fill` or `download` value MAY reference declared `vars` or enclosing loop `index` variables. A recipe with at least one `download` step SHALL NOT declare a table named `downloads`. When `flows` is absent it SHALL default to an empty list.

#### Scenario: Valid click step
- **WHEN** a flow's step is `{ "kind": "click", "target": { "selectors": [ { "strategy": "role", "value": "button|Accept", "stability": "stable" } ] }, "optional": true }`
- **THEN** validation succeeds with `window` defaulting to `same`

#### Scenario: Fill without target is rejected
- **WHEN** a `fill` step in flow `search` has a value and no target
- **THEN** validation fails and the error names `search` and the step path

#### Scenario: Undeclared variable in a fill value
- **WHEN** a `fill` step value is `{query}` and `vars` does not declare `query`
- **THEN** validation fails and the error names `query`

#### Scenario: Download step validates
- **WHEN** a flow's step is `{ "kind": "download", "value": "{id}.pdf" }` and `vars` declares `id`
- **THEN** validation succeeds

#### Scenario: Reserved downloads table
- **WHEN** a recipe has a `download` step and declares a table named `downloads`
- **THEN** validation fails naming `downloads`

#### Scenario: Reusable flow containing control flow validates
- **WHEN** a flow `expand-variants` contains an `if` step with nested `click` and `wait` steps
- **THEN** validation succeeds

### Requirement: Lists block
A recipe MAY declare a top-level `lists` array as defined by the `control-flow` capability. When `lists` is absent it SHALL default to an empty list. Saving a recipe SHALL omit `lists` when empty.

#### Scenario: Lists round-trip cleanly
- **WHEN** a recipe declares a top-level `lists` entry `sku-options` and is loaded and saved
- **THEN** the saved JSON preserves `lists` with `sku-options`

### Requirement: Steps block
A recipe SHALL declare a top-level `steps` array using the unified step grammar of the steps capability (empty only when `captures` is declared). Every table declared in the recipe SHALL be referenced by at least one `extract` step reachable from `steps` (directly or through a `call`ed reusable flow). A recipe SHALL contain at most one `paginate` step with `mode: "url"` at top level.

#### Scenario: Main step tree with nested control flow validates
- **WHEN** a recipe declares `steps` with an `if` wrapping an `each` loop that calls `click`, `wait`, and `extract`
- **THEN** validation succeeds

#### Scenario: Unreferenced table is rejected
- **WHEN** a recipe declares a table `specs` that no `extract` step references
- **THEN** validation fails naming `specs`

### Requirement: Captures block
A recipe MAY declare `captures`: a non-empty list of captures. Each capture SHALL have:
- a `name`, kebab-case
- a `match` string that compiles as a JavaScript regular expression without flags
- an optional `count`, an integer of at least 1, default 1
- an optional `optional` boolean, default false
- an optional `description` string

Capture names SHALL be unique within the recipe and SHALL NOT equal a table name of the recipe or `downloads`. Validation SHALL report every capture error in the same pass as the other recipe errors, naming the capture and the key. A recipe MAY declare captures with no tables and no flows.

#### Scenario: Valid capture
- **WHEN** a recipe declares `captures: [{ "name": "videos", "match": "/playlist\\.m3u8(\\?|$)" }]`
- **THEN** validation succeeds, with `count` 1 and `optional` false filled in

#### Scenario: Invalid regex
- **WHEN** a capture's `match` is `\.m3u8(\?|$`
- **THEN** validation fails naming the capture, `match`, and the regex error

#### Scenario: Name clashes with a table
- **WHEN** a recipe has a table `videos` and a capture `videos`
- **THEN** validation fails naming `videos`

#### Scenario: Reserved downloads name
- **WHEN** a capture is named `downloads`
- **THEN** validation fails naming the capture and saying `downloads` is reserved

#### Scenario: Captures-only recipe
- **WHEN** a recipe declares `schemaVersion`, `name`, `url`, `vars`, and `captures` only
- **THEN** validation succeeds

### Requirement: Recipe tags
A recipe MAY declare an optional top-level `tags` array of non-empty kebab-case strings matching `^[a-z0-9]+(?:-[a-z0-9]+)*$` (lowercase ASCII letters, digits, and single hyphen separators; no spaces, uppercase letters, or special characters). Every tag in `tags` SHALL be unique within the recipe; duplicate tags SHALL fail validation naming the duplicate tag. Saving a recipe whose `tags` list is empty SHALL omit the `tags` key from the serialized JSON. The generated recipe JSON Schema SHALL include `tags` with its item pattern.

#### Scenario: Valid tags load and round-trip
- **WHEN** a recipe declares `"tags": ["websearch", "job-listing"]`
- **THEN** validation succeeds and saving preserves `"tags": ["websearch", "job-listing"]`

#### Scenario: Invalid tag format is rejected
- **WHEN** a recipe declares `"tags": ["job listing"]` or `"tags": ["WebSearch"]` or `"tags": ["a_b"]`
- **THEN** validation fails with an error referencing `$.tags[0]`

#### Scenario: Duplicate tags are rejected
- **WHEN** a recipe declares `"tags": ["websearch", "websearch"]`
- **THEN** validation fails naming `websearch` and the duplicate index

#### Scenario: Empty tags list is omitted on save
- **WHEN** a recipe with no tags (or an empty `tags` array) is serialized with `saveRecipe`
- **THEN** the serialized JSON does not contain a `tags` key

### Requirement: Sub-recipe field configuration
A field with `type: "recipe"` SHALL declare `recipe` (kebab-case target recipe name) and MAY declare `overrideUrl` (`"element"` or `{ "field": "<sibling field name>" }`), `vars` (map of child variable names to static strings, `{ "field": "<sibling field name>" }`, or `{ "var": "<parent var name>" }`), `delayMs` (non-negative integer, default 0), and `timeoutMs` (positive integer). Non-recipe fields SHALL reject these keys.

#### Scenario: Picked-element override requires selectors
- **WHEN** a `type: "recipe"` field sets `overrideUrl: "element"` with no `selectors`
- **THEN** validation fails naming the field and `selectors`

#### Scenario: Unknown sibling field or parent var reference is rejected
- **WHEN** a `type: "recipe"` field binds `vars.title` to `{ "field": "missing" }` or `{ "var": "unknown" }`
- **THEN** validation fails naming the field and the unknown reference

#### Scenario: Sibling field reference cannot target another recipe field
- **WHEN** a `type: "recipe"` field sets `overrideUrl: { "field": "other_sub" }` where `other_sub` is also `type: "recipe"`
- **THEN** validation fails naming both fields

### Requirement: Parameterized step target selectors
A step `target` selector candidate's `value` MAY contain `{name}` variable references. Every variable referenced in a step target selector SHALL be declared under `vars`, SHALL have `type: "string"`, and SHALL NOT set `secret: true`.

#### Scenario: Declared string variable in step target selector validates
- **WHEN** `vars` declares `title` of type `string` and a `click` step has candidate `{ "strategy": "role", "value": "link|{title}", "stability": "stable" }`
- **THEN** validation succeeds

#### Scenario: Undeclared variable in step target selector is rejected
- **WHEN** a `click` step target selector uses `{missing}` which is not in `vars`
- **THEN** validation fails naming the flow, step index, and `missing`

#### Scenario: Secret or path variable in step target selector is rejected
- **WHEN** a step target selector references a variable declared with `secret: true` or `type: "path"`
- **THEN** validation fails naming the flow, step index, and variable

### Requirement: Acyclic sub-recipe references
When validating a recipe with access to stored recipes, any direct self-reference or transitive cycle through `type: "recipe"` fields SHALL fail validation naming the cycle path, and any missing target recipe SHALL fail validation naming the field and target recipe.

#### Scenario: Self-referencing recipe is rejected
- **WHEN** recipe `jobs-list` has a `type: "recipe"` field referencing `jobs-list`
- **THEN** validation fails naming the cycle `jobs-list -> jobs-list`

#### Scenario: Missing target recipe is rejected
- **WHEN** a `type: "recipe"` field references `nonexistent-detail`
- **THEN** validation fails naming the field and `nonexistent-detail`

### Requirement: Paginate block per-page timeout
A `paginate` block MAY declare an optional positive integer `timeoutMs` (in milliseconds) bounding per-page advancement. When omitted, the recipe SHALL save without a `timeoutMs` key on the `paginate` block and the runner SHALL inherit its navigation timeout. Non-positive or non-integer `timeoutMs` values SHALL fail validation naming the field path.

#### Scenario: Paginate block with timeoutMs validates and round-trips
- **WHEN** a recipe declares a `paginate` block with `"timeoutMs": 5000`
- **THEN** validation succeeds and saving the recipe preserves `"timeoutMs": 5000`

#### Scenario: Paginate block without timeoutMs omits the key on save
- **WHEN** a recipe declares a `paginate` block without `timeoutMs`
- **THEN** validation succeeds and saving the recipe omits `timeoutMs` from the `paginate` block

#### Scenario: Invalid paginate timeoutMs is rejected
- **WHEN** a recipe declares a `paginate` block with `"timeoutMs": 0` or `"timeoutMs": -500`
- **THEN** validation fails with an error naming `timeoutMs`
