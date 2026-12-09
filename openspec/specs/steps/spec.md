# steps Specification

## Purpose

Defines recorded user actions that a run replays before extracting: what a step is, when it runs, how its target is resolved and healed, what happens when it cannot run, and how replay is reported.

## Requirements

### Requirement: Step kinds
A step SHALL be one of:
- `click`: resolve the target and click it.
- `fill`: resolve the target and set its value according to the element, as defined in "Fill by element kind". The value MAY reference template variables as `{name}`, substituted with the run's variable values. It MAY have `pickOption`, a boolean (default `false`, omitted when saved as `false`), instructing the runner to click the matching visible `role="option"` after typing into an editable combobox.
- `press`: press the named key (`Enter`, `Escape`, `Tab`, or a single character) on the target when given, else on the focused element.
- `wait`: wait for the given milliseconds, or until the target resolves, bounded by the step timeout or navigation timeout.
- `await-user`: wait for the user until the target appears or disappears, as defined by the flows capability.
- `download`: with a target, resolve and click it, then wait for the download the click starts; without a target, wait for a download already in progress in the step's window or one that starts there within the step timeout or navigation timeout. The file SHALL be saved as defined in "Download step".
- `agent`: hand a goal to a language model that acts on the step's window through the agent-step capability. It SHALL have `goal`, a non-empty string that MAY reference template variables. It MAY have:
  - `llm`, the name of an LLM entry;
  - `maxTurns`, a positive integer, default 20;
  - `scope`, either `page` (the default) or `site`;
  - `until`, one of `download`, `appears`, or `disappears`;
  - `target`, the element whose presence ends the step, required with `until` `appears` or `disappears` and rejected otherwise;
  - `value`, the file name to save a download as, as for `download`;
  - `submit`, one of `ask` (the default), `allow`, or `stop`, as defined by the agent-step capability's "Submit confirmation".

`click`, `fill`, and `await-user` SHALL require a target; `download` MAY have one; `agent` SHALL have one exactly when its `until` is `appears` or `disappears`. `fill` and `press` SHALL require a value. `wait` SHALL have a target or a numeric value. `await-user` SHALL have `until`, either `appears` or `disappears`. `download` MAY have a `value`, the file name to save as, which MAY reference template variables. `pickOption` SHALL be rejected on any kind but `fill`, naming the step. `goal`, `llm`, `maxTurns`, `scope`, and `submit` SHALL be rejected on any kind but `agent`, naming the step. `scope` SHALL accept only `page` or `site`; `submit` SHALL accept only `ask`, `allow`, or `stop`. A variable used in `goal` SHALL be declared like one used in a step value.

Every step MAY have:
- `window`: `same` (default) or `popup`, as defined by the flows capability
- `optional`: a boolean, default false
- `timeoutMs`: a positive integer in milliseconds overriding the run's timeout (or guard budget for `await-user`) for this step
- `label`: a string

#### Scenario: Type with a variable
- **WHEN** a `fill` step has value `{query}` and the run has `query=mouse`
- **THEN** the target receives the text `mouse`

#### Scenario: Fill a native select by label
- **WHEN** a `fill` step targets a `select` with value `Peru` and the option labeled `Peru` has value `PE`
- **THEN** the option `PE` is selected

#### Scenario: Wait for a target
- **WHEN** a `wait` step targets the product list and the list appears after 800 milliseconds
- **THEN** the step completes once the list resolves

#### Scenario: Download step with a target
- **WHEN** a `download` step targets the "Export PDF" button and the click starts a download of `report.pdf`
- **THEN** the step completes once the file is saved as `report.pdf` in the download directory

#### Scenario: Agent step validates
- **WHEN** a flow has a step `{ "kind": "agent", "goal": "Download the PDF for {title}", "until": "download", "maxTurns": 10 }` and `title` is declared
- **THEN** the recipe validates with `scope` `page`

#### Scenario: Agent step with a target and no condition
- **WHEN** an `agent` step declares a `target` and `until` `download`
- **THEN** validation fails naming the step and saying an agent step has a target only with until appears or disappears

#### Scenario: Agent step until appears
- **WHEN** an `agent` step has `goal` "Send the contact form", `scope` `site`, `until` `appears`, and a target for the thank-you banner
- **THEN** the recipe validates

#### Scenario: Agent until appears without a target
- **WHEN** an `agent` step has `until` `appears` and no target
- **THEN** validation fails naming the step and saying it needs a target for until appears

#### Scenario: Unknown agent scope
- **WHEN** an `agent` step has `scope` `domain`
- **THEN** validation fails naming the step and the accepted values `page` and `site`

#### Scenario: Agent submit policy
- **WHEN** an `agent` step has `submit` `stop`
- **THEN** the recipe validates

#### Scenario: Submit on a click
- **WHEN** a `click` step declares `submit` `allow`
- **THEN** validation fails naming the step and `submit`

#### Scenario: Goal on a click
- **WHEN** a `click` step declares `goal`
- **THEN** validation fails naming the step and `goal`

#### Scenario: Per-step timeout validates on non-await-user steps
- **WHEN** a `wait`, `click`, `fill`, `press`, `download`, or `agent` step sets `timeoutMs: 5000`
- **THEN** recipe validation succeeds and preserves `timeoutMs`

#### Scenario: Invalid per-step timeout is rejected
- **WHEN** a step sets `timeoutMs: 0` or `timeoutMs: -100`
- **THEN** recipe validation fails naming the step's `timeoutMs` field

#### Scenario: Replay honors per-step timeout
- **WHEN** a `wait` step with a target sets `timeoutMs: 1500` and the run's navigation timeout is `30000` and the target never resolves
- **THEN** the step times out after approximately `1500` milliseconds rather than `30000`

#### Scenario: Optional await-user skips on timeout
- **WHEN** an `await-user` step sets `optional: true` and `timeoutMs: 500` and the condition is not satisfied before the timeout expires
- **THEN** the step is skipped and reported as `step.skipped`, and the flow continues without failing the run

#### Scenario: pickOption rejected on non-fill step
- **WHEN** a `click` step declares `pickOption: true`
- **THEN** recipe validation fails naming the step and `pickOption`

#### Scenario: False pickOption omitted on save
- **WHEN** a `fill` step has `pickOption: false` and the recipe is serialized by `saveRecipe`
- **THEN** the saved step object does not contain a `"pickOption"` key

### Requirement: Control-flow and data step kinds
In addition to action steps (`click`, `fill`, `press`, `wait`, `await-user`, `download`, `agent`), the unified step grammar SHALL support `extract` (`table`), `each`, `if`, `paginate`, and `call` steps. Any control-flow or data step MAY set `disabled: true` (skipping the step and its nested body without acting) and an optional `label`.

#### Scenario: Disabled control-flow step skips its entire body
- **WHEN** an `each` or `if` step sets `disabled: true`
- **THEN** the runner skips the step and none of its nested steps execute

### Requirement: Target resolution and healing
A step's `target` SHALL be either a selector target (`selectors`, optional `fingerprint`, optional `frame`, optional `within: "$<var>"`) or a direct loop-element reference (`{ ref: "$<var>" }`). Direct `$<var>` references bind directly to the enclosing `each` loop's current element without healing. Selector targets resolve through the healing ladder (scoped to `$<var>` when `within: "$<var>"` is set), promote healed selectors on write-back, and reuse settled selectors within a run.

#### Scenario: Consent button renamed
- **WHEN** the stored candidates for the consent button fail and the fingerprint matches the new button
- **THEN** the step clicks the new button and the step target in its flow is promoted on write-back

#### Scenario: Click directly targets loop element
- **WHEN** a `click` step inside `each $opt` has `target: { ref: "$opt" }`
- **THEN** the runner clicks the current `$opt` element directly

#### Scenario: Click resolves selector within parent loop element
- **WHEN** a `click` step inside `each $company` has `target: { selectors: [...], within: "$company" }`
- **THEN** the runner resolves the target strictly inside the current `$company` element and clicks it

#### Scenario: Step referencing out-of-scope loop variable is rejected
- **WHEN** a `click` step sets `target: { ref: "$opt" }` or `within: "$opt"` outside any enclosing `each $opt` loop
- **THEN** validation fails naming `$opt` and the step path

### Requirement: Optional and required steps
When a step's target cannot be resolved, an `optional` step SHALL be skipped and reported; a required step SHALL fail the run with reason `missing-required` naming the step, and the process SHALL exit 3. A `wait` step with a target that never resolves within the timeout SHALL follow the same rule.

#### Scenario: Banner absent
- **WHEN** an optional consent click finds no button
- **THEN** the run continues and the report marks the step skipped

#### Scenario: Search box gone
- **WHEN** a required `type` step finds no input
- **THEN** the run exits 3 and stderr names the step

### Requirement: Navigation caused by a step
When a step causes a navigation of the main window, the runner SHALL wait for the new page to settle, check guards, and continue with the next block or step on the new page. A navigation inside a popup SHALL be waited for in that popup.

#### Scenario: Search submits to a results page
- **WHEN** a `fill` step and a `press` Enter step lead to `/search?q=mouse`
- **THEN** the next `extract` block reads `/search?q=mouse`

### Requirement: Step reporting
The runner SHALL emit `step.replayed` after each completed step, with its flow name, index, kind, and healing outcome, and `step.skipped` for skipped optional steps. For an `agent` step both events SHALL carry the `agent` transcript defined by the agent-step capability's "Agent reporting". The run report SHALL list each step under its flow run with kind, outcome (`ok`, `healed`, `skipped`, `failed`), and the page number it ran on, and for an `agent` step its transcript. The stderr summary SHALL mention skipped steps when there are any.

#### Scenario: Report with one healed step
- **WHEN** a flow replays two steps and the first heals
- **THEN** the report lists step 0 of that flow as `healed` and step 1 as `ok`

#### Scenario: Report with an agent step
- **WHEN** a flow runs an agent step that ends with a download after three turns
- **THEN** the report lists the step as `ok` with `turns` 3 and `end` `download`

### Requirement: Fill by element kind
A `fill` step SHALL act on its resolved target by kind, checked in this order:
- **File:** an `input[type=file]` SHALL receive the files named by the value. The value is a path list as defined by the variables capability.
- **Element that opens a file chooser:** any other element, when the value comes only from a `path` variable, SHALL be clicked, and the file chooser that opens within 5 seconds SHALL receive the files. When no chooser opens, the step counts as unresolved and fails with the missing-chooser reason (without claiming the target element was not found).
- **Checkbox, switch, or radio:** an `input[type=checkbox|radio]`, or an element with role `checkbox`, `switch`, or `radio`. The value SHALL be `true` or `false`; the element SHALL be clicked only when its checked state differs. `false` on a radio SHALL be an error naming the step.
- **Native `select`:** the option whose value or visible label equals the value SHALL be chosen. For a multiple select, a value with `\n` separators SHALL choose each listed option.
- **Combobox:** an element with role `combobox`, or an input with `aria-autocomplete` or a `list` attribute:
  - When the element is editable (`input`, `textarea`, or `contenteditable`) and `pickOption` is not `true`, it SHALL be cleared and typed into like a text-like input without waiting for or clicking any `role="option"`.
  - When `pickOption` is `true`, or when the element is non-editable (such as a `button` or `div` with `role="combobox"`), it SHALL be cleared and typed into (or clicked and typed into if non-editable), and then the visible element with role `option` whose accessible name equals the trimmed value (exact, case-sensitive) SHALL be clicked, waiting up to the step timeout (or navigation timeout when unset). When none appears, the step counts as unresolved and fails with the missing-option reason (without claiming the target element was not found).
- **OTP boxes:** an input with `maxlength` 1 and a value longer than one character. The input SHALL be focused and the value typed character by character with key presses, so the page moves focus between boxes.
- **Text-like:** any other input, textarea, or contenteditable element SHALL be cleared and typed into. The page SHALL receive the input and change events a user's typing produces, so controlled inputs of script frameworks keep the value.

#### Scenario: Controlled input keeps the value
- **WHEN** a `fill` step types `Ada` into an input whose value a script framework controls
- **THEN** after the step the input and the framework's state both hold `Ada`

#### Scenario: Checkbox already checked
- **WHEN** a `fill` step with value `true` targets a checked checkbox
- **THEN** the checkbox is not clicked and stays checked

#### Scenario: Combobox option
- **WHEN** a `fill` step with value `Lima` and `pickOption: true` targets a combobox whose listbox shows `Lima` after typing
- **THEN** the `Lima` option is clicked and the combobox shows `Lima`

#### Scenario: Editable combobox without pickOption types plain text
- **WHEN** a `fill` step with value `LiFePO4 12.8V 100Ah` and no `pickOption` targets an `<input role="combobox" aria-autocomplete="list">` whose dropdown shows lowercase suggestions
- **THEN** the input receives `LiFePO4 12.8V 100Ah` and the step succeeds immediately without waiting for or clicking any option

#### Scenario: Non-editable combobox always clicks matching option
- **WHEN** a `fill` step with value `Lima` and no `pickOption` targets a `<div role="combobox">` whose listbox shows `Lima` after clicking and typing
- **THEN** the `Lima` option is clicked

#### Scenario: Missing combobox option reports missing option without claiming target was not found
- **WHEN** a required `fill` step with `pickOption: true` and value `Quito` targets a combobox that shows no matching option within its timeout
- **THEN** the run fails with reason `missing-required`, the error states that no matching option appeared within the timeout, and the error does not say `found no element`

#### Scenario: OTP boxes
- **WHEN** a `fill` step with value `482913` targets the first of six one-character boxes
- **THEN** each box holds one digit in order

#### Scenario: Upload through a button
- **WHEN** a `fill` step with `{video}` targets a "Select file" button whose click opens a file chooser
- **THEN** the chooser receives the file and the page shows its name

### Requirement: Download step
A `download` step SHALL wait for one download, bounded by the navigation timeout, and save it in the download directory. A download that the step's window started before the step and that no earlier `download` step took SHALL count as in progress, so a targetless `download` step after a navigation that downloaded takes that file. The saved name SHALL be the step `value` with variables substituted when given, else the name the server suggests. When a file of that name exists, the step SHALL save as `name (1).ext`, `name (2).ext`, and so on, and SHALL NOT overwrite. A step value that resolves to an empty name, or a name holding `/`, SHALL fail the step naming the value.

When no download starts within the timeout, or the download fails or is cancelled, the step SHALL fail naming the step and the reason. An `optional` `download` step SHALL be skipped instead.

#### Scenario: Recipe URL starts the download
- **WHEN** the recipe URL is `https://docs.google.com/presentation/d/{id}/export/pdf` and the sequence is one flow with a targetless `download` step valued `{id}.pdf`
- **THEN** the run saves `<id>.pdf` in the download directory and succeeds

#### Scenario: No download starts
- **WHEN** a targetless `download` step runs and no download starts within the navigation timeout
- **THEN** the run fails with exit 1 naming the step and saying no download started

#### Scenario: Name taken
- **WHEN** `report.pdf` already exists in the download directory and a step saves `report.pdf`
- **THEN** the file is saved as `report (1).pdf` and the existing file is unchanged

### Requirement: Disabled steps
Any step MAY set `disabled: true`. It SHALL default to `false` and SHALL be omitted when a recipe is saved with it `false`, so recipes without disabled steps keep their shape. During flow replay, the runner SHALL skip any step with `disabled: true` without resolving its target, acting on the page, or invoking a language model, and SHALL emit `step.skipped` with note `"disabled"`. A disabled required step SHALL NOT fail the run.

#### Scenario: Disabled step is skipped during replay
- **WHEN** a flow contains a required `agent` step with `disabled: true` followed by an enabled `click` step
- **THEN** the runner skips the `agent` step without calling the LLM, emits `step.skipped` with note `"disabled"`, and executes the `click` step

#### Scenario: False disabled flag omitted on save
- **WHEN** a recipe with enabled steps is serialized by `saveRecipe`
- **THEN** no step object contains a `"disabled"` key

### Requirement: Step identity and provenance
A step MAY declare:
- `id`: a non-empty identifier matching `/^[A-Za-z0-9_-]+$/`, unique among steps within the same flow.
- `generatedBy`: a non-empty identifier matching `/^[A-Za-z0-9_-]+$/` on any non-`agent` step, naming the `id` of the `agent` step from which it was generated.

Validation SHALL reject duplicate `id` values within the same flow and SHALL reject `generatedBy` on an `agent` step, naming the flow and step index. A non-`agent` step whose `generatedBy` does not match any remaining step `id` in the flow SHALL remain valid so deleting a disabled `agent` step never invalidates the recipe. Steps carrying `generatedBy` SHALL execute, heal, and remain editable identically to hand-recorded steps.

#### Scenario: Duplicate step id rejected
- **WHEN** two steps in the same flow both set `id: "ag-1"`
- **THEN** recipe validation fails naming the flow and the duplicate step index

#### Scenario: Orphaned generatedBy remains valid
- **WHEN** a `click` step has `generatedBy: "ag-1"` and no step in the flow has `id: "ag-1"`
- **THEN** recipe validation succeeds and the `click` step runs normally

### Requirement: Parameterized step target selectors
Before resolving a step's `target`, the runner SHALL substitute every `{name}` placeholder in each selector candidate's `value` using declared recipe `vars` and enclosing loop `index` variables. Unless a variable is declared `raw: true`, values SHALL be escaped for the candidate's selector strategy (`css`/`class` string escaping, `xpath` literal escaping, `role`/`text` exact string preservation). A missing variable value SHALL fail the run naming the variable.

#### Scenario: Role selector with variable resolves dynamically
- **WHEN** a `click` step has target candidate `role` with value `link|{title}` and `title` is `"Senior Staff Engineer"`
- **THEN** the runner resolves `role` `link|Senior Staff Engineer` and clicks that link

#### Scenario: CSS selector auto-escapes quotes unless raw
- **WHEN** a `click` step has target candidate `css` with value `a[data-title="{title}"]` and `title` is `Senior "Staff" Engineer` (not `raw`)
- **THEN** the runner escapes the quotes as `a[data-title="Senior \"Staff\" Engineer"]` before querying the DOM

#### Scenario: Raw variable is substituted verbatim into selector
- **WHEN** a variable `expr` is declared `raw: true` with value `[data-id="7"]` and a `css` candidate is `a{expr}`
- **THEN** the runner evaluates `a[data-id="7"]` without escaping

#### Scenario: Loop index interpolated in step value
- **WHEN** a `download` step inside `each $tab (index: ti)` sets `value: "tab-{ti}.pdf"`
- **THEN** validation succeeds and iteration 2 saves `tab-2.pdf`

### Requirement: Wait step conditions
A `wait` step SHALL support five modes, bounded by the step's `timeoutMs` when set else the run's navigation timeout:
- **Delay (ms)**: no `until` and no `target`, with `value` a non-negative integer string in milliseconds. The runner SHALL sleep for `Number(value)` milliseconds.
- **Element appears** (`until: "appears"`, or `until` omitted when `target` is set): requires `target` and rejects `value`. The runner SHALL poll until the target resolves to a visible element in the step's window (and frame, if set).
- **Element disappears** (`until: "disappears"`): requires `target` and rejects `value`. The runner SHALL poll until no element matching the target is present and visible in the step's window (and frame, if set); an element that is detached or CSS-hidden (`display: none`, `visibility: hidden`, `opacity: 0`, or zero layout box) SHALL count as disappeared.
- **Network idle** (`until: "networkidle"`): rejects `target` and `value`. The runner SHALL wait for the step's window to reach Playwright `networkidle` within the step's timeout.
- **Response URL** (`until: "response"`): rejects `target` and requires `value` to be a valid regular expression string. The runner SHALL wait for an HTTP response in the step's window whose URL matches `new RegExp(value)` within the step's timeout.

Validation SHALL reject invalid `until` values on `wait` (accepting only `appears`, `disappears`, `networkidle`, or `response`), SHALL reject `networkidle` and `response` on non-`wait` steps, SHALL reject invalid regex patterns in `value` for `until: "response"`, and SHALL reject mismatched `target`/`value` combinations, naming the flow and step index.

When a `wait` step's condition is not satisfied within its timeout, an `optional: true` step SHALL be skipped and reported as `step.skipped`, and a required step SHALL fail the run with reason `missing-required` naming the step.

#### Scenario: Wait until spinner disappears
- **WHEN** a `wait` step has `until: "disappears"` targeting `css=.search-spinner`, and `.search-spinner` is initially visible then hidden via `display: none` after 400ms
- **THEN** the step completes once `.search-spinner` becomes hidden

#### Scenario: Wait until networkidle
- **WHEN** a `wait` step has `until: "networkidle"` and `timeoutMs: 8000`, and an XHR search request completes after 3.5 seconds
- **THEN** the step waits until the network is idle and completes without being capped by `settle()`'s 2-second idle limit

#### Scenario: Wait until response URL matches regex
- **WHEN** a `wait` step has `until: "response"` and `value: "/api/search\\?q="`
- **THEN** the step completes once a response whose URL matches `/api/search\?q=` arrives, even if unrelated background requests remain active

#### Scenario: Invalid regex on wait response fails validation
- **WHEN** a `wait` step has `until: "response"` and `value: "[unclosed"`
- **THEN** recipe validation fails naming the flow, step index, and invalid regex

#### Scenario: Optional wait skips on timeout
- **WHEN** a `wait` step has `until: "networkidle"`, `timeoutMs: 1000`, and `optional: true`, and network requests do not become idle within 1000ms
- **THEN** the runner skips the step, emits `step.skipped`, and continues executing the flow
