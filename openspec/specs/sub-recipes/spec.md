# sub-recipes Specification

## Purpose

Enables recipes to compose other standalone recipes through `type: "recipe"` fields so paginated lists and single-page tables can fetch detail pages or run var-driven sub-flows while keeping child recipes independently runnable.

## Requirements

### Requirement: Sub-recipe invocation in isolated detail tab
For each `type: "recipe"` field, the runner SHALL execute the referenced child recipe in a separate detail tab owned by the run, leaving the parent window's document and scroll state untouched. The runner MAY reuse the same detail tab across rows of the same field and SHALL close it when the parent run ends.

#### Scenario: Infinite scroll list preserves DOM while scraping details
- **WHEN** a parent recipe paginates via `scroll` and extracts a `type: "recipe"` field with `overrideUrl`
- **THEN** the runner opens each detail URL in a separate detail tab without navigating the parent tab, and subsequent scroll pages continue from the parent tab's current scroll position

#### Scenario: Single-page table invokes a sub-recipe
- **WHEN** a table without an `item` block declares a `type: "recipe"` field
- **THEN** the runner invokes the child recipe once for that page row in a detail tab and attaches the result to the row

### Requirement: Per-page post-dedup execution order
Within a table extraction, the runner SHALL resolve all non-recipe fields, drop rows missing required scalar fields, and apply cross-page deduplication before invoking `type: "recipe"` fields on the surviving rows. Completed page rows SHALL be emitted before pagination advances to the next page.

#### Scenario: Duplicate rows do not trigger sub-recipe runs
- **WHEN** page 2 yields 5 items where 2 are duplicates of page 1 by key
- **THEN** the runner invokes the sub-recipe only for the 3 surviving new rows and emits page 2 before advancing to page 3

#### Scenario: Dropped scalar rows do not trigger sub-recipe runs
- **WHEN** a row is dropped because a required `text` field is missing
- **THEN** the runner does not invoke any `type: "recipe"` field for that row

### Requirement: Explicit URL override for sub-recipes
When a `type: "recipe"` field sets `overrideUrl`, the runner SHALL resolve the target URL from either the named sibling field or the `href` of the field's picked element (resolved relative to the parent page URL) and navigate the child recipe directly to that URL instead of expanding the child's URL template. Missing child variables used only in the child's URL template SHALL NOT cause an error.

#### Scenario: Override URL from sibling url field
- **WHEN** a `type: "recipe"` field sets `overrideUrl: { field: "job_url" }` and the child recipe's URL is `https://work.test/jobs/{id}`
- **THEN** the runner navigates the detail tab to the row's `job_url` value without requiring `id` to be bound

#### Scenario: Override URL from picked element href
- **WHEN** a `type: "recipe"` field sets `overrideUrl: "element"` with selectors matching `<a href="/jobs/42">` on `https://work.test/list`
- **THEN** the runner navigates the detail tab to `https://work.test/jobs/42`

#### Scenario: URL-only variable is skipped while step variable is still required
- **WHEN** `overrideUrl` is active on a child recipe whose URL uses `{id}` and whose `click` step uses `{tab}`
- **THEN** `{id}` is skipped without error while `{tab}` is still resolved from `vars` or defaults

### Requirement: Variable binding into sub-recipes
A `type: "recipe"` field MAY declare `vars`, mapping each child variable name to a sibling field value (`{ field: "<name>" }`), a parent recipe variable (`{ var: "<name>" }`), or a static string literal. Resolved bindings SHALL be passed as the child run's variables, taking precedence over the child recipe's defaults.

#### Scenario: Passing sibling field, parent var, and static literal
- **WHEN** a parent row has `title: "Staff Eng"`, parent var `region: "us-west"`, and the field binds `title` from field `title`, `region` from var `region`, and `mode` to `"full"`
- **THEN** the child recipe runs with `title="Staff Eng"`, `region="us-west"`, and `mode="full"`

#### Scenario: Sibling field value is null for a required child var
- **WHEN** a required child variable is bound to a sibling field whose value on a row is `null`
- **THEN** the sub-recipe invocation for that row fails and follows the field's `optional` failure rule

### Requirement: Sub-recipe output shape mapping
The runner SHALL attach the child recipe's extracted data directly to the parent row under the `type: "recipe"` field's name: a single object when the child has one table without an `item` block, an array of row objects when the child has one table with an `item` block, or an object keyed by table name when the child has multiple tables.

#### Scenario: Single page-scoped detail table becomes an object
- **WHEN** a child recipe declares one table without an `item` block yielding `{ salary: "$180k", remote: true }`
- **THEN** the parent row's field value is `{ salary: "$180k", remote: true }`

#### Scenario: Single list table becomes an array
- **WHEN** a child recipe declares one table with an `item` block yielding 3 review rows
- **THEN** the parent row's field value is an array of those 3 row objects

#### Scenario: Multi-table child becomes a table-keyed object
- **WHEN** a child recipe declares tables `summary` (no `item`) and `reviews` (with `item`)
- **THEN** the parent row's field value is `{ summary: { ... }, reviews: [ ... ] }`

### Requirement: Sub-recipe failure, delay, and timeout handling
When a sub-recipe invocation fails or exceeds its `timeoutMs` (defaulting to the parent run's timeout), an `optional: true` field SHALL record `null` and continue, whereas an `optional: false` field SHALL drop the parent row and report the failure. When `delayMs` is set, the runner SHALL wait `delayMs` milliseconds between consecutive sub-recipe invocations for that field.

#### Scenario: Optional sub-recipe failure yields null
- **WHEN** an `optional: true` `type: "recipe"` field times out on row 2 of 5
- **THEN** row 2 is emitted with `null` for that field and rows 3 through 5 still run

#### Scenario: Required sub-recipe failure drops the row
- **WHEN** an `optional: false` `type: "recipe"` field fails on row 2 of 5
- **THEN** row 2 is dropped and reported, while rows 1, 3, 4, and 5 are emitted

#### Scenario: Delay between sub-recipe invocations
- **WHEN** a `type: "recipe"` field sets `delayMs: 500` and runs on 3 rows
- **THEN** the runner waits 500 ms before row 2 and before row 3, with no delay before row 1

### Requirement: Cycle and recursion depth protection
The runner SHALL track the active recipe call stack and fail with an explicit error if a cycle is encountered or if nesting depth exceeds the maximum depth cap (default 5).

#### Scenario: Runtime cycle is rejected
- **WHEN** recipe `a` invokes `b` and `b` invokes `a`
- **THEN** the run fails with an error naming the cycle `a -> b -> a`

#### Scenario: Excessive nesting depth is rejected
- **WHEN** nested sub-recipe calls exceed the maximum depth cap
- **THEN** the run fails with an error naming the depth limit and the active recipe chain
