# runner Specification

## Purpose

Defines how a recipe is executed against a live page: browser session, navigation, element resolution, extraction, and the events a run emits. This change covers the static case; healing, pagination, and guards extend these requirements in later changes.

## Requirements

### Requirement: Headed persistent browser session
The runner SHALL open Chromium in headed mode using a persistent profile directory chosen by the recipe's profile name (default: the recipe name). Cookies and storage SHALL survive between runs so a site logged into once stays logged in. The runner SHALL NOT use headless mode.

#### Scenario: Cookie persists across runs
- **WHEN** a run sets a cookie on the playground and a second run uses the same profile
- **THEN** the second run's first request carries that cookie

### Requirement: Profile lock
Two browsers SHALL NOT open the same profile concurrently. A per-profile lock SHALL be held by whichever opens the profile's browser: the daemon for as long as the profile's browser is open, or an exclusive command (`record`, `edit`, `bench`) for its whole session. Runs sharing the daemon's browser for a profile SHALL NOT take the lock themselves. An exclusive command that finds the lock held by another process that is not the daemon SHALL wait up to `--lock-timeout` (default 30 seconds) and then exit 1 with a message naming the profile and the holding process id.

#### Scenario: Concurrent runs on one profile
- **WHEN** a second run on a profile starts while a first run on it is running
- **THEN** both run in the daemon's browser for that profile and neither fails on the lock

#### Scenario: Two recordings on one profile
- **WHEN** `webscoop record` holds profile `default` and a second `webscoop record` on `default` starts and the first does not end within the lock timeout
- **THEN** the second exits 1 and names the profile

### Requirement: URL substitution
The runner SHALL replace every `{name}` in the URL template with the URL-encoded variable value before navigation.

#### Scenario: Value with spaces
- **WHEN** `category` is `running shoes` and the template is `/c/{category}`
- **THEN** the runner navigates to `/c/running%20shoes`

### Requirement: Navigation and readiness
The runner SHALL navigate to the substituted URL and wait until the document is loaded and network activity has settled, bounded by `--timeout` (default 30 seconds). A timeout SHALL fail the run with exit 1.

#### Scenario: Slow page within timeout
- **WHEN** the playground delays its response by 2 seconds
- **THEN** the run completes normally

### Requirement: Candidate resolution order
For the list parent, the item container, and each field, the runner SHALL try selector candidates in listed order and use the first that resolves at least one element. When no candidate resolves and healing is enabled, the runner SHALL continue down the healing ladder defined by the healing capability before treating the target as missing. The candidate or healing rung used SHALL be recorded in the run report. Candidate strategies resolve as follows: `role` by accessible role and whole accessible name compared without whitespace (accessible name implementations differ on spaces between child elements), or by role alone when the value has no name part, `testid` by `data-testid`, `id` by element id, `text` by exact visible text, `css` and `class` by CSS selector, `xpath` by XPath.

#### Scenario: First candidate fails, second succeeds
- **WHEN** a field's first candidate matches nothing and its second matches one element
- **THEN** the field is extracted from the second candidate and the report names it as used

#### Scenario: All candidates fail, fuzzy match succeeds
- **WHEN** no candidate of a field matches and its fingerprint matches a live element above the threshold
- **THEN** the field is extracted from that element and the report records the fuzzy outcome

#### Scenario: Role-only candidate
- **WHEN** the item container's first candidate is `role` `listitem`
- **THEN** every element with role `listitem` inside the list parent is a container

### Requirement: Tables and the primary table
The runner SHALL extract each table where an `extract` step invokes it against the main window's page at that point, after guards and checkpoints. A table SHALL source containers from a named `list`, an inline `item` block, or neither (`Per extract` mode, emitting 1 row per `extract` call with monotonic `_index` across loop iterations). Each table SHALL be resolved and healed independently, sharing settled selectors for any named `list`.

#### Scenario: Two tables on one page
- **WHEN** `steps` extracts a table `page` with a `heading` field and a table `products` with 24 containers and a `title` field, one after the other
- **THEN** the run yields 1 `page` row and 24 `products` rows, and `heading` is not present on the `products` rows

#### Scenario: Primary table drives scroll pagination
- **WHEN** a paginate step of mode `scroll` extracts tables `products` (list-backed) and `questions` (list-backed) and names `products` as `driving`
- **THEN** the runner counts `products` containers to detect that scrolling loaded more items

#### Scenario: Second list empty on a page
- **WHEN** `questions` matches no container on page 2 of a paginate step while `products` matches 8
- **THEN** page 2 yields 8 `products` rows and 0 `questions` rows, and the run continues

#### Scenario: Per-extract table accumulates rows across loop iterations
- **WHEN** an `each $color` loop clicks 4 color options and calls `extract variants` on each iteration
- **THEN** the `variants` table emits 4 rows in order with sequential `_index` values

### Requirement: Item scoped extraction
When a table has `list` or `item`, the runner SHALL resolve its optional static `within` parent, resolve item containers inside it (else against the document), drop containers matching `exclude`, and resolve `item`-scoped fields relative to each remaining container (using the first match). Named `list` resolutions and healed selectors SHALL be shared across every `each`, `if`, and `table` referencing that list in the run.

#### Scenario: Mixed scopes
- **WHEN** a table has 24 containers, an item field `title`, and a page field `category`
- **THEN** 24 rows are emitted and each carries the same `category` value

#### Scenario: Containers scoped by within
- **WHEN** `item.within` resolves the product list and `item.selectors` also matches 4 cards in a sidebar
- **THEN** 24 rows are emitted and the sidebar cards are ignored

#### Scenario: Within missing
- **WHEN** no `within` candidate resolves
- **THEN** the run report marks the table's item container missing and names `within`

#### Scenario: Named list healing is shared across loop and table
- **WHEN** a named list `companies` heals its selector during `each $company in companies`
- **THEN** subsequent references to `companies` in the same run reuse the settled selector

### Requirement: Missing fields
A required field is missing on a row when it resolves no element for that row after the healing ladder has been exhausted for that field, or when the value read from its element converts to `null` or to an empty string once whitespace is collapsed. A missing required field SHALL mark the row's field status `missing` and the row SHALL be dropped: it SHALL NOT be emitted and SHALL NOT count toward the row count. Field resolution and healing SHALL happen on the first page where the field is needed and the resolved selector SHALL be reused on later pages. After the first page is processed, if any required field of any table was missing on every row of its table, or a table with an item block that matched containers has no row left after dropping, the run SHALL fail with exit 3 and name the table and the fields. A primary table whose item container matches nothing on the first page SHALL fail the run with exit 3; a non-primary item table that matches no container SHALL yield no rows and a warning. On later pages a required field missing on every row of its table SHALL fail the run with exit 3 after emitting the earlier pages; a later page with no row left after dropping SHALL NOT fail the run. When a required field is missing on some rows only, those rows SHALL be dropped, the run SHALL succeed, and a warning on stderr SHALL name the table, the field, the page, and the container indexes dropped. Optional fields SHALL always yield `null` when missing, including when their value is empty, and SHALL still go through the ladder once. A page scoped required field that resolves nothing or reads empty SHALL count as missing on every row of its table.

#### Scenario: Required field absent everywhere
- **WHEN** `price` is required and no rung of the ladder resolves it
- **THEN** no rows are emitted to stdout and the exit code is 3

#### Scenario: Required field absent on one row
- **WHEN** `price` is required and one of 24 containers lacks it
- **THEN** 23 rows are emitted, none with `price: null`, and a warning names `price` and the container index dropped

#### Scenario: Required field empty on one row
- **WHEN** `desc` is required, every container has the description element, and one holds only whitespace
- **THEN** 23 rows are emitted, none with an empty `desc`, `desc` has status `partial`, and a warning names `desc` and the container index dropped

#### Scenario: Required number unparsable on one row
- **WHEN** `price` is required with type `number` and one container's price text is `n/a`
- **THEN** that row is dropped and 23 rows are emitted

#### Scenario: Optional field absent on one row
- **WHEN** `price` is optional and one of 24 containers lacks it
- **THEN** 24 rows are emitted, one with `price: null`, and the exit code is 0

#### Scenario: Optional field empty on one row
- **WHEN** `desc` is optional and one container's description element holds only whitespace
- **THEN** 24 rows are emitted and that row has `desc: null`

#### Scenario: Every row dropped on the first page
- **WHEN** `url` is required and missing on containers 0 to 11 and `price` is required and missing on containers 12 to 23
- **THEN** no rows are emitted and the exit code is 3 naming `url` and `price`

#### Scenario: Page table field missing
- **WHEN** the table `page` has a required `heading` field that resolves nothing on page 1
- **THEN** no rows of any table are emitted and the exit code is 3 naming `page` and `heading`

#### Scenario: Non-primary table with no containers
- **WHEN** `questions` is not the primary table and matches no container on page 1
- **THEN** the `products` rows are emitted, `questions` yields none, stderr warns, and the exit code is 0

#### Scenario: Required field vanishes on page 2
- **WHEN** `price` resolves on page 1 and no container on page 2 has it
- **THEN** page 1 rows were emitted, the run fails with exit 3, and stderr names page 2

#### Scenario: Every row dropped on page 2
- **WHEN** page 2 has 8 containers, 4 lack the required `url` and the other 4 lack the required `price`, so no required field is missing on every container
- **THEN** page 2 contributes no rows, the run continues to the stop rules, and the exit code is 0

### Requirement: Run report
The runner SHALL produce a run report available to the CLI with: start and end time, final URL, page count, total row count, stop reason, per page URL and per table row and dropped counts, and per table its name, row count, duplicate count, dropped count, how its item container and list parent resolved, and per field the candidate used, the healing outcome, a status among `ok`, `healed`, `partial`, `missing`, and the container indexes on which it was missing. The report SHALL state whether the recipe was written back and to which path. The CLI SHALL print a one-line summary to stderr including the page count, the row count per table when there is more than one table, the number of healed fields, the number of dropped duplicates, and the number of rows dropped for missing required fields when non-zero, and the full report with `--report`.

#### Scenario: Report after success
- **WHEN** a run extracts 24 rows with all fields ok
- **THEN** stderr ends with a summary line containing the row count and duration

#### Scenario: Report after healing
- **WHEN** a run heals two fields and writes the recipe back
- **THEN** the summary line reports 2 healed fields and the report names the written path

#### Scenario: Report after pages
- **WHEN** a run extracts 3 pages with 2 duplicates dropped
- **THEN** the summary line contains the page count 3 and the duplicate count 2

#### Scenario: Report with two tables
- **WHEN** a run extracts 1 `page` row and 24 `products` rows
- **THEN** the summary line names both tables with their counts and the report lists both tables with their fields

#### Scenario: Report after dropped rows
- **WHEN** a run drops 6 rows because `url` was missing on them
- **THEN** the summary line says 6 rows were dropped for missing fields, the report's dropped count is 6, and `url` has status `partial` with the 6 container indexes

### Requirement: Run events
The runner SHALL emit typed events during a run: `browser.started`, `run.start`, `page.loaded`, `guard.raised`, `guard.cleared`, `guard.timeout`, `step.replayed`, `step.skipped`, `field.resolved`, `field.healed`, `repick.requested`, `repick.resolved`, `row.emitted`, `page.done`, `page.advanced`, `pagination.stopped`, `recipe.saved`, `attention.needed`, `attention.resolved`, `run.done`, `run.failed`, `browser.closed`. `browser.started` SHALL carry the browser main process id when known. `attention.needed` SHALL be emitted right after `guard.raised` with reason `guard`, and right after `repick.requested` with reason `repick`; `attention.resolved` SHALL be emitted when that guard clears or times out, when that re-pick is answered, or when the run ends while attention is open, so every `attention.needed` is followed by exactly one `attention.resolved` before `run.done` or `run.failed`. `field.resolved`, `field.healed`, `repick.requested`, `repick.resolved`, and `row.emitted` SHALL carry the table name. Consumers SHALL be able to subscribe without changing runner behavior. JSONL output SHALL be driven by `row.emitted`. Rows of a page SHALL be emitted table by table in recipe order.

#### Scenario: Event order
- **WHEN** a run succeeds on one page
- **THEN** events are observed in the order `browser.started`, `run.start`, `page.loaded`, `field.resolved` (one or more), `row.emitted` (one or more), `page.done`, `pagination.stopped`, `run.done`, `browser.closed`

#### Scenario: Healing events
- **WHEN** a field heals and the recipe is written back
- **THEN** `field.healed` is observed before that field's `field.resolved`, and `recipe.saved` is observed before `run.done`

#### Scenario: Multi-page order
- **WHEN** a run extracts two pages
- **THEN** `page.done` for page 1 is observed before `page.advanced` for page 2, which precedes `page.loaded` for page 2

#### Scenario: Guard events
- **WHEN** a login guard is raised on page 1 and cleared
- **THEN** `guard.raised` follows `page.loaded` and `guard.cleared` precedes the first `field.resolved`

#### Scenario: Step events
- **WHEN** a recipe has one `first-page` step
- **THEN** `step.replayed` is observed after `page.loaded` and any guard events, and before the first `field.resolved`

#### Scenario: Rows carry the table
- **WHEN** a recipe has tables `page` and `products`
- **THEN** every `row.emitted` on page 1 for `page` precedes those for `products` and each names its table

#### Scenario: Attention pairs with the guard
- **WHEN** a login guard is raised on page 1 and cleared
- **THEN** `attention.needed` follows `guard.raised` and `attention.resolved` follows `guard.cleared`

#### Scenario: Attention closed on abort
- **WHEN** SIGINT is received while a guard is raised
- **THEN** `attention.resolved` is observed before `run.failed`

### Requirement: Clean shutdown
On success, failure, guard timeout, or SIGINT a run SHALL close its own tab and any popup opened from it, and release attention if it holds it. It SHALL NOT close a browser that the daemon keeps for other jobs. The daemon SHALL close a browser and release its profile lock when the browser's idle time elapses, on `daemon stop`, or for an exclusive command. A run that ends while paused on a guard SHALL close its tab like any other run, except when it makes its recipe cold: then its tab SHALL stay open as the recipe's cold tab, as defined by the cooldown capability, and only its popups SHALL close.

#### Scenario: Interrupted run
- **WHEN** SIGINT is received mid-run
- **THEN** the run's tab closes and the exit code is 1

#### Scenario: Interrupted while paused
- **WHEN** SIGINT is received while the run is paused on a guard and holds attention
- **THEN** the run's tab closes, attention passes to the next waiting run, and the exit code is 1

#### Scenario: Guard timeout with cooldowns off
- **WHEN** `guards.cooldownMs` is 0 and a run times out on a `login` guard
- **THEN** the run's tab closes

#### Scenario: Guard timeout leaves a cold tab
- **WHEN** a run times out on a `captcha` guard and makes its recipe cold
- **THEN** the run's tab stays open showing the captcha, its popups are closed, and attention is released

### Requirement: Per-row candidate fallback
After the runner settles an item scoped field on a page (candidate order and healing, as in candidate resolution order), it SHALL resolve that field in each container with the settled primary candidate only, unless the field sets `fallback: true`. A container where the settled primary candidate matches nothing SHALL yield no value for that field, and the missing fields rules SHALL apply. With `fallback: true`, the runner SHALL try the settled candidates in listed order in each container and use the first that matches inside it. Healing SHALL behave the same in both modes.

#### Scenario: Fallback off, primary misses in one container
- **WHEN** a required item field `desc` has `fallback` false, its primary candidate matches in 9 of 10 containers, and a later candidate matches in the tenth
- **THEN** the tenth row is dropped for missing `desc` and no value comes from the later candidate

#### Scenario: Fallback off, optional field
- **WHEN** an optional item field with `fallback` false misses its primary candidate in one container
- **THEN** that row is kept and the field is empty

#### Scenario: Fallback on
- **WHEN** an item field sets `fallback: true`, its primary candidate misses in one container, and its second candidate matches there
- **THEN** that row takes the value from the second candidate

#### Scenario: Healing still applies with fallback off
- **WHEN** a field with `fallback` false has no candidate matching in the first container and a fuzzy heal holds in most containers
- **THEN** the healed selector is used for every row as before

### Requirement: Hover before read
For a field with `hover: true`, the runner SHALL, before reading the field's element, scroll that element into view and move the real mouse pointer over it so the page receives trusted pointer and mouse events (`pointerover`, `mouseover`, `mouseenter`, `mousemove`). This SHALL happen on every row for item fields, once per page for page fields, after the element is resolved (including per-row candidate fallback) and immediately before its value is read. Fields without the flag SHALL NOT move the pointer.

The pointer SHALL aim at the element's center; when the center does not hit the element or one of its descendants (for example, another element covers it), it SHALL aim at a point just inside the element's top-left corner. When neither receives the events, or the element has no box, the runner SHALL read the value without hovering and SHALL NOT drop the row for that reason.

Without humanize, the read SHALL follow the hover within one animation frame and add no more than 50 ms per hover. With humanize, the pointer SHALL travel a humanized path to a point inside the element and dwell a random time between 80 and 250 ms before the read.

#### Scenario: Hover reveals the value
- **WHEN** a link's `href` is replaced with the real URL by a trusted `mouseover` handler, and its field has `hover: true`
- **THEN** every row's value is the real URL

#### Scenario: No flag, no hover
- **WHEN** the same field has no `hover` flag
- **THEN** rows carry the obfuscated `href` and the pointer does not move for that field

#### Scenario: Covered center
- **WHEN** the element's center is covered by another element but its top-left corner is not
- **THEN** the pointer hovers the top-left corner and the revealed value is read

#### Scenario: Hover impossible
- **WHEN** a flagged field's element has no layout box
- **THEN** its value is read without hovering and the row is kept or dropped by the usual missing-field rules

#### Scenario: Humanized dwell
- **WHEN** humanize is on and a flagged field is read
- **THEN** the pointer moves along a humanized path and waits 80 to 250 ms before the read

### Requirement: Targets inside an iframe
For a table, step target, or pagination target with `frame`, the runner SHALL first resolve the frame target in the top document, using its candidates in order and then the healing ladder, and take the first match. The element SHALL be an `<iframe>` whose document has the same origin as the top page. The runner SHALL wait for that document to finish loading, bounded by the navigation timeout. It SHALL then resolve the table's item block, list parent, exclusions, and fields, or the step or pagination target, inside that document exactly as it does in the top document. A frame target that does not resolve SHALL be treated as the inner target not resolving: a table yields no rows and its required fields count as missing, a required step fails with `missing-required`, an optional step is skipped, and pagination stops as when its target is missing. The run report SHALL record the frame candidate or healing rung used. Clicks, hovers, and typing on an element inside an iframe SHALL land on that element, including when input is humanized.

#### Scenario: Extract a framed catalog
- **WHEN** a table has `frame` `id=app` and the page's `iframe#app` shows 8 product cards
- **THEN** the table yields 8 rows

#### Scenario: Frame missing
- **WHEN** a required step targets a button inside `iframe#app` and the page has no such iframe
- **THEN** the run fails with `missing-required` naming the step

#### Scenario: Humanized click inside an iframe
- **WHEN** humanized input clicks a button inside an iframe offset 300 pixels from the left edge of the page
- **THEN** the click lands on the button

### Requirement: Downloads in a run
Every download a run's windows start SHALL be saved in the download directory, whether or not a `download` step waits for it, using the name rules of the steps capability's "Download step". A navigation, by the recipe URL or by a step, that starts a download instead of loading a document SHALL NOT fail the run: the window SHALL keep its previous document, guards SHALL NOT be checked for it, and the run SHALL continue with the next block or step. The runner SHALL wait for downloads in progress to finish, bounded by the navigation timeout, before the run ends and closes its windows.

For each saved file the runner SHALL emit `download.saved` with the absolute path, the saved name, the source URL, the size in bytes, and whether a `download` step took it. The run report SHALL list each saved file with the same data. The stderr summary SHALL give the number of saved files when it is not zero.

#### Scenario: Export URL as the recipe URL
- **WHEN** the recipe URL starts a download and the first block is a flow with a targetless `download` step
- **THEN** the run does not fail on the navigation, the step saves the file, and `download.saved` is emitted

#### Scenario: Download from a plain click
- **WHEN** a `click` step's click starts a download of `a.csv` and no `download` step follows
- **THEN** `a.csv` is saved in the download directory, listed in the report, and the run continues

#### Scenario: Download still running at the end
- **WHEN** the last step starts a large download and the sequence ends
- **THEN** the run waits for the file to finish before closing its tab

### Requirement: Borrowed session listener cleanup
When `runRecipe` executes against a caller-supplied `existingSession`, it SHALL unsubscribe every session listener it registers (`onDownload`, `onRequest`) before returning, whether the run succeeds, fails, or is aborted, while leaving the borrowed session open.

#### Scenario: Repeated runs on a borrowed session do not accumulate listeners
- **WHEN** `runRecipe` is called twice sequentially with the same `existingSession` on a recipe with network captures
- **THEN** listeners from the first run are unsubscribed before the second run starts, the session remains open, and the second run processes each network request exactly once

### Requirement: Cross-scope extraction and loop row accumulation
When `extract` runs inside enclosing `each` loops, the extractor SHALL resolve fields using active loop bindings: `scope: "<loopVar>"` with `self: true` reads text or `attr` directly from `<loopVar>`; `scope: "<loopVar>"` with `selectors` resolves inside `<loopVar>`; `value` interpolates `vars` and loop `index` bindings and converts via the field `type`; `scope: "page"` resolves against the page or table `frame`.

#### Scenario: Extract combines outer loop, inner loop self, index, and page fields
- **WHEN** `extract variants` runs inside `each $color (index: ci)` where `variants` has `idx` (`type: "number"`, `value: "{ci}"`), `color` (`scope: "color"`, `self: true`), `subtitle` (`scope: "page"`), and `price` (`scope: "page"`, `type: "number"`)
- **THEN** each emitted row contains `{ idx, color, subtitle, price }` with `idx` as a number, `color` read from `$color`, and `subtitle`/`price` read from the updated page

### Requirement: Element state queries
The browser `Session` port and its concrete adapters (Playwright browser adapter, test fake browser, and extension DOM session) SHALL provide `isEnabled(ref)` (true when not `[disabled]`, `aria-disabled="true"`, or inside a disabled fieldset) and `matches(ref, selector)` (true when the element matches the CSS selector).

#### Scenario: Playwright session evaluates enabled and matches
- **WHEN** a page contains `<button class="sku sold-out" disabled>Red</button>` and `<button class="sku">Blue</button>`
- **THEN** `isEnabled` returns `false` for Red and `true` for Blue, and `matches(ref, ".sold-out")` returns `true` for Red and `false` for Blue
