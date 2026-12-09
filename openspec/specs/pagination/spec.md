# pagination Specification

## Purpose

Defines how a run advances from one page of results to the next for each pagination kind, when it stops, how rows from different pages are deduplicated, and what the run reports about pages.

## Requirements

### Requirement: Pagination kinds
The runner SHALL advance pages according to the paginate block's `kind`:
- `url`: the page number is the template variable named by `param.name`, starting at `param.start` and incremented by `param.step` for each page. The runner fills the variable itself and navigates to the resulting URL. When the URL template has no such variable, the runner SHALL set it as a query parameter instead. A user-supplied value for that variable SHALL be used as the start instead.
- `next`: after running the page's `do` blocks, the runner resolves `target`, clicks it, waits for the page to settle, and runs `do` again.
- `more`: after running `do`, the runner resolves `target`, clicks it, and waits for the driving table's item count to grow or the target to disappear. It then runs `do` again, with every item table extracting only the items beyond its previous count.
- `scroll`: after running `do`, when `target` is set, the runner resolves and scrolls that element to its bottom (stopping with `target-missing` if unresolved); otherwise it scrolls the document window to its bottom; then it waits for the driving table's item count to grow and runs `do` again on the items beyond the previous count. When the count does not grow within the wait, the run stops.

#### Scenario: url kind fills the page variable
- **WHEN** the recipe url is `/catalog?paginate=url&page={n}`, and the paginate block has param `n` start 1 step 1 and limit 3
- **THEN** the runner navigates to pages 1, 2, and 3 in order

#### Scenario: next kind clicks through
- **WHEN** the paginate kind is `next` and the target resolves on pages 1 and 2 but not on page 3
- **THEN** three pages are extracted and the run stops after page 3

#### Scenario: more kind extracts growth only
- **WHEN** the first page shows 8 items and clicking the target adds 8 more
- **THEN** page 2 contains exactly the 8 new items with `_page` 2 and `_index` 0 to 7

#### Scenario: scroll kind without target scrolls the window
- **WHEN** the paginate kind is `scroll` and no `target` is configured
- **THEN** the runner scrolls the document window to the bottom and extracts newly loaded items

#### Scenario: scroll kind with target scrolls the target container
- **WHEN** the paginate kind is `scroll` and `target` matches a scrollable container element whose scroll event appends new items
- **THEN** the runner scrolls that container element to its bottom (`scrollTop = scrollHeight`) and extracts newly loaded items

#### Scenario: scroll kind stops when configured target is missing
- **WHEN** the paginate kind is `scroll`, a `target` is configured, and the target cannot be resolved on the page
- **THEN** the run stops with stop reason `target-missing` without falling back to window scrolling

#### Scenario: scroll kind stops when nothing loads
- **WHEN** scrolling to the bottom does not increase the item count within the wait
- **THEN** the run stops with the pages extracted so far

### Requirement: Limits
The paginate block's `limit` SHALL bound the number of pages: `1` means one page, an integer N means at most N pages, and `all` means until a stop rule fires. A command line override SHALL replace the limit for that run. `all` SHALL be additionally capped by a maximum page count (default 500) that the user may change. Hitting the cap SHALL stop the run with a warning, not an error.

#### Scenario: Limit reached
- **WHEN** limit is 2 and the site has 3 pages
- **THEN** exactly 2 pages are extracted and the run succeeds

#### Scenario: Cap on all
- **WHEN** limit is `all`, the cap is 2, and the site has 3 pages
- **THEN** 2 pages are extracted and stderr warns that the cap was hit

### Requirement: Stop rules
The runner SHALL always stop:
- when the limit is reached
- for `next` and `more`, when the target cannot be resolved or is disabled (`disabled` attribute, `aria-disabled="true"`, or an anchor without `href`)
- when the driving table resolves zero item containers on a page. A page whose driving containers were all dropped for missing required fields SHALL NOT count as such an empty page.
- when a page's URL and driving first row both equal the previous page's, as a loop guard

Additionally, each enabled rule in `stopRules` SHALL stop the run, evaluated on the driving table:
- `no-new-items`: a page yields zero driving table rows after dropping rows with missing required fields and after dedup.
- `first-item-repeats`: the first extracted row of the driving table on a page, before dropping, equals the first row of the previous page on the key field.
- `target-missing`: implied for `next` and `more`; a no-op for other kinds.

#### Scenario: Last page repeats
- **WHEN** the site serves page 3 again for every page beyond 3 and `first-item-repeats` is enabled
- **THEN** the run stops after page 3 and reports the stop reason

#### Scenario: Loop guard without rules
- **WHEN** no stop rules are enabled, limit is `all`, and page 4 has the same URL and first row as page 3
- **THEN** the run stops after page 4 with reason `loop`

#### Scenario: Page with only dropped rows
- **WHEN** no stop rule is set and page 2 has 8 containers whose rows were all dropped for a missing required field
- **THEN** the run advances to page 3

#### Scenario: Secondary table empty does not stop
- **WHEN** `no-new-items` is set, and page 2 yields 8 new `products` rows (the driving table) and 0 `questions` rows
- **THEN** the run continues to page 3

### Requirement: Dedup across pages
Rows of each list-backed table SHALL be deduplicated across pages by its `key` field (or a hash of all field values). `Per extract` tables without a `key` SHALL NOT be deduplicated; a row whose key was already emitted for its table SHALL be dropped and counted per table. On growing pages (`scroll` and `more`), `paginate` SHALL propagate `fromIndex` of its `driving` list or table so nested `each` loops over that list iterate only newly added items (`fromIndex..count-1`).

#### Scenario: Overlapping pages
- **WHEN** page 2 repeats 2 items from page 1 and `url` is the key
- **THEN** those 2 rows are dropped and the report counts 2 duplicates

#### Scenario: Same heading on every page
- **WHEN** the table `page` has a `heading` field with the same text on pages 1 and 2
- **THEN** both `page` rows are emitted

#### Scenario: Keys are per table
- **WHEN** `products` and `questions` both have a `title` field and a `questions` title equals a `products` title
- **THEN** neither row is dropped

#### Scenario: Infinite scroll does not re-click earlier companies
- **WHEN** `paginate` (`mode: "scroll"`, `driving: "companies"`) sees 10 companies on page 1 and scrolls to reveal 20 total companies on page 2
- **THEN** `each $company in companies` processes indices `0..9` on page 1 and indices `10..19` on page 2 without re-visiting `0..9`

### Requirement: Page numbering and streaming
Rows SHALL carry `_page` as the 1-based page number in extraction order and `_index` as the 0-based position within that page after dropping rows with missing required fields and after dedup. Rows of a page SHALL be emitted as soon as that page is extracted, before the runner advances, so streaming output survives a later failure.

#### Scenario: Failure on a later page
- **WHEN** page 3 times out during a JSONL run
- **THEN** stdout already contains every row from pages 1 and 2 and the exit code is 1

#### Scenario: Index after a drop
- **WHEN** page 1 has 4 containers and container 1 is dropped for a missing required field
- **THEN** the emitted rows carry `_index` 0, 1, and 2

### Requirement: Delay between pages
The runner SHALL wait the paginate block's `delayMs` between finishing a page and advancing, overridable per run. The delay SHALL NOT apply before the first page.

#### Scenario: Delay applied
- **WHEN** `delayMs` is 500 and 3 pages are extracted
- **THEN** the run takes at least 1 second longer than the same run with delay 0

### Requirement: Pagination target healing
The paginate block's target SHALL be resolved through the healing ladder like a field, with promotion and write-back on success. A healed target SHALL be reported in the run report and counted as healed.

#### Scenario: Next link healed
- **WHEN** the stored next-link candidates fail and the fuzzy rung finds the link by fingerprint
- **THEN** the run advances and the paginate block's `target` is promoted on write-back

### Requirement: Pagination reporting
The run report SHALL include `pageCount`, `duplicateCount`, `stopReason` among `limit`, `cap`, `target-missing`, `no-new-items`, `first-item-repeats`, `loop`, `no-growth`, `none`, and per page the URL and row count. A `page.advanced` event SHALL be emitted before each navigation with the page number and kind, and a `pagination.stopped` event with the reason.

#### Scenario: Report after three pages
- **WHEN** a `url` run extracts 3 pages and stops on the limit
- **THEN** the report shows `pageCount` 3, `stopReason` `limit`, and three page entries

### Requirement: Paginate block
Pagination SHALL be a composable control-flow step `{ "kind": "paginate", "mode": "url" | "next" | "more" | "scroll", ... }` in the unified step tree with `target`, `param`, `limit` (default `1`), `stopRules` (default `[]`), `delayMs` (default `0`), optional `timeoutMs`, optional `driving` (naming a declared `list` or `table`, defaulting to the first list-backed `table` extracted or named `list` iterated in `do`), and a non-empty `do` list of any unified steps.

#### Scenario: Explicit driving table
- **WHEN** a paginate step extracts `products` and `questions` and sets `driving` to `questions`
- **THEN** `more` pagination counts `questions` containers to detect growth

#### Scenario: Paginate wrapping nested each loops validates
- **WHEN** a `paginate` step with `mode: "scroll"` and `driving: "companies"` wraps `each $company in companies` → `each $job in jobs within $company` → `extract jobs-out`
- **THEN** validation succeeds and the runner advances pages until `companies` stops growing or `limit` is reached

#### Scenario: Paginate inside a tab loop
- **WHEN** an `each $tab in tabs` step clicks `$tab` and runs a `paginate` (`mode: "next"`) step inside its body
- **THEN** each tab paginates independently from page 1 of that tab

### Requirement: Per-page timeout
When the paginate block sets `timeoutMs`, the runner SHALL use that timeout for per-page advancement across all pagination kinds (`url` next-page navigation, `next` target click and settle, `more` click and growth wait, and `scroll` scroll and growth wait). When `timeoutMs` is omitted, per-page advancement SHALL inherit the run's navigation timeout. Initial page 1 navigation SHALL always use the run's navigation timeout regardless of `paginate.timeoutMs`.

#### Scenario: Scroll pagination stops after custom timeoutMs when no new items load
- **WHEN** a `scroll` paginate block sets `timeoutMs` to `150` while the run navigation timeout is `30000`, and scrolling yields no new items
- **THEN** the runner stops with reason `no-growth` after approximately `150` ms rather than waiting `30000` ms

#### Scenario: More, next, and url pagination honor paginate timeoutMs
- **WHEN** a `more`, `next`, or `url` paginate block sets `timeoutMs` to `5000`
- **THEN** advancing from page 1 to page 2 uses `5000` ms as the page-advance timeout

#### Scenario: Unset paginate timeoutMs inherits run navigation timeout
- **WHEN** a paginate block omits `timeoutMs` and the run navigation timeout is `10000`
- **THEN** per-page advancement uses `10000` ms

#### Scenario: Initial page 1 navigation keeps run timeout
- **WHEN** a paginate block sets `timeoutMs` to `100` while the run navigation timeout is `5000`, and page 1 takes `300` ms to load
- **THEN** page 1 loads without timing out under the `5000` ms run timeout
