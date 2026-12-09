# control-flow Specification

## Purpose

Provides composable control-flow steps (`each`, `if`/`else`, `call`), loop variable and index scoping (`$var`, `{index}`, `within: "$var"`), DOM condition evaluation, and reusable top-level `lists` so recipes can iterate interactive page states, branch on live DOM conditions, and scrape nested repeating structures.

## Requirements

### Requirement: Reusable top-level lists
A recipe MAY declare a top-level `lists` array of named structural list definitions (`name`, `selectors`, optional static `within` and `withinFingerprint`, optional `exclude`, optional `frame`, optional `fingerprint`). List names SHALL be unique kebab-case identifiers. A named list declaration SHALL NOT bind to a loop variable; dynamic loop scoping is applied by callers via `within: "$var"`.

#### Scenario: Root and relative named lists validate
- **WHEN** a recipe declares `lists` with `companies` (with `within` `#results` and `selectors` `:scope > .co-card`) and `jobs` (with `selectors` `.job-row` and `exclude` `.archived`)
- **THEN** validation succeeds and both lists may be referenced by `each`, `if`, `paginate`, and `tables`

#### Scenario: Duplicate list names are rejected
- **WHEN** two entries in `lists` share the name `sku-options`
- **THEN** validation fails naming `sku-options`

### Requirement: Each loop step
A step with `kind: "each"` SHALL iterate elements from a named `list` or inline list definition, binding `as` (`$<as>`) and optional 0-based `index` (`{<index>}`), optionally scoped via `within: "$<parentVar>"`, and executing a non-empty `do` step list. On each iteration `i`, the runner SHALL re-resolve the list and select element `i` rather than reusing stale handles across DOM mutations. When `optional: true`, 0 matched items SHALL skip `do` without failing.

#### Scenario: Iterate SKU options with in-place DOM mutation
- **WHEN** an `each` step iterates `list: "sku-colors"` with `as: "color"`, `index: "ci"`, and `do` clicks `$color`, waits, and extracts `variants`
- **THEN** the runner re-resolves `sku-colors` on each iteration `0..N-1`, clicks element `i`, waits, extracts with `$color` and `{ci}` in scope, and finishes after all `N` elements

#### Scenario: Nested each scoped inside parent loop element
- **WHEN** an outer `each` binds `as: "company"` over `companies` and an inner `each` iterates `list: "jobs"` with `within: "$company"` and `as: "job"`
- **THEN** for each company card, the inner loop resolves `jobs` strictly inside that company element and both `$company` and `$job` are in scope inside the inner `do`

#### Scenario: Optional each with zero matches skips cleanly
- **WHEN** an `each` step has `optional: true` and its list matches 0 elements
- **THEN** the loop completes with 0 iterations and does not fail the run

#### Scenario: Out-of-scope within variable is rejected
- **WHEN** an `each` step sets `within: "$company"` outside any enclosing `each` that binds `as: "company"`
- **THEN** validation fails naming `$company` and the step path

#### Scenario: Shadowing an active loop or recipe variable is rejected
- **WHEN** a nested `each` reuses an `as` or `index` name already bound by an enclosing `each` or declared in `vars`
- **THEN** validation fails naming the conflicting identifier

### Requirement: Conditional if/else step
A step with `kind: "if"` SHALL evaluate a `condition` against the live page and active loop scope, execute `then` (a non-empty step list) when true, and execute optional `else` (a non-empty step list) when false. Unresolved targets in predicates SHALL evaluate to `false` without failing the run.

#### Scenario: Fallback when product has no options
- **WHEN** an `if` step evaluates `{ kind: "exists", list: "sku-colors" }` with `then` looping over `sku-colors` and `else` extracting `variants` directly
- **THEN** on a product page with 0 `sku-colors`, `else` executes and extracts the default variant row

#### Scenario: Expand per-company hidden jobs
- **WHEN** inside `each $company`, an `if` step evaluates `{ kind: "exists", target: <See all jobs>, within: "$company" }`
- **THEN** `then` runs only for company cards that contain a `"See all jobs"` link

### Requirement: DOM condition predicates and combinators
An `if` `condition` SHALL support atomic predicates (`exists`, `visible`, `enabled`, `disabled`, `matches`, `text`, `attr`, `count`) over targets, lists, or `$var` references (with optional `within: "$var"`), composed with short-circuiting `and`, `or`, and `not` combinators.

#### Scenario: Skip disabled or sold-out option inside loop
- **WHEN** an `if` step inside `each $color` evaluates `{ kind: "and", conditions: [ { kind: "not", condition: { kind: "matches", ref: "$color", selector: ".sold-out" } }, { kind: "enabled", ref: "$color" } ] }`
- **THEN** `then` runs only for enabled, non-sold-out options and sold-out options are skipped

#### Scenario: Count and attribute predicates evaluate cleanly
- **WHEN** a condition checks `{ kind: "count", list: "jobs", within: "$company", op: "gt", value: 0 }` or `{ kind: "attr", ref: "$opt", name: "data-stock", op: "not-equals", value: "0" }`
- **THEN** the evaluator compares the resolved count or attribute value and returns the boolean result

### Requirement: Call step for reusable flows
A step with `kind: "call"` SHALL declare `flow: "<name>"` referencing a non-reactive (reusable) flow declared under `flows`. Executing `call` SHALL run that flow's steps in the current execution context (preserving active loop variables and index bindings). Validation SHALL reject calls to unknown flows, reactive flows, and recursive call cycles.

#### Scenario: Call a reusable flow from inside a loop
- **WHEN** a step `{ "kind": "call", "flow": "wait-price-settle" }` runs inside an `each` loop
- **THEN** `wait-price-settle`'s steps execute in order and return control to the next step of the loop

#### Scenario: Calling a reactive flow or cycle is rejected
- **WHEN** a `call` step references a flow that declares `trigger`, or flow `a` calls `b` which calls `a`
- **THEN** validation fails naming the offending flow
