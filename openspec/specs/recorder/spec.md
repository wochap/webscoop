# recorder Specification

## Purpose

Defines the interactive recording session in which a user opens a page, picks elements, confirms inferred items, edits fields and pagination, test runs, and saves a recipe. The recorder produces recipes; it never runs unattended.

## Requirements

### Requirement: Recording session opens the page with recorder UI
Starting a recording session SHALL open the target URL in a headed persistent browser profile, wait for the page to load, and inject the recorder UI: a picker overlay and a sidebar panel of fixed width 400 CSS pixels docked on the right. The page SHALL count as loaded when its `load` event has fired; the session MAY wait a bounded time for network activity to go idle after that, and a page that never goes idle SHALL NOT fail or end the session. The page content SHALL be pushed left by the panel width, not covered. The UI SHALL be injected again after every navigation within the session—including cross-origin navigations, renderer process swaps, and documents replaced in place—restoring the draft recipe state.

#### Scenario: Panel visible after load
- **WHEN** a recording session opens the playground catalog
- **THEN** the sidebar panel is visible on the right and the catalog remains fully visible to its left

#### Scenario: Page that never goes idle
- **WHEN** the target page keeps a request in flight indefinitely after `load`
- **THEN** the recorder is ready, the session is still open a minute later, and fields can be added and tested

#### Scenario: Navigation keeps the draft
- **WHEN** the user has two fields in the draft and follows a link within the page
- **THEN** the panel reappears on the new page with the same two fields

#### Scenario: Cross-process navigation still injects the recorder UI
- **WHEN** a recording session navigates from an initial blank document or one origin to a different origin that swaps browser renderer processes
- **THEN** the recorder sidebar and host bridge are injected into the new document and the session reports ready

#### Scenario: In-place document replacement restores the recorder UI
- **WHEN** a page replaces its document content in place after initial boot
- **THEN** the recorder UI re-mounts cleanly without leaving a stale detached panel state

### Requirement: Panel layout and sections
The panel SHALL be laid out, top to bottom, as: fixed header, collapsible Recipe, Steps (main step tree), Flows (reusable + reactive), Lists, Tables (tab bar + active table), Captures, and fixed footer. Header and footer SHALL stay fixed while content scrolls. Collapsed headers SHALL show one-line summaries (Recipe name/URL/vars, Steps summary/errors, Flows active/counts, Lists names/counts, Captures hint/count). Collapse state SHALL persist across navigations within a session and SHALL NOT be saved in the recipe.

#### Scenario: Sections in order
- **WHEN** the panel shows a draft with steps, two flows, a named list, tables `results` and `page`, and a capture `videos`
- **THEN** the panel shows, in order, the header, Recipe, Steps, Flows, Lists, Tables (`results` and `page`), Captures, and the footer

#### Scenario: Collapsed recipe summary
- **WHEN** the recipe is `google-com-search` with URL `https://www.google.com/search?q={query}` and `query` is `top llms`, and the user collapses the Recipe section
- **THEN** the section shows one line with `google-com-search` and the URL with a `query` chip holding `top llms`

#### Scenario: Collapse survives navigation
- **WHEN** the user collapses the Flows section and follows a link on the page
- **THEN** the panel reappears on the new page with the Flows section still collapsed

#### Scenario: Footer stays visible
- **WHEN** the active table has enough fields that the panel content scrolls
- **THEN** the header and the footer with the save control stay visible while the content scrolls

#### Scenario: Header shows the mode
- **WHEN** the active table `results` is a list with 11 containers
- **THEN** the table header reads `results` and "From list · 11 rows"

#### Scenario: Captures-only draft
- **WHEN** the draft has no flows, no tables, and a capture `videos`
- **THEN** the panel shows the Recipe, Steps, and Captures sections, the "Captures only" empty state naming `videos`, and a footer reading "0 tables · 1 capture"

### Requirement: URL template and variables
The session SHALL accept a URL template with `{name}` variables. Before opening, it SHALL prompt for a value for each variable that has no default, then open the substituted URL. Values SHALL be substituted as the runner does: fully URL-encoded, or unchanged for a raw variable (as defined in the recipe-format capability).

The expanded Recipe section SHALL show:
- the URL template as an editable text input, with each `{name}` variable highlighted inside it;
- below the input, a read-only rendered URL: the exact URL the template opens with the current values;
- a variables table with one row per variable, holding its name, its value, and a remove control, plus a control to add a variable;
- a "Use current page URL" control and a "Reopen" control.

A variable name SHALL be a letter or underscore followed by letters, digits, or underscores. Literal braces SHALL be written as `%7B` and `%7D`; the recorder SHALL NOT offer another escape syntax.

Template edits:
- A template edit SHALL be committed on Enter or when the input loses focus.
- A committed template that has a brace outside a `{name}` variable, including `{+name}`, or that does not form an absolute `http` or `https` URL once its variables are filled, SHALL be refused with an inline error, and the previous template SHALL stay in effect. The refusal SHALL use the same rule and message as the command line.
- A committed template that uses a new variable SHALL add that variable to the table with an empty value.

The variables table:
- It SHALL list every variable used by the template or by a `type` step value, plus any variable the user added that nothing uses yet.
- Each row SHALL say where the variable is used: "used in URL", "used in step N" for each `type` step whose value references it, "not in URL" when steps use it but the template does not, or "not used".
- Editing a value SHALL change the rendered URL at once, without navigating.
- Changing a variable between text and raw SHALL change the rendered URL at once, without navigating.
- Renaming a variable SHALL rename every `{old}` reference in the template and in `type` step values to `{new}`. A name that is invalid, or taken by another variable, SHALL be refused with an inline error.
- Removing a variable that nothing uses SHALL remove it at once. Removing a variable still used by the template or by a step SHALL first ask for confirmation, naming where it is used. Confirming SHALL replace each reference with the variable's current value (in the template URL-encoded, or unchanged for a raw variable; unchanged in step values), then remove the variable.
- A variable that nothing uses SHALL NOT be saved in the recipe.

"Use current page URL" SHALL set the template to the URL of the page that is open now. Each variable with a non-empty value whose value, in one of the forms below, appears exactly once in that URL SHALL be put back as `{name}`. For a raw variable, the unchanged value SHALL be tried. For any other variable, the URL-encoded form and the form encoding with `+` for spaces SHALL be tried first; when neither matches and the unchanged value differs from both, the unchanged value SHALL be tried, and a match SHALL also mark the variable raw. A variable bound outside the recipe SHALL NOT be marked raw this way, and SHALL be left out of the template when only its unchanged value matches. Other variables SHALL be left out of the template.

When the rendered URL differs from the URL the session last opened (at start or on the last Reopen), the panel SHALL:
- mark the template "edited";
- show an accent and a changed dot on "Reopen";
- show a line "Open page differs" with the part of the URL that differs.

Reopen SHALL navigate to the rendered URL, which then becomes the last opened URL. Navigation inside the page, such as clicks or recorded steps, SHALL NOT mark the template as edited.

A collapsed Recipe section SHALL keep showing the recipe name and the current template with each variable as a chip holding its value.

#### Scenario: Template with one variable
- **WHEN** the session starts with `http://host/catalog?cat={category}` and no default
- **THEN** the user is asked for `category` before the page opens, and the panel shows the template with `{category}` highlighted and a `category` row holding that value

#### Scenario: Edit the template and add a variable
- **WHEN** the template is `https://www.google.com/search?q={query}` and the user commits `https://www.google.com/search?q={query}&hl={lang}`
- **THEN** a `lang` row with an empty value is added, marked "used in URL", and the rendered URL ends with `&hl=`

#### Scenario: Invalid template is refused
- **WHEN** the user commits `https://shop.test/c/{category`
- **THEN** an inline error names the unmatched brace, and the previous template stays in effect

#### Scenario: Reserved syntax is refused
- **WHEN** the user commits `https://h.test/d/{+path}`
- **THEN** an inline error names the brace, and the previous template stays in effect

#### Scenario: Rendered URL is encoded
- **WHEN** the template is `https://www.google.com/search?q={query}` and `query` is `top llms`
- **THEN** the rendered URL is `https://www.google.com/search?q=top%20llms`

#### Scenario: Reserved variable keeps the path
- **WHEN** the template is `https://www.google.com/search?q={q}`, `q` is `a+sentence+with+plus`, and the user sets `q` to raw
- **THEN** the rendered URL changes from `https://www.google.com/search?q=a%2Bsentence%2Bwith%2Bplus` to `https://www.google.com/search?q=a+sentence+with+plus` without navigating

#### Scenario: Rename a variable used in a step
- **WHEN** a `type` step has value `{login_email}` and the user renames `login_email` to `email`
- **THEN** the step value becomes `{email}`, and the row is named `email` with the same value

#### Scenario: Remove a used variable
- **WHEN** the template is `https://shop.test/c/{category}` with `category` set to `shoes`, and the user removes `category` and confirms
- **THEN** the template becomes `https://shop.test/c/shoes` and the `category` row is gone

#### Scenario: Rename keeps the reserved form
- **WHEN** the template is `https://h.test/{path}?q={path2}` with raw `path` and the user renames `path` to `p`
- **THEN** the template becomes `https://h.test/{p}?q={path2}` and `p` stays raw

#### Scenario: Remove a used raw variable
- **WHEN** the template is `https://h.test/d/{path}` with raw `path` set to `ID/edit`, and the user removes `path` and confirms
- **THEN** the template becomes `https://h.test/d/ID/edit`

#### Scenario: Add a variable for a later step
- **WHEN** the user adds a variable `email` with value `me@acme.dev` and no step uses it yet
- **THEN** the row shows "not used", and saving the recipe does not declare `email`

#### Scenario: Use the current page URL
- **WHEN** the template is `https://shop.test/search?q={query}` with `query` set to `red shoes`, and the open page is `https://shop.test/search?q=red+shoes&page=2`
- **THEN** the template becomes `https://shop.test/search?q={query}&page=2`

#### Scenario: Use the current page URL with a path value
- **WHEN** the template is `https://h.test/d/{path}` with text variable `path` set to `ID/edit`, and the open page is `https://h.test/d/ID/edit?usp=sharing`
- **THEN** the template becomes `https://h.test/d/{path}?usp=sharing` and `path` is shown as raw

#### Scenario: Use the current page URL keeps a raw variable
- **WHEN** the template is `https://h.test/d/{path}` with raw `path` set to `ID/edit`, and the open page is `https://h.test/d/ID/edit#top`
- **THEN** the template becomes `https://h.test/d/{path}#top` and `path` stays raw

#### Scenario: Changed template flags Reopen
- **WHEN** the session opened `https://www.google.com/search?q=top%20llms` and the user changes the template to add `&hl=en`
- **THEN** "Reopen" shows the changed dot, the template is marked "edited", and the panel shows that the open page differs by `&hl=en`

#### Scenario: Navigation in the page does not flag Reopen
- **WHEN** the user clicks a link on the page and nothing in the template or values changed
- **THEN** "Reopen" shows no changed dot

### Requirement: Picking mode
The panel SHALL offer a picking mode. While picking, hovering an element SHALL draw a highlight box around it with a tag showing its tag name, role when present, and a short text excerpt. When the hover target repeats among its siblings, the tag SHALL also say how many similar elements repeat at its level ("N similar siblings", N counting the target, shown when N is at least 2), using the similarity the sibling inference uses. Clicking SHALL select the hover target and leave picking mode. Esc SHALL leave picking mode without selecting. Alt+click SHALL select the element under the cursor even when a host overlay or modal backdrop covers it. Host page click handlers SHALL NOT fire during picking. Key presses aimed at the page SHALL NOT reach the page's own handlers during picking; Esc, the hover walk keys, and the panel's Ctrl+S SHALL keep working. Key presses typed into a panel input SHALL be left alone.

#### Scenario: Hover and select
- **WHEN** picking is active and the user hovers then clicks a product title
- **THEN** the title is highlighted on hover, becomes selected on click, and the page does not navigate to the product

#### Scenario: Pick through a modal backdrop
- **WHEN** a host cookie modal covers the catalog and the user Alt+clicks a product title behind it
- **THEN** the title is selected

#### Scenario: Page keys held back
- **WHEN** picking is active, the page listens for `j` to jump to the next result, and the user presses `j`
- **THEN** the page does not react and picking stays active

#### Scenario: Repeat count in the tag
- **WHEN** picking is active and the user hovers one of 11 similar result blocks under the same parent
- **THEN** the tag says "11 similar siblings"

### Requirement: Selected element inspector
After selection the panel SHALL show: tag name, role and accessible name when present, a text excerpt, and the element's `id`, `data-testid`, `class`, and `aria-*` attributes, each attribute flagged stable or hashed. Attribute names SHALL take only the width of the longest name. Each attribute SHALL be copyable by clicking it:
- The `class` name SHALL copy every class token as a compound class selector, such as `.first.second.css-1x2y`, hashed tokens included.
- One class token SHALL copy `.token`.
- `id` SHALL copy `#value`.
- Any other attribute SHALL copy `[name="value"]`.

Identifiers and values SHALL be escaped so that the copied text is a valid CSS selector. The panel SHALL confirm each copy with a short message showing the copied text, and SHALL report a failure when the clipboard is unavailable.

It SHALL show an ancestor breadcrumb from the document body to the element with role or tag labels. The breadcrumb SHALL show at most the last three crumbs up to the current selection, preceded by an expander that shows every crumb when clicked. The user SHALL be able to move the selection up or down the breadcrumb with Left and Right arrow keys or by clicking a crumb; the highlight and inspector follow, and the shown crumbs follow the selection.

#### Scenario: Walk up to the container
- **WHEN** a product title is selected and the user presses Left twice
- **THEN** the selection moves to the grandparent and the highlight box surrounds it

#### Scenario: Short breadcrumb on a deep page
- **WHEN** the selected `h3` has 22 ancestors
- **THEN** the breadcrumb shows an expander and the last three crumbs ending in the `h3`, and clicking the expander shows all 22 ancestors

#### Scenario: Copy all classes
- **WHEN** the selected element has `class="card css-1x2y featured"` and the user clicks the `class` name
- **THEN** the clipboard holds `.card.css-1x2y.featured` and the panel confirms the copy

#### Scenario: Copy one class
- **WHEN** the user clicks the `featured` token of that element
- **THEN** the clipboard holds `.featured`

#### Scenario: Copy the id
- **WHEN** the selected element has `id="my-id"` and the user clicks it
- **THEN** the clipboard holds `#my-id`

#### Scenario: Copy another attribute
- **WHEN** the selected element has `data-testid="buy button"` and the user clicks it
- **THEN** the clipboard holds `[data-testid="buy button"]`

### Requirement: Selector candidates shown and chosen
For the selected element the panel SHALL list every generated selector candidate with its strategy, value, stability badge, and the number of elements it matches on the current page, ranked as defined by the selector-generation capability. When the element was chosen by hand in this session, by a pick on the page or a click on a breadcrumb crumb, the candidates SHALL be verified against it as defined by the selector-generation capability, and a candidate verified as a miss SHALL carry a badge stating that it reads another element. Candidates shown for a typed selector or for a saved field opened for editing SHALL NOT be verified until the user picks or clicks a crumb. The top candidate SHALL be preselected. The user MAY change which candidate is primary; the saved field SHALL list the chosen candidate first and keep the others in ranked order, hits before misses.

#### Scenario: Candidate list for a testid element
- **WHEN** the selected element has `data-testid="product-title"` shared by 24 elements
- **THEN** the list shows a `testid` candidate with match count 24 and a `stable` badge

#### Scenario: Second twin picked
- **WHEN** the catalog is rendered with `twins=1`, `products` has 24 containers, and the user picks the `Sold by` span in one card
- **THEN** the preselected candidate is a hit ending in `p.product-note:nth-of-type(4) > span`, and the added field's sample reads `Sold by Acme` and its test run yields 24 rows whose values all start with `Sold by`

#### Scenario: Crumb click verifies the crumb
- **WHEN** the user picks the `Sold by` span and clicks the `p.product-note` crumb
- **THEN** the candidates belong to the second `p.product-note`, the preselected one is a hit for it, and the `p.product-note` candidate shows the miss badge below it

#### Scenario: Edit shows saved candidates unverified
- **WHEN** the user opens a saved field for editing without picking
- **THEN** the saved candidates are listed in saved order with no miss badge

### Requirement: Item inference from one pick
When a selection is made in a table that has no item container, the recorder SHALL look for a repeating structure as defined by the selector-generation capability. The recorder SHALL NOT open the list setup or change the table on its own. When the table has no fields and a repeating structure is found, the Pick section SHALL show, below the field form and above "Add field", a list suggestion card saying how many times the element repeats on the page and asking whether to make the table a list, with the text of the first three matched items and a "+ N more" line, "Set up list" (key `L`), and "No, single value". "Set up list" SHALL open the list setup seeded with the proposed list parent and item container, as defined in "List setup". "No, single value" SHALL hide the card for this selection. "Add field" SHALL stay available and SHALL say that adding makes the table a page table. When the table has no fields and no repeating structure is found, the Pick section SHALL offer a quiet "Set up list manually…" link that opens the list setup with empty list parent and item rows. When the table is a page table and a repeating structure is found, the Pick section SHALL show one quiet line saying how many times the element repeats with a "start a list table" action, which SHALL create a new table, activate it, keep the selection, and open the list setup there.

The item container candidates of every level SHALL be relative to the list parent when one is set, and their match counts SHALL be counted inside the list parent. The stated number of matches SHALL agree with the item set the samples come from. The number of siblings skipped as dissimilar SHALL be shown in the list setup.

When the active table is a list, no suggestion SHALL be shown for picks inside its containers; picks outside them are handled as defined in "Picks outside the active list".

#### Scenario: Catalog title infers 24 items
- **WHEN** the user picks one product title on the tier 0 catalog in an empty table
- **THEN** the Pick section shows the title selected and a suggestion card saying it repeats 24 times, with three product samples, and the table still has no item container

#### Scenario: Setup seeded from the suggestion
- **WHEN** the user chooses "Set up list" on that card
- **THEN** the list setup proposes the product list as list parent and the product card as item container with 24 items, and all 24 cards are highlighted

#### Scenario: Broader level
- **WHEN** the list setup proposes the inner link element with 24 matches and the user chooses the card element above it in "Adjust item level"
- **THEN** the item container becomes the card element with 24 matches and the highlights update

#### Scenario: No repetition
- **WHEN** the user picks the page heading in an empty table
- **THEN** no suggestion card is shown, the Pick section offers "Set up list manually…", and the field is offered with scope `page`

#### Scenario: Single value chosen
- **WHEN** the suggestion card is shown and the user chooses "No, single value" and then "Add field"
- **THEN** the card is gone, the field is added with scope `page`, and the table is a page table

#### Scenario: Skipped siblings shown
- **WHEN** the picked title sits in a result list with 8 results and one dissimilar block, and the user opens the list setup
- **THEN** the setup shows 8 items and 1 skipped

#### Scenario: Search results under an id anchored list parent
- **WHEN** the user picks a result title on a page where the results sit under `div#rso` inside anchored wrappers, with hashed classes on each result, and opens the list setup
- **THEN** the list parent is `id` `rso`, the item container's top candidate matches every result inside it, and the count is greater than 0 and equal to the number of samples' item set

#### Scenario: Page table with a repeating pick
- **WHEN** the page table `summary` has two fields and the user picks a result title that repeats 11 times
- **THEN** the Pick section shows one line saying it repeats 11 times with "start a list table", and choosing it creates and activates a new table with the list setup open for the title

#### Scenario: Second list in a new table
- **WHEN** `products` has 24 containers, the user adds a table `questions`, picks a heading inside one `mixed-questions` block, and sets up the list
- **THEN** the list setup proposes the questions blocks as containers of `questions`, and accepting leaves `products` unchanged

### Requirement: Exclusions
While the list setup is open, the user SHALL be able to add and remove exclusion selectors. Containers matching an exclusion SHALL be removed from the highlighted set and from the match count, and the exclusion SHALL be saved in the recipe's `item.exclude` list. After the list is set, the Rows section SHALL list the exclusions with their counts, read-only, only when there is at least one, and SHALL offer no exclusion input. Exclusions SHALL be changed through the Rows section's Edit.

#### Scenario: Exclude sponsored cards
- **WHEN** 24 cards match in the list setup and the user adds the exclusion `.sponsored` matching 2 of them
- **THEN** the count shows 22 and those 2 cards lose their highlight

#### Scenario: Exclusions shown read-only
- **WHEN** the list is set with the exclusion `.sponsored`
- **THEN** the Rows section lists `.sponsored` with its count and offers neither a remove control nor an exclusion input

#### Scenario: No exclusions
- **WHEN** the list is set without exclusions
- **THEN** the Rows section shows no exclusion area

### Requirement: Add as field
The user SHALL be able to turn the selection into a field with a name (defaulting to a slug of the accessible name or text, unique within its table), a type among `text`, `number`, `url`, `image`, `date`, `html`, `markdown` (defaulting to `url` for links, `image` for images, `number` when the text is numeric, else `text`), an attribute to read (defaulting to `href` for links and `src` for images), optional flag, and dedup key flag. The field's scope SHALL follow the table's mode as defined in "One mode per table", and the form SHALL offer no scope choice. The field SHALL go to the active table: the Pick section lives inside the active table's tab and offers no other target table. When the active table is a list, "Add field" SHALL be available only for a selection inside one of its containers. Activating another tab while an element is selected SHALL recompute the selection for that table. Adding the `+` tab while an element is selected SHALL create the table, activate it, and recompute the selection for it. The selection panel SHALL show these options as a form prefilled with the defaults before the field is added, and adding SHALL use the form's values. After a field is added, the panel SHALL return to the empty state described in "Clear the selection". Fields SHALL be listed under their table with name, type, sample value, and match count, and SHALL be reorderable within their table by drag or Alt+Up and Alt+Down. The Pick section SHALL also offer to mark the selection as the pagination target and to record it as a step.

#### Scenario: Link becomes url field
- **WHEN** the table is a list and the user adds a product link inside a card as a field
- **THEN** the field defaults to type `url`, attribute `href`, and scope `item`

#### Scenario: Duplicate name is rejected inline
- **WHEN** the user names a second field `price` in the same table
- **THEN** the panel shows an error on the name and does not save until it is unique

#### Scenario: Same name in another table
- **WHEN** `products` has a `title` field and the user adds a `title` field to `page`
- **THEN** the field is added without error

#### Scenario: Options chosen before adding
- **WHEN** the user selects a price, sets the name to `amount`, the type to `number`, and turns on optional, then adds the field
- **THEN** the field list shows `amount` as a `number` field marked optional

#### Scenario: No scope choice
- **WHEN** an element is selected
- **THEN** the field form offers name, type, attribute, optional, and key, and no scope choice

#### Scenario: Pick outside the list goes to the page table
- **WHEN** `products` is the active list with 24 containers, a table `page` without item exists, and the user picks the category heading
- **THEN** "Add field" is unavailable for `products`, the banner for picks outside the list is shown, and only choosing "Add to page" activates `page` with the heading selected with scope `page`

#### Scenario: Pick outside the list with no page table
- **WHEN** `products` is the only table and the user picks the category heading
- **THEN** `products` stays active, "Add field" is unavailable, and the banner offers "New page table"

#### Scenario: New tab while selected
- **WHEN** an element is selected and the user clicks the `+` tab
- **THEN** a new table is created and active, the selection is kept and computed for the new table, and adding puts the field in it

#### Scenario: No target table dropdown
- **WHEN** an element is selected
- **THEN** the field form offers no choice of table

#### Scenario: Adding returns to the empty state
- **WHEN** the user adds the selection as a field
- **THEN** the inspector, the candidate list, and the selected element highlight are gone, and the pick strip offers a new pick

#### Scenario: Markdown sample value
- **WHEN** the user changes a field's type to `markdown` on an element containing `<b>Blue</b> shirt`
- **THEN** the field's sample value shows the converted Markdown `**Blue** shirt`, as the run would read it

### Requirement: Zero match fields
A field whose primary selector matches nothing on the current page SHALL be marked with a warning in the field list and offer to re-pick or mark optional. When the sequence has flow blocks before the table's extract block, the warning SHALL also say that the element may appear only after those flows and offer to replay them in order.

#### Scenario: Field breaks after navigation
- **WHEN** a field matched 24 elements on page one and matches 0 after navigating to another page
- **THEN** the field row shows the warning with the two actions

#### Scenario: Field behind a gate
- **WHEN** the sequence runs a consent flow before the table's extract, the page was reloaded, and a field matches 0
- **THEN** the warning offers to replay the flows, and after replaying the field's count is 24 again

### Requirement: Pagination target
The user SHALL be able to mark a selection as the pagination target. The recorder SHALL detect the likely kind:
- `url` when the target is a link whose `href` differs from the current URL only by a numeric query parameter or path segment
- `next` for any other link
- `more` for a button

The user MAY override the kind, and MAY choose `scroll` without a target. Marking SHALL create the sequence's paginate block when there is none, with the active table's `extract` block moved into its `do` and the active table as its driving table, or update the existing block's target and kind. The paginate block's settings SHALL be edited in the Sequence section: kind, target, limit (first page only, first N pages, all pages), stop rules, and driving table. The recorder SHALL NOT execute pagination.

#### Scenario: Numeric page link detected as url kind
- **WHEN** the current URL is `/catalog?page=1` and the user marks a link to `/catalog?page=2`
- **THEN** the sequence gains a paginate block with kind `url`, parameter `page`, start 1, step 1, wrapping the active table's extract

### Requirement: Test run from the panel
The panel SHALL offer a two-mode test run split control in the footer with **Quick extract** (default: extracts the draft recipe on the current page as-is, skipping flows and agent steps, without pagination) and **Full test run** (navigates back to the recipe's start URL, runs all flows and agent steps for page 1, then extracts results). Starting either mode SHALL open the bottom results drawer immediately with a loading state before results arrive. When results arrive, the drawer SHALL show one tab per table (and a `Log` tab after a Full test run), opened on the active table, each showing the first rows as a table, a JSON view, per-field status (`ok`, `partial`, `missing`), row count, the number of rows dropped for missing required fields with the fields that caused them, and the run's duration. A required field whose element reads empty counts as missing on that row, as in the runner. The drawer SHALL NOT overlap the panel.

#### Scenario: Test run on the catalog
- **WHEN** the draft has title and price fields and the user runs a test
- **THEN** the drawer shows 24 rows, both fields `ok`, and the JSON view matches the table

#### Scenario: Test run with dropped rows
- **WHEN** the draft has a required `url` field that 2 of 24 containers lack
- **THEN** the drawer shows 22 rows, `url` as `partial`, and a notice that 2 rows were dropped for `url`

#### Scenario: Test run with an empty required field
- **WHEN** the draft has a required `desc` field and one container's description element holds only whitespace
- **THEN** the drawer shows 23 rows, `desc` as `partial`, and a notice that 1 row was dropped for `desc`

#### Scenario: Test run with two tables
- **WHEN** the draft has tables `page` (1 field) and `products` (24 containers) and the user runs a test
- **THEN** the drawer shows a `page` tab with 1 row and a `products` tab with 24 rows

#### Scenario: Quick extract shows immediate loading state
- **WHEN** the user clicks the Test button for Quick extract while extraction is still running
- **THEN** the bottom drawer opens immediately showing an `Extracting…` header with a spinner and shimmer skeleton rows until results arrive

#### Scenario: Full test run replays flows and keeps a Log tab
- **WHEN** the user chooses Full test run from the footer split-button menu
- **THEN** the host navigates to the recipe's rendered start URL, runs the sequence's flows and agent steps for page 1 while streaming live progress in the drawer, then extracts results and displays a `Log` tab alongside the result table and capture tabs

### Requirement: Save
Saving SHALL validate the draft with the recipe schema, write it to the recipes directory under the chosen name, and confirm in the panel. A draft with one table named `items` that has no description and was not loaded from the `tables` form SHALL be written in the shorthand form; any other draft SHALL be written with `tables`. Validation errors SHALL be shown in the panel next to the offending field or table. Saving SHALL NOT close the session; the user MAY keep editing and save again.

#### Scenario: Save writes the file
- **WHEN** the user saves a draft named `shop-catalog`
- **THEN** `shop-catalog.json` exists in the recipes directory and loads with the recipe schema

#### Scenario: Save two tables
- **WHEN** the user saves a draft with tables `page` and `products`
- **THEN** the file declares `tables` with both entries in strip order and no top level `fields`

#### Scenario: Described items table uses the tables form
- **WHEN** a new draft has only the table `items` with the description "product cards" and the user saves
- **THEN** the file declares `tables` with one table `items` holding that description, and no top level `item` or `fields`

### Requirement: Edit an existing recipe
Starting a session with an existing recipe SHALL open its URL (prompting for variables), load its tables with their fields and item containers, and its pagination into the panel, activate the first table, and show each field's match count on the current page. A recipe with one table in the `tables` form SHALL load like the shorthand form, and saving SHALL keep the form it was loaded in.

#### Scenario: Reopen and see counts
- **WHEN** a session is started for a saved recipe with three fields
- **THEN** the panel lists the three fields with their current match counts

#### Scenario: Multi-table recipe refused
- **WHEN** a session is started for a recipe with tables `page` and `products`
- **THEN** the recipe is no longer refused: the browser opens, the strip shows both tables, `page` is active, and each table's fields show their match counts

### Requirement: Isolation from the host page
The recorder UI SHALL render inside a shadow root with all inherited styles reset, use its own embedded fonts, force its own color scheme, and sit above every host element. Host page styles, fonts, `z-index`, and fixed headers SHALL NOT change the panel's appearance. The overlay highlight SHALL remain legible on dark, light, and saturated host backgrounds. Recorder scripts, page globals, and host bindings SHALL execute in an isolated JavaScript world invisible to host page scripts across navigations and popups.

#### Scenario: Hostile host chrome
- **WHEN** the session opens the playground with hostile chrome enabled
- **THEN** the panel renders with its own font and colors, above the fixed header and the cookie modal

#### Scenario: Main world sees no recorder globals or bindings
- **WHEN** a recording session loads a page, navigates to another page, or opens a popup window
- **THEN** scripts running in the page's main JavaScript world observe neither the recorder page global nor the host bridge binding on `window`, while the recorder panel and picking continue to work normally

### Requirement: Keyboard
The panel SHALL support: `p` to start picking, `L` to open the list setup from the list suggestion, Esc to cancel picking, close a menu, close the list setup, cancel a field edit, or clear the selection when not picking, Enter to accept the list setup, Left and Right to walk the breadcrumb, Up and Down (and `[` and `]`) to walk the hover target up to its parent and back down while picking, Alt+Up and Alt+Down to reorder fields, Alt+Left and Alt+Right to move the focused table tab, F2 to rename the focused table tab, Ctrl+S to save. Esc SHALL act on the first of these that applies, in this order: close a menu, cancel a tab rename, cancel picking, close the list setup, leave browse mode, abort a re-pick, cancel a field edit, clear the selection. Shortcuts SHALL NOT fire while typing in a panel input. While picking, only Esc, the hover walk keys, and Ctrl+S SHALL act.

#### Scenario: Enter confirms items
- **WHEN** the list setup is shown and the user presses Enter
- **THEN** the item container is set

#### Scenario: L opens the list setup
- **WHEN** the list suggestion card is shown and the user presses `L`
- **THEN** the list setup opens seeded from the suggestion

#### Scenario: Esc closes the list setup
- **WHEN** the list setup is open, picking is off, and the user presses Esc
- **THEN** the setup closes, the table is unchanged, and the selection with its suggestion is shown again

#### Scenario: Esc clears the selection
- **WHEN** an element is selected, picking is off, and the user presses Esc
- **THEN** the panel returns to the empty state

#### Scenario: Esc while picking keeps the selection
- **WHEN** an element is selected, the user starts picking, and presses Esc
- **THEN** picking stops and the previous selection is still shown

#### Scenario: Move a tab with the keyboard
- **WHEN** the tabs are `results`, `ads`, `page`, the `ads` tab has focus, and the user presses Alt+Left
- **THEN** the tabs read `ads`, `results`, `page` and `ads` keeps focus

#### Scenario: Rename with F2
- **WHEN** the `ads` tab has focus and the user presses F2, types `sponsored`, and presses Enter
- **THEN** the table is named `sponsored`

#### Scenario: Walk keys while focus is in the panel
- **WHEN** the user clicks "Pick element" in the panel, hovers a result title on the page, and presses Up
- **THEN** the hover target moves to the title's parent even though keyboard focus is on the panel

### Requirement: Session end
Closing the browser window or pressing Ctrl+C SHALL end the session. If the draft has unsaved changes, the CLI SHALL print a warning naming the recipe on stderr. The process SHALL exit 0 after a save and 1 when the session ended with an error.

#### Scenario: Unsaved close
- **WHEN** the user closes the window with unsaved fields
- **THEN** stderr warns that the draft was not saved and the exit code is 0

### Requirement: Re-pick mode
The recorder SHALL support a focused re-pick mode for one field of one table. The panel SHALL activate that table and replace its body with the table and field names, the field's old primary selector, its last known sample value, and its stored fingerprint summary, and prompt the user to click the new location. While hovering, the overlay tag SHALL show the fingerprint similarity score of the hovered element, and the panel SHALL mark scores at or above the recipe threshold as likely. Confirming SHALL replace the field's selectors with freshly generated candidates for the picked element, the picked element's selector first, and refresh the fingerprint. The mode SHALL offer skip and abort. In a run, confirming resumes the run; from `record --repick`, confirming saves the recipe.

#### Scenario: Score shown on hover
- **WHEN** re-pick is active for `price` and the user hovers the new price element
- **THEN** the overlay tag shows a score at or above the threshold and the panel marks it likely

#### Scenario: Confirm replaces selectors
- **WHEN** the user clicks the new element and confirms
- **THEN** the field's first candidate resolves that element and the fingerprint reflects it

#### Scenario: Skip in a run
- **WHEN** the user skips during an interactive run
- **THEN** the run continues and treats the field as missing

#### Scenario: Re-pick in the second table
- **WHEN** a run requests a re-pick of `title` in table `questions`
- **THEN** the panel activates `questions` and names `questions` and `title`, and confirming replaces only that field

### Requirement: Guard banner
During an interactive run, when a guard is raised or an `await-user` step waits, the recorder bundle SHALL render the banner defined by the guards capability on the page of the window that needs the user, above host content and outside the sidebar, showing the guard kind or the step's label, a one-line reason, a countdown to the timeout, and Continue and Abort buttons. The countdown SHALL switch to the warning tone with under 90 seconds remaining. The banner SHALL be removed when attention resolves or the run ends.

#### Scenario: Banner shows and clears
- **WHEN** a login guard is raised in an interactive run and the user logs in
- **THEN** the banner appears with the countdown and disappears once the guard clears

### Requirement: Browse mode records steps
The panel SHALL offer a browse mode, toggled with `b`, in which host page interaction works normally and the recorder captures actions as steps of the active flow:
- a click on an element becomes a `click` step targeting that element
- typing into an input, textarea, or contenteditable becomes one `fill` step with the final value, replacing a previous `fill` step for the same target in the same browse session
- changing a `select` becomes a `fill` step with the chosen option's value
- pressing Enter in an input becomes a `press` step

A step recorded in a popup window SHALL get `window` `popup`, and one recorded in the main window `window` `same`. Clicks and keys inside the panel SHALL NOT be recorded. Leaving browse mode with `b` or Esc SHALL stop capturing. Steps recorded while browsing SHALL survive navigations caused by them. When no flow exists, the first recorded step SHALL create a called flow, make it active, and add it to the sequence.

#### Scenario: Accept cookie banner
- **WHEN** browse mode is on, the active flow is `setup`, and the user clicks the consent button
- **THEN** a `click` step targeting that button appears in `setup`, and the banner closes as it would without the recorder

#### Scenario: Search then Enter
- **WHEN** the user types `mouse` in the search box and presses Enter
- **THEN** the active flow shows a `fill` step with value `mouse` and a `press` step with `Enter`, and the panel is still present on the results page

#### Scenario: Step recorded in a popup
- **WHEN** a click opens a login popup and the user types into its user input while browsing
- **THEN** the `fill` step has `window` `popup`

### Requirement: Record a pick as a step
From a selected element, the panel SHALL offer "Add to flow", which creates a step in the active flow without performing the action: a `fill` step with the element's current value when the element is an input, textarea, contenteditable, or `select`; otherwise a `click` step. The panel SHALL also offer "Add as await-user", creating an `await-user` step targeting the element with `until` `disappears`.

#### Scenario: Pick a tab as a step
- **WHEN** the user picks the Products tab and chooses "Add to flow"
- **THEN** a `click` step is added to the active flow and the tab is not activated

### Requirement: Steps list editing
Each flow in the Flows section SHALL list its steps in order, showing for each:
- its kind, target summary, and value;
- a window badge when `window` is `popup`;
- a frame badge when the target has a frame;
- a compact timeout badge when `timeoutMs` is set (e.g. `5s`);
- an optional marker when `optional` is true.

An `agent` step SHALL show its goal cut to one line instead of a target summary. Selecting a step SHALL open its edit state, where the user can:
- edit the value, including inserting a `{var}` chip, or turn a literal value into a variable with "make variable"
- toggle `window` between `same` and `popup`, and toggle `optional` (available on every step kind, including `await-user`)
- edit an optional per-step `timeout` override (shown as "run timeout" by default, or "guard budget" for `await-user`, and hidden only on fixed-ms `wait` delays)
- edit the target with the target editor defined in "Target editor for steps, triggers, and the paginate target" for every non-`agent` step (even when no target is set yet), and edit its frame
- for `await-user`, edit `until` and the label
- for `agent`, edit:
  - the goal, a multi-line field that accepts `{var}` chips;
  - the LLM entry name;
  - the turn cap;
  - `until`, as download, appears, disappears, or done (none);
  - `scope`, as defined in "Agent step scope control";
  - the save-as value, only with `until` download;
  - the target, with the target editor, only with `until` appears or disappears.

Switching `until` away from appears and disappears on an `agent` step SHALL drop the target from the step.

Changing a step's `kind` SHALL sanitize the step by removing fields that do not belong to the new kind (`goal`, `llm`, `maxTurns`, `scope`, `submit` when leaving `agent`; incompatible `until` values; `target` when entering `agent` without `until: appears | disappears`; unused `value` on `click` and `await-user`, or non-numeric `value` on `wait`) and initializing sensible defaults for the new kind (`goal: ""` for `agent`; `until: "appears"` for `await-user`), while preserving shared fields (`window`, `optional`, `disabled`, `timeoutMs`, `label`).

Each flow footer SHALL provide a compact split action bar pairing an "+ Add step" menu trigger (opening an upward popover listing all 7 step kinds: `click`, `fill`, `press`, `wait`, `download`, `await-user`, `agent` with icons and short hints) alongside a one-click "Agent" button. Choosing any kind SHALL append a new step of that kind with valid or ready-to-edit defaults and open its edit state. A step with an empty goal SHALL block saving with an inline error, and so SHALL an agent step with `until` appears or disappears and no target. The user SHALL be able to:
- reorder steps within a flow with drag or Alt+Up and Alt+Down;
- delete them;
- replay one step on the live page.

Replaying an `agent` step SHALL run its loop on the live page as a run does and show the end reason in the panel. A step whose target no longer resolves on the current page SHALL show the zero-match warning with re-pick.

#### Scenario: Mark the consent click optional
- **WHEN** the user toggles `optional` on the consent step and saves
- **THEN** the recipe's step in that flow has `optional: true`

#### Scenario: Replay one step
- **WHEN** the user replays the search `fill` step
- **THEN** the search box on the live page contains the step's value

#### Scenario: Add an agent step
- **WHEN** the user adds an agent step, types the goal `Download the PDF`, turns `until` to download, and saves
- **THEN** the flow's last step is `{ "kind": "agent", "goal": "Download the PDF", "until": "download" }`

#### Scenario: Agent step until a banner appears
- **WHEN** the user adds an agent step with goal `Send the contact form`, sets `until` to appears, types the selector `.thanks` with Edit selector, sets scope to site, and saves
- **THEN** the flow's last step has `until` `appears`, a target whose primary candidate is `.thanks`, and `scope` `site`

#### Scenario: Until appears without a target blocks saving
- **WHEN** the user sets an agent step's `until` to appears and saves without a target
- **THEN** the panel shows an inline error on the step and the recipe is not written

#### Scenario: Empty goal blocks saving
- **WHEN** the user adds an agent step and saves without a goal
- **THEN** the panel shows an inline error on the step and the recipe is not written

#### Scenario: Manually add any step kind from the flow footer
- **WHEN** the user clicks "+ Add step" in a flow footer and chooses `wait`
- **THEN** a new `wait` step is appended to the flow with default value `"1000"` and opens in edit mode without validation errors

#### Scenario: Switching step kind clears incompatible fields
- **WHEN** the user adds an `agent` step and changes its kind to `wait`
- **THEN** `goal`, `llm`, `maxTurns`, `scope`, and `submit` are removed from the step and no "`sets goal, which only agent steps take`" validation error appears

#### Scenario: Universal optional toggle and timeout override
- **WHEN** the user expands any step (including `click`, `wait` with a target, or `await-user`)
- **THEN** the editor shows both the `optional` toggle and the `timeout` row (defaulting to "run timeout" or "guard budget" with an "Override" action), and setting a custom timeout displays a compact timeout badge on the collapsed step row

### Requirement: Agent step field hints
In the edit state of an `agent` step, every field line SHALL show a help hint next to its label. The fields are goal, entry, turns, until, target (when shown), value (when shown), window, optional, scope, and submit. A hint SHALL be a small `?` glyph. It SHALL be reachable with the keyboard, SHALL expose its text through the custom tooltip component (with no native `title` attribute), and SHALL use the same text as its accessible name. The texts SHALL say:
- goal: the model reads the goal and a page outline, `{var}` values are sent to the model, and secret variables stay placeholders the model cannot see;
- entry: names an entry under `llms` in the config, and empty uses the run's entry;
- turns: each turn is one model request, and reaching the cap ends the step with `max-turns`;
- until: download, appears, and disappears are checked by the runner after every action, while done is the model's word and cannot be checked;
- target: the element the runner looks for after each action, which should exist only once the goal is reached;
- value: the file name for the saved download;
- window: which tab the agent acts in;
- optional: off fails the run with `missing-required`, on skips the step;
- scope: page keeps the agent on its start page; site lets it move within the start page's origin and may submit forms there; other sites are undone and popups are closed;
- submit: what happens when the agent is about to submit a form or press a control such as Pay, Order, Delete, or Send: ask pauses for the user, allow goes ahead, stop ends the step there.

The inline text after the turns input SHALL read "at most · 1 request each". When `until` is done, the inline text SHALL state that success is not checked. Edit states of other step kinds SHALL keep their current lines without hints.

#### Scenario: Hint on the turns field
- **WHEN** the user opens an agent step's edit state and focuses the `?` next to "turns"
- **THEN** its accessible name states that each turn is one model request and that the step ends with `max-turns` at the cap, and hovering or focusing it displays the custom tooltip without a native `title` attribute

#### Scenario: Until done is marked unchecked
- **WHEN** the user switches an agent step's `until` to done
- **THEN** the inline text says the step succeeds when the model says it is done, and that this is not checked

#### Scenario: Other kinds unchanged
- **WHEN** the user opens the edit state of a `click` step
- **THEN** no `?` hint is shown on its lines

### Requirement: Agent step scope control
The edit state of an `agent` step SHALL show a `scope` line with a two-way control, page or site, defaulting to page, and the scope hint. The inline text SHALL read "stays on this page" for page, and "may move within <origin>" for site, where the origin is that of the recipe's URL. Saving SHALL write `scope: site` when site is chosen and SHALL omit `scope` for page.

#### Scenario: Scope defaults to page
- **WHEN** the user adds an agent step and saves with a goal
- **THEN** the saved step has no `scope` key

#### Scenario: Choose site
- **WHEN** the user switches the scope of an agent step to site on a recipe for `https://shop.test/contact` and saves
- **THEN** the inline text reads "may move within https://shop.test" and the saved step has `scope: site`

### Requirement: Agent step submit control
The edit state of an `agent` step SHALL show a `submit` line with a three-way control, ask, allow, or stop, defaulting to ask, and the submit hint. The inline text SHALL read:
- for ask: "pauses for you before a submit";
- for allow: "submits without asking";
- for stop: "stops before a submit (dry run)".

Saving SHALL write `submit` for allow and stop and SHALL omit it for ask.

#### Scenario: Dry run chosen
- **WHEN** the user sets an agent step's submit to stop and saves
- **THEN** the saved step has `submit: stop`

#### Scenario: Default not written
- **WHEN** the user adds an agent step with a goal and saves
- **THEN** the saved step has no `submit` key

### Requirement: Secret variable in goal note
When the goal of an `agent` step references one or more `secret` variables, the edit state SHALL show an informational line under the goal. It SHALL name each secret variable and state that the model sees only the placeholder while the runner types the value. The line SHALL update as the user types, without waiting for the field to lose focus, and SHALL NOT block saving. When no secret variable is referenced, no line SHALL be shown.

#### Scenario: Password in the goal
- **WHEN** the recipe has a secret variable `password` and the user types `Log in with {password}` into an agent step's goal
- **THEN** a line under the goal names `{password}` and says the model sees only the placeholder, and the recipe can still be saved

#### Scenario: Plain variable in the goal
- **WHEN** the user types `Download the report for {year}` and `year` is not secret
- **THEN** no line is shown

### Requirement: Editing the proposal fields
While the list setup is shown, the user SHALL be able to change the list parent or the item container by picking on the page or by editing the selector text. Picking for the list parent SHALL only accept ancestors of the current item container; picking for the item container SHALL only accept descendants of the current list parent that contain the original selection. When the list setup has no original selection (opened manually or from Rows > Edit), picking for the item container SHALL accept any element inside the list parent, or anywhere on the page when no list parent is set, and picking for the list parent SHALL accept any element when no item container is set yet. After either edit the recorder SHALL recompute the item set inside the list parent, recount, refresh the highlights and samples, and offer candidates for the edited level ranked as defined by the selector-generation capability. Item container candidates offered after an edit SHALL be relative to the list parent in effect. Typed item container selector text SHALL be resolved inside the list parent. A typed selector that resolves nothing SHALL show an inline error and leave the previous value in effect.

#### Scenario: Pick a wider list parent
- **WHEN** the list setup names `div.row` as list parent with 4 items and the user picks `div.grid` for the list parent
- **THEN** the item count becomes 24, all 24 cards are highlighted, and the item container candidates no longer mention `div.row`

#### Scenario: Type a role selector for the item
- **WHEN** the user replaces the item selector with `role=listitem`
- **THEN** the count reflects `listitem` elements inside the list parent and the highlights update

#### Scenario: Picking outside the allowed range
- **WHEN** the user is picking a list parent and clicks an element that is not an ancestor of the item
- **THEN** the click is ignored and the overlay tag says the element is outside the list

#### Scenario: Clearing the list parent
- **WHEN** the user clears the list parent field
- **THEN** the item container candidates become document relative and are counted on the whole page

#### Scenario: Pick the item in a manual setup
- **WHEN** the list setup was opened manually with empty rows and the user picks one product card for the item row
- **THEN** the item container is computed from that card, the items that match it on the page are counted and highlighted, and Accept becomes available

### Requirement: Include all siblings
The proposal block SHALL offer an "include all siblings" toggle. When on, every element under the list parent on the item's level with the item's tag SHALL count as an item regardless of similarity, and the skipped count SHALL read 0. Toggling off SHALL restore the similarity filter. The toggle SHALL not be saved in the recipe; its effect is the item selector chosen on confirm.

#### Scenario: Include dissimilar block
- **WHEN** the proposal shows 8 matches and 1 skipped and the user turns the toggle on
- **THEN** the proposal shows 9 matches and 0 skipped

### Requirement: Saved list parent
Accepting the list setup SHALL save the list parent's ranked candidates as `item.within` when a list parent is set, and omit `within` when the user cleared the list parent. The saved `item.selectors` SHALL be relative to the list parent when `within` is saved, and document relative otherwise. The Rows section SHALL show the list parent with its match count, and with an "inferred" mark when the list parent was inferred, as part of its selector stack. It SHALL offer no re-pick, Change, or clear control for the list parent. The list parent SHALL be changed or cleared through the Rows section's Edit, in the list setup. Setting, re-picking, typing, or clearing a list parent there and choosing "Update list" SHALL rewrite `item.selectors`: relative to the new list parent, keeping the chosen primary candidate first when it has a relative form, or document relative when the list parent was cleared. The item count SHALL be recounted after each rewrite.

#### Scenario: Within saved on confirm
- **WHEN** the user accepts a list setup whose list parent is the product list
- **THEN** the draft's `item.within` lists the list's candidates, `item.selectors` resolve the cards inside that list, and the saved recipe carries both

#### Scenario: Cleared list parent
- **WHEN** the user clears the list parent in the list setup and accepts
- **THEN** the saved recipe's `item` has no `within`

#### Scenario: List parent set after confirming
- **WHEN** the user set up a list manually, cleared the inferred list parent so the item selector is document relative, and accepted, then chooses Edit in the Rows section, picks the product list as list parent, and chooses "Update list"
- **THEN** `item.selectors` are rewritten relative to the product list and the item count stays 24

#### Scenario: Highlights follow the list parent
- **WHEN** a set item container has `within` and relative `item.selectors` that would also match elements outside the list parent
- **THEN** only the containers inside the list parent are highlighted, and a pick inside one of them is item scoped

#### Scenario: Recorded recipe runs
- **WHEN** a recipe recorded on the id anchored results page is run on the same page
- **THEN** the run resolves the list parent, finds every result inside it, and returns one row per result

#### Scenario: Change an inferred list parent
- **WHEN** the Rows section shows the list parent `#rso` marked inferred, and the user chooses Edit, clicks the list parent row, picks `#search`, and chooses "Update list"
- **THEN** the list parent becomes `#search`, the item selectors are rewritten relative to it, and the inferred mark is gone

#### Scenario: Summary has no list parent controls
- **WHEN** the list is set with a list parent
- **THEN** the Rows section shows the list parent in its stack and offers no re-pick, Change, or clear control for it

### Requirement: Accessibility candidates for levels
The list parent and item fields SHALL list their candidates like a field does, including role-only candidates, and the user MAY choose which is primary before confirming.

#### Scenario: Role primary for the item
- **WHEN** the item level has `role` `listitem` and `css` `li.product-item` candidates and the user picks the role one as primary
- **THEN** the saved `item.selectors` lists `role` `listitem` first

### Requirement: Selector chips
Wherever the panel shows a saved or candidate selector outside an input, it SHALL show it as a selector chip, not as `strategy=value` text. A chip SHALL show the strategy as a tag on its left (an icon for `role`, `testid`, and `text`; the glyphs `#` for `id`, `.` for `class`, `{}` for `css`, and `//` for `xpath`), the value, a dot for the stability (`stable`, `medium`, `fragile`, each its own color), and a colored left stripe for the level the selector belongs to (list parent, item, field in an item, page field, each its own color). The value SHALL be prettified: a `role` value `name|label` SHALL read as `name "label"`, a `text` value SHALL be quoted, a leading `#` of an `id`, a leading `.` of a `class`, and a leading `//` of an `xpath` SHALL be dropped, and a leading `:scope >` SHALL be replaced by a direct child marker. A value too long for the space SHALL be cut with an ellipsis, and the full `strategy=value` text with the stability SHALL be available on hover. Chips SHALL be display only.

#### Scenario: Role chip
- **WHEN** a candidate is `role` with value `heading|LLM Leaderboard 2026` and stability `stable`
- **THEN** the chip shows the role icon, `heading "LLM Leaderboard 2026"`, and the stable dot

#### Scenario: Scope prefixed css chip
- **WHEN** an item container selector is `css` with value `:scope > div > div > div`
- **THEN** the chip shows the `{}` tag, the direct child marker, and `div > div > div`, with the item level stripe

#### Scenario: Full value on hover
- **WHEN** a field chip's value is cut with an ellipsis and the user hovers it
- **THEN** the full `strategy=value` text and its stability are shown

### Requirement: Selector input
Every place where the panel accepts selector text SHALL use one selector input. These places are the list parent and item container fields, the typed selector for the selection, and exclusions. The selector input SHALL have:
- a strategy dropdown, as defined in "Panel dropdown menus"
- a value box
- the live match count of the entered selector
- where the place supports it, a pick control and a control that lists the candidates

The strategy trigger SHALL show the strategy's tag and name. The strategy menu SHALL list `role`, `testid`, `id`, `class`, `text`, `css`, and `xpath`, in that order. Each row SHALL show the strategy's tag, its name, and a grey example:

| Strategy | Example |
|---|---|
| `role` | `button "Buy"` |
| `testid` | `data-testid` |
| `id` | `main` |
| `class` | `card` |
| `text` | `"Next"` |
| `css` | `div > a` |
| `xpath` | `ul/li` |

The menu SHALL end with a footer that says pasting `strategy=value` switches the strategy automatically.

Text pasted or typed as `strategy=value` with a known strategy SHALL set the dropdown to that strategy and keep only the value in the box. A value starting with `/` or `./` while the dropdown is on `css` SHALL switch the dropdown to `xpath`. Submitting SHALL send the selector in the `strategy=value` form. A selector that is invalid or matches nothing SHALL mark the input as invalid with an inline error. Picking an element on the page for that place SHALL fill both the dropdown and the value from the picked element's primary candidate.

While the live match count for the entered selector is being computed in the background, the live match count slot SHALL show a compact loading spinner without shifting the input layout. The input SHALL remain editable and responsive while counting, and `counting` SHALL combine cleanly with the `pending` state. Typing new text, submitting, pressing Esc, or closing the editor SHALL cancel or ignore any in-flight count for the superseded selector so stale counts never overwrite newer input.

#### Scenario: Paste switches the strategy
- **WHEN** the dropdown is on `css` and the user pastes `xpath=//ol/li` into the value box
- **THEN** the dropdown shows `xpath` and the value box holds `//ol/li`

#### Scenario: Typed role selector
- **WHEN** the user chooses `role` in the dropdown, types `listitem` in the item container input, and submits
- **THEN** the recorder receives `role=listitem` and the count shows the `listitem` elements inside the list parent

#### Scenario: Strategy menu content
- **WHEN** the user opens the strategy menu while the input is on `id`
- **THEN** the menu lists the seven strategies with their tags and examples, `id` has the accent background, and the footer mentions pasting `id=…`

#### Scenario: Counting in background stays non-blocking
- **WHEN** the user types a selector into a selector input and the live count is still in flight
- **THEN** the live match count slot displays a loading spinner, the pending badge remains visible if the text is pending, and the user can continue typing, press Enter to apply, or press Esc to cancel without waiting

#### Scenario: Stale count is ignored
- **WHEN** the user types selector A, then before A's count returns types selector B
- **THEN** when A's count finishes it is ignored and only B's count is displayed

### Requirement: Pending selector text
A selector input's text SHALL be pending while it is not empty and differs, in the `strategy=value` form, from the selector in effect for that place. While text is pending, the input SHALL show a pending state: an amber border and a dot. Applying the text, or the selector in effect changing to it, SHALL end the pending state. Esc, or Cancel of the surrounding editor, SHALL drop pending text without applying it.

These controls SHALL apply pending text before they act:
- "Done" on a list parent or item row of the list setup: it SHALL apply that row's pending text, then close the row.
- "Accept" (or "Update list") of the list setup, by click or by Enter: it SHALL apply pending text of every open list parent or item row and of the exclusion input, then accept the list setup with those selectors.
- "Use frame" of the frame target editor: it SHALL apply the frame selector input's pending text, then close the editor.

When the panel can tell before sending that pending text is invalid (it does not parse as a selector), the control SHALL NOT close the editor or accept the list setup; the input SHALL show the inline error and keep the text. Otherwise the control SHALL apply the text and act at once. An error the recorder reports for the applied text afterwards, such as a selector that matches nothing, SHALL show on that row as defined for typed selectors.

In the frame target editor, Enter inside the selector input SHALL apply the text and close the editor, and "Use frame" SHALL be the only confirm control; the editor SHALL NOT show a separate "Set" button. "Done" on a list setup row and "Use frame" SHALL show the Enter key hint.

The typed selector of the selection keeps its "Select" button, and the step target editor keeps its "Use" button; both already apply the typed text.

#### Scenario: Done applies a typed item selector
- **WHEN** the item row of the list setup is open on `css=li.card`, the user types `.product` in its selector input without pressing Enter, and clicks "Done"
- **THEN** the recorder receives `css=.product` for the item level, and the row closes showing the `.product` chip

#### Scenario: Pending state
- **WHEN** the item row shows `css=li.card` and the user types `.product`
- **THEN** the input shows the amber border and dot until the text is applied or dropped

#### Scenario: Invalid pending text keeps the row open
- **WHEN** the user types `div[` in the item row's selector input and clicks "Done"
- **THEN** the row stays open, the input shows the inline error, and the item selector in effect is unchanged

#### Scenario: Accept applies pending text
- **WHEN** the list parent row is open with pending text `css=main ol` and the user clicks "Accept"
- **THEN** the list parent is set to `css=main ol` before the list setup is accepted

#### Scenario: Accept applies a pending exclusion
- **WHEN** the exclusion input holds `.sponsored` without pressing "Exclude" and the user presses Enter outside the panel inputs to accept
- **THEN** `.sponsored` is added to the exclusions before the list setup is accepted

#### Scenario: Use frame applies the typed frame selector
- **WHEN** the frame target editor is open, the user types `#checkout-frame` in its selector input, and clicks "Use frame"
- **THEN** the frame target is set to `css=#checkout-frame` and the editor closes

#### Scenario: Enter in the frame selector closes the editor
- **WHEN** the user types `#checkout-frame` in the frame selector input and presses Enter
- **THEN** the frame target is set to `css=#checkout-frame` and the editor closes

#### Scenario: Esc drops pending text
- **WHEN** the item row has pending text and the user presses Esc
- **THEN** the text is dropped and the item selector in effect is unchanged

### Requirement: Selector stack display
Where the panel shows an item container, it SHALL show the levels of the composed selector as a selector stack: one row per level, outermost first (list parent, then item container, then the field when one is shown), each row indented below the previous one with a connector, holding the level's name, the level's primary selector as a selector chip with that level's stripe color, and the level's match count (for a field, the containers holding a match out of the container count). Levels that are not set SHALL be omitted. The stack SHALL be used in the Rows section, the item proposal, the inspector of an item scoped selection, and the editor of an item scoped field. A field row in the field list SHALL show only the field's own chip, not the stack. The stack SHALL be display only. The recipe SHALL keep one scoped selector list per level.

#### Scenario: Stack for an item field
- **WHEN** the list parent is `id=rso`, the item container is `css=:scope > div > div`, and the selected element is an item scoped `h3`
- **THEN** the inspector shows a stack with rows for the list parent `rso`, the item `div > div` with the direct child marker, and the field `h3`, in that order and indented

#### Scenario: Stack without a list parent
- **WHEN** the confirmed item container has no list parent
- **THEN** the stack starts at the item container

#### Scenario: Field row shows one chip
- **WHEN** the field list shows an item scoped `title` field whose table has a list parent and an item container
- **THEN** the row shows one chip for the `title` selector and no list parent or item chip

#### Scenario: Stack is not interactive
- **WHEN** the user clicks a chip in the Rows section stack
- **THEN** nothing changes

### Requirement: Clear the selection
The selection panel SHALL offer a clear control. Clearing SHALL remove the selection, any item proposal shown for it, and a pending field edit, stop highlighting the selected element, and show the empty state: the pick strip with no inspector, candidates, or actions. The draft SHALL NOT change. Confirmed item containers SHALL stay highlighted.

#### Scenario: Clear after a pick with a proposal
- **WHEN** the user picks a title, the item proposal appears, and the user clicks the clear control
- **THEN** the proposal and the inspector disappear, no item container is set, and the draft's fields are unchanged

### Requirement: Typed selector for the selection
The selection panel SHALL accept selector text through the selector input, in the same `strategy=value` form as the list parent and item container fields. When the active table is a list, the text SHALL be resolved inside each item container and the selection SHALL have scope `item`; otherwise it SHALL be resolved against the document with scope `page`. When it matches, the typed candidate SHALL become the primary candidate, shown with its stability and match count, and the first element it matches (in the first container that holds a match for a list) SHALL become the selected element with its inspector. For a list the panel SHALL show the number of containers holding at least one match out of the container count. A candidate that matches in only some containers SHALL be accepted, and the panel SHALL offer to mark the field optional. Text that is invalid or matches nothing SHALL show an inline error and leave the previous selection in effect. The same input SHALL be available in the Pick section when nothing is selected and the active table is a list.

#### Scenario: Typed item selector
- **WHEN** 24 product cards are set and the user types `css=h3` with no element selected
- **THEN** the first card's `h3` becomes the selection, the primary candidate is `css=h3` with 24 matches, the scope is `item`, and the panel shows `24/24` coverage

#### Scenario: Partial match
- **WHEN** 10 result containers are set and the user types a selector that matches in 7 of them
- **THEN** the panel shows `7/10` coverage and offers to mark the field optional, and the field can be added

#### Scenario: Matches nothing
- **WHEN** the user types `css=.no-such-class`
- **THEN** an inline error says the selector matches nothing and the previous selection stays

### Requirement: Edit a saved field
The panel SHALL offer an edit action on each field in the list, by clicking the field's summary or an Edit button. Editing SHALL open the field in the selection panel, prefilled with its name, type, attribute, optional flag, dedup key flag, its saved selector candidates with current match counts, and its primary candidate; the field keeps its scope. The element the field's primary selector resolves to (inside the first container that holds a match for item scope) SHALL be selected and inspected, and every match SHALL be highlighted. When the field resolves nothing on the current page, the panel SHALL show the saved values with a zero-match notice and no selected element. While editing, a new pick or a typed selector SHALL replace the selection for the edited field, and the field options SHALL keep their edited values. "Update field" SHALL replace the field at its position with the edited values and selectors, the chosen candidate first, and refresh its fingerprint from the selected element. "Cancel" SHALL leave the field unchanged. Both SHALL return the panel to the empty state. The field being edited SHALL be marked in the field list, and other panel actions that act on the selection (list suggestion, list setup, pagination target, record as step) SHALL be unavailable while editing.

#### Scenario: Open a field for editing
- **WHEN** the draft has an item scoped `price` field of type `number`, marked optional, with a `testid` primary, and the user clicks its Edit button
- **THEN** the selection panel shows `price`, `number`, optional on, the `testid` candidate as primary with its count, and the first card's price element is selected and highlighted

#### Scenario: Change the primary candidate and update
- **WHEN** the user edits `price`, chooses its `css` candidate as primary, and clicks Update field
- **THEN** the field stays at the same position in the list and its first saved selector is the `css` candidate

#### Scenario: Re-pick while editing
- **WHEN** the user edits `title`, picks the subtitle element instead, and clicks Update field
- **THEN** the `title` field's selectors resolve the subtitle, its name and options are unchanged, and no new field is added

#### Scenario: Cancel an edit
- **WHEN** the user edits `title`, changes its type to `html`, and clicks Cancel
- **THEN** the `title` field keeps type `text` and its selectors

#### Scenario: Field not on the page
- **WHEN** the user edits a field whose selectors match nothing on the current page
- **THEN** the panel shows the field's saved values and candidates with 0 matches, a zero-match notice, and no selected element

### Requirement: Edit the item container
The Rows section of a list SHALL offer an Edit action. Editing SHALL open the list setup seeded from the set item container: the saved list parent and item container with their saved primary selectors taking priority over regenerated candidates, their candidates and current match counts, the saved exclusions, the number of siblings skipped as dissimilar, and the first three matched items' text as samples, with no "your pick" row. When the saved item selector was entered manually (or differs from the auto-generated primary candidate for the matched element), reopening Edit SHALL preserve that exact saved selector as the primary selector in both the item stack row and its selector input, label the item row as `manual`, and summarize "Adjust item level" as `manual selector`. The screen SHALL be titled for editing, SHALL show the item count before the edit next to the current one, and SHALL name the accept action "Update list". While editing, the same edits SHALL be available as in any list setup: pick or type the list parent and the item container, choose a primary candidate, adjust the item level and the list parent from the ladders, include all siblings, and add or remove exclusions. While the edited container differs from the saved one, the screen SHALL list every field of the table whose primary candidate would match in fewer of the new containers than there are, with its coverage against them, and SHALL say when a field would read nothing; while field counts are updating in the background, the field preview SHALL show a loading indicator ("Updating field counts…") with previous rows dimmed rather than blocking the form.

"Update list" SHALL replace the table's item container, list parent, and exclusions with the edited values, refresh the item fingerprint, and keep every field with its name, scope, and options. Field match counts SHALL be refreshed against the new containers, and a field that no longer matches SHALL show the zero-match warning. Updating SHALL NOT add a field. "Cancel" SHALL leave the item unchanged. Both SHALL close the list setup and return the panel to the empty state.

The Rows section SHALL offer Remove only while the table has no fields. When the set item container matches nothing on the current page, the Rows section SHALL say so and SHALL NOT offer Edit; the list parent re-pick SHALL stay available, and Remove SHALL stay available while the table has no fields.

Field editing SHALL be unavailable while the list setup is open.

#### Scenario: Open the confirmed item for editing
- **WHEN** 24 product cards are set with the product list as list parent and the user clicks Edit in the Rows section
- **THEN** the list setup shows the list parent and the card container with 24 items, all 24 cards highlighted, and Update list and Cancel actions

#### Scenario: Reopen Edit preserves a manually entered selector
- **WHEN** the user creates a list manually with item selector `css=tr.athing.comtr:has(.ind[indent="0"])`, saves the list, and then clicks Edit in the Rows section
- **THEN** the item stack row and its selector input show `tr.athing.comtr:has(.ind[indent="0"])` as the primary selector (not a regenerated selector such as `tr.athing.comtr` or `.comment`), the row shows the `manual` badge, and "Adjust item level" summarizes as `manual selector`

#### Scenario: Move to the broader level and update
- **WHEN** the user edits the list, chooses a level with 12 matches in "Adjust item level", and clicks Update list
- **THEN** the table's item container is that element with 12 matches, the field list is unchanged in names and count, and each field shows its refreshed match count

#### Scenario: Previous count shown
- **WHEN** the user edits a list of 11 items and chooses a level with 13 matches
- **THEN** the screen shows 13 items and that it was 11

#### Scenario: Field that would read nothing
- **WHEN** the user edits the list to a level under which the `rating` field's primary candidate matches in none of the 13 new containers and `title` matches in 11
- **THEN** the screen says 1 field would read nothing and lists `rating` with `0/13` and `title` with `11/13`

#### Scenario: Include all siblings after confirming
- **WHEN** 8 results were set with 1 sibling skipped as dissimilar, the user edits the list and turns on include all siblings, then updates
- **THEN** the item container matches 9 elements and no sibling is reported as skipped

#### Scenario: Re-pick the item container while editing
- **WHEN** the user edits the list and picks a different element that holds the first item for the item row
- **THEN** the setup shows that element as the item container with its match count, and the draft is unchanged until Update list

#### Scenario: Update breaks a field
- **WHEN** the user updates the list to a level under which the `price` field's selector matches nothing
- **THEN** `price` stays in the field list with the zero-match warning offering re-pick or mark optional

#### Scenario: Cancel keeps the item
- **WHEN** the user edits the list, changes the item selector, and clicks Cancel
- **THEN** the item container, list parent, exclusions, and fields are as they were before Edit

#### Scenario: Item not on this page
- **WHEN** the set item container matches nothing after a navigation
- **THEN** the Rows section shows a zero-match notice and Edit is absent

#### Scenario: No remove once locked
- **WHEN** the list `results` has a field
- **THEN** the Rows section offers Edit and no Remove

### Requirement: Table tab bar
The panel SHALL show a table tab bar with one tab per table of the draft, in recipe order, each with the table's name, its row count on the current page when known, an icon for its mode (a list icon for a list, a page icon for a page table, and a neutral icon for a table with no mode yet), and an error dot when the table has a validation error. One tab SHALL be active. A new draft SHALL start with one table named `items`. A pinned `+` tab at the end SHALL add a table (with a name unique among the draft's tables, kebab-case, defaulting to `page` when no table without an item container exists, else `table-N`) and activate it. When the tabs do not fit, the bar SHALL scroll horizontally and end with a "N more" control listing the hidden tables. Double-clicking a tab, pressing F2 on a focused tab, or choosing Rename in the table's "…" menu SHALL rename the table inline; a name that is not kebab-case or not unique SHALL be refused with an error and the previous name kept. The table's "…" menu SHALL offer Rename, Move left, Move right, Use for pagination, Clear table, and Remove table, and SHALL show the mode lock as defined in "Clear table". Remove table SHALL be offered only when the draft has more than one table and SHALL remove the table's item container and fields. Tabs SHALL be reorderable by dragging a tab, by Alt+Left and Alt+Right on a focused tab, and by Move left and Move right; the `+` tab SHALL NOT move and SHALL NOT be a drop target. The order of the tabs SHALL be the order of the recipe's tables. Use for pagination SHALL make the table the paginate block's driving table without moving any tab; it SHALL be unavailable, with the hint "list tables only", for a table without an item container, unavailable, with the hint "already drives it", for the table that already drives pagination, and unavailable, with the tooltip "Mark a pagination target first", while the draft has no paginate block. The driving table SHALL be the paginate block's chosen table, or, when none is chosen, the first table with an item container that the paginate block extracts. While the draft has a paginate block, the driving table's tab SHALL carry a "pages" badge with the tooltip "The runner follows pagination with this table", and, when it is the active table, its header SHALL carry a "pages" badge with the tooltip "This table drives the paginate block". Reordering SHALL NOT change the driving table and SHALL NOT offer undo. The active table SHALL receive picks, list suggestions, list setups, added fields, field edits, and item edits. Switching and reordering tabs SHALL be unavailable while the list setup is open.

#### Scenario: Add a page table
- **WHEN** the draft has the table `products` with 24 containers and the user clicks the `+` tab
- **THEN** the tab bar shows `products` and a new active table named `page` with no item container and no fields

#### Scenario: Rename rejects duplicates
- **WHEN** the user renames a table to `products` while a table `products` exists
- **THEN** the panel shows an error on the name and keeps the previous name

#### Scenario: Remove a table
- **WHEN** the draft has tables `page` and `products` and the user chooses Remove table on `page`
- **THEN** only `products` remains, it is active, and the draft has no `page` fields

#### Scenario: Drag to reorder
- **WHEN** the tabs are `results`, `summary`, `ads` and the user drags `ads` before `results`
- **THEN** the tabs read `ads`, `results`, `summary` and a saved recipe lists the tables in that order

#### Scenario: Primary table changes
- **WHEN** pagination is `next`, `results` and `ads` both have item containers, `results` drives pagination, and the user chooses Use for pagination on `ads`
- **THEN** the tabs keep their order, the "pages" badge moves to `ads`, and no toast is shown

#### Scenario: No badge without pagination
- **WHEN** the draft has no paginate block
- **THEN** no tab carries the "pages" badge, and Use for pagination is unavailable with the tooltip "Mark a pagination target first"

#### Scenario: Use for pagination on a page table
- **WHEN** the user opens the "…" menu of a table without an item container
- **THEN** Use for pagination is unavailable

#### Scenario: Overflowing tabs
- **WHEN** the draft has more tables than fit in the tab bar
- **THEN** the bar ends with a "N more" control that lists the hidden tables and activates the one chosen

#### Scenario: Mode icons
- **WHEN** the draft has a list `results`, a page table `summary`, and an empty table `table-3`
- **THEN** `results` shows the list icon, `summary` the page icon, and `table-3` the neutral icon

#### Scenario: Tabs locked during list setup
- **WHEN** the list setup is open on `results`
- **THEN** the other tabs cannot be activated and the tabs cannot be reordered

### Requirement: Host snapshots on deep pages
When the host needs the page's DOM snapshot without a pick, such as when the confirmed item container is edited, the snapshot SHALL succeed regardless of the document's nesting depth. The page SHALL attach its own snapshot to the item edit message, and a snapshot the host requests directly from the browser SHALL be transported in a form that does not depend on nesting depth.

#### Scenario: Edit items on a deeply nested page
- **WHEN** the confirmed item container sits inside a page nested more than 200 elements deep and the user clicks Edit on the Items card
- **THEN** the proposal reopens seeded from the confirmed container with no error

#### Scenario: Host snapshot of a deep document
- **WHEN** the host requests a snapshot of a document nested more than 200 elements deep
- **THEN** the snapshot is returned with every element present

### Requirement: Field fallback toggle
Each field row SHALL offer a `fallback` toggle next to `optional` and `key`, off by default, that sets the field's `fallback` value in the draft. A test run SHALL honor the value.

#### Scenario: Turn fallback on
- **WHEN** the user turns on `fallback` for field `desc` and saves
- **THEN** the saved recipe has `fallback: true` on `desc`

#### Scenario: Test run with fallback off
- **WHEN** the item container matches a block where the required field's primary candidate misses, and `fallback` is off
- **THEN** the test run drops that row and reports the missing field

### Requirement: Field container coverage
Each item scoped field row SHALL show the number of item containers in which the field's primary candidate matches, out of the container count, in the compact form `9/11`, with a tooltip naming it as items holding a match. A row whose coverage is below the container count SHALL show it in the warning tone.

#### Scenario: Partial coverage shown
- **WHEN** 11 containers are set and the field's primary candidate matches in 9
- **THEN** the field row shows `9/11` in the warning tone

### Requirement: Highlight matches the runner
The page highlight of item containers SHALL cover the same elements the runner resolves as containers for the same item block, including CSS selectors that start with `:scope`.

#### Scenario: Scope prefixed container selector
- **WHEN** the list parent is `id=rso` and the item container is `css=:scope > div > div > div` matching 11 elements
- **THEN** all 11 elements are highlighted as items

### Requirement: One mode per table
Each table of the draft SHALL be in one of three modes, derived from its content: a *list* when it has an item container, a *page table* when it has fields and no item container, and *no mode yet* when it has neither. Every field the recorder adds to a list SHALL have scope `item`, and every field it adds to a page table or to a table with no mode yet SHALL have scope `page`; the recorder SHALL NOT offer a scope choice. While a table has no fields, its item container MAY be set, edited, or removed. Once a table has a field, its mode SHALL be locked: the item container of a list SHALL stay editable but SHALL NOT be removable, and a page table SHALL NOT get an item container. When a table's first field is added and the table still has the name it was created with by default (`items` for the draft's first table, or the name the `+` tab gave it), the table SHALL be renamed `page` if it became a page table or `items` if it became a list, unless another table already has that name; a name the user typed SHALL NOT be changed.

A draft loaded from a saved recipe whose list holds `page` scoped fields SHALL keep those fields as they are and SHALL save, test, and run them as before. The panel SHALL mark each such field with a warning that it is read once from the page and SHALL offer "Move to page table", which moves the field with its selectors and options to the first table without an item container, creating a table named `page` (or the first free `table-N`) when none exists.

#### Scenario: Empty table has no mode
- **WHEN** a new draft starts
- **THEN** its table `items` has no item container, no fields, and the table header reads "No mode yet"

#### Scenario: First field makes a page table
- **WHEN** the table `items` has no mode yet and the user adds the page heading as a field
- **THEN** the field has scope `page`, the table is renamed `page`, and its header reads "Page · 1 row"

#### Scenario: First field locks a list
- **WHEN** the table `results` has an item container with 11 items and no fields, and the user adds a title field
- **THEN** the field has scope `item`, the header reads "List · 11 rows", and the Rows section offers Edit but no Remove

#### Scenario: User name is kept
- **WHEN** the user renamed the empty table to `search-info` and then adds a field without setting up a list
- **THEN** the table is still named `search-info`

#### Scenario: Old mixed table
- **WHEN** the user opens a saved recipe whose `products` list has an item field `title` and a page field `category`
- **THEN** `category` is shown with a warning and "Move to page table", and a test run still repeats `category` on every `products` row

#### Scenario: Move a page field out of a list
- **WHEN** the user chooses "Move to page table" on `category` and the draft has no table without an item container
- **THEN** a table `page` is created holding `category` with its selectors and options, and `products` keeps only its item fields

### Requirement: List setup
The panel SHALL offer a list setup screen in the Pick section of the active table. It SHALL open from the list suggestion ("Set up list" or the `L` key), from "Set up list manually…", from "Repeats N× — start a list table" and "New list table" (in the new table), and from Edit in the Rows section. It SHALL show, top to bottom: a header naming the table with a back control; the number of items on the page and where they come from; a selector stack with the list parent, the item container, and, when opened from a pick, the pick as a greyed "your pick" row with its coverage; the text of the first three items as samples, with a separator between the text parts of each item and a footer line (`+ N more · all highlighted on the page`, or `+ N more · highlighting items in view` when page highlights are capped to the viewport on a large list); the exclusions with their counts and an input to add one; two collapsed controls, "Adjust item level" and "Adjust list parent", each with a one-line summary; and the actions Accept and Cancel.

While the screen is open, item containers SHALL be highlighted on the page and the list parent outlined. When the number of matched item containers exceeds the viewport highlight cap, the overlay SHALL highlight only the matched containers currently in view (updating on scroll and resize) without blocking the sidebar, while the panel SHALL continue to report the exact full-page match count and show `+ N more · highlighting items in view`.

Resolving a selector edit in the list setup SHALL NOT block the sidebar UI. While resolution or recounting is in flight, the screen SHALL show lightweight loading indicators: a spinner with `Counting…` in the item count header, a spinner in the resolving stack row's count slot, and `Updating samples…` with dimmed previous samples. Back, Cancel (`Esc`), typing another selector, and Accept / Update list (`Enter`) SHALL remain responsive. If the user submits another edit, accepts, or cancels while background counting or highlighting is in flight, the superseded background work SHALL be stopped or ignored so it does not block or overwrite newer state.

Clicking the list parent or item row of the stack SHALL turn it into a selector input with a strategy choice, the value, the live match count, a pick control, and the candidate list, as defined for the selector input; a typed or picked value SHALL be applied as defined in "Editing the proposal fields".

"Adjust item level", when opened, SHALL list the pick and its ancestors up to the list parent, each with its distance from the pick (`↑1`, `↑2`, …), its top selector as a chip, and the number of matches of that level inside the list parent; the level the recorder proposes SHALL be marked "likely item"; a level whose matched elements are the same as another listed level SHALL be folded into a line naming that level; the "include all siblings" toggle SHALL be offered here. "Adjust list parent", when opened, SHALL list the ancestors of the item container, each with its chip and the number of children like the item, with the proposed one marked "likely list parent". Hovering a row of either list SHALL outline that element on the page; clicking it SHALL make it the item container or the list parent and recompute the items as defined in "Editing the proposal fields".

When the list parent or the item container resolves nothing, the screen SHALL show 0 items and name the level that matches nothing, and Accept SHALL be unavailable. Accept (or Enter) SHALL set the active table's item container, list parent, and exclusions and close the screen. When the screen was opened from a pick inside the new containers, the panel SHALL return to the selected element, now computed with scope `item` inside the containers and showing its coverage, without adding a field. When the pick is itself an item container, or is not inside one, the panel SHALL return to the empty Pick state with the message "List ready — pick fields inside an item". Cancel (or Esc) SHALL close the screen, leave the table unchanged, and return to the state it was opened from, including the list suggestion. Other tabs, the table's "…" menu, and field edits SHALL be unavailable while the screen is open.

#### Scenario: Open the setup from the suggestion
- **WHEN** the user picks a result title in an empty table, the suggestion says it repeats 11 times, and the user presses `L`
- **THEN** the list setup shows 11 items, the list parent `#rso`, the item container, the title as "your pick" with `11/11`, three samples, then the exclusions, then "Adjust item level" and "Adjust list parent", and the 11 items are highlighted on the page

#### Scenario: Large list highlights items in view while reporting exact count
- **WHEN** the user enters an item selector matching 245 elements on the page (above the highlight cap)
- **THEN** the list setup shows `245` items on this page, the samples footer reads `+ 242 more · highlighting items in view`, and the page overlay renders boxes only for matched containers currently in view (updating as the page scrolls)

#### Scenario: Resolving a heavy selector shows loading state and stays cancellable
- **WHEN** the user submits a selector in the list setup and resolution is still in flight
- **THEN** the header shows `Counting…` with a spinner, the resolving row shows a spinner in its count slot, samples show `Updating samples…`, and pressing Cancel (`Esc`) immediately closes the setup and cancels the in-flight work

#### Scenario: Submitting or editing supersedes in-flight work
- **WHEN** a previous selector resolution is still in flight and the user edits the selector again or accepts/cancels the list setup
- **THEN** the earlier in-flight resolution and highlight work are stopped or ignored and cannot overwrite the newer state

#### Scenario: Accept returns to the pick
- **WHEN** the user accepts the setup
- **THEN** the table has an item container with 11 items and no fields, and the Pick section shows the title selected with scope `item`, `11/11` coverage, and "Add field"

#### Scenario: Cancel keeps the table empty
- **WHEN** the user opens the setup from the suggestion and presses Esc
- **THEN** the table has no item container and the Pick section shows the title selected with the suggestion card again

#### Scenario: Pick is the item itself
- **WHEN** the user picked a whole result block, set up the list with that block as the item container, and accepts
- **THEN** the table has its item container, no field is selected, and the Pick section says "List ready — pick fields inside an item"

#### Scenario: Adjust the item level
- **WHEN** the user opens "Adjust item level" and chooses the level `↑4` with 13 matches
- **THEN** the item container becomes that level, the count reads 13, the samples and highlights update, and the stack shows the new item selector

#### Scenario: Same elements folded
- **WHEN** the levels `↑2` and `↑3` above the pick match the same 11 elements
- **THEN** "Adjust item level" lists `↑3` with its count and shows `↑2` as a line saying it matches the same elements as `↑3`

#### Scenario: Type the list parent by hand
- **WHEN** the user clicks the list parent row, chooses `id` in the strategy choice, and types `search`
- **THEN** the items are recomputed inside `#search`, the count and samples update

#### Scenario: List parent matches nothing
- **WHEN** the user types a list parent selector that matches nothing
- **THEN** the setup shows 0 items, says the list parent matches nothing, and Accept is unavailable

#### Scenario: Manual setup
- **WHEN** the user picks the page heading in an empty table, where nothing repeats, and chooses "Set up list manually…"
- **THEN** the list setup opens with empty list parent and item rows ready for input and Accept unavailable until the item matches at least one element

### Requirement: Picks outside the active list
When the active table is a list and a pick is outside every item container of the table, the Pick section SHALL show the selected element and a banner "Outside the <table> list", and "Add field" SHALL be unavailable for the active table. The banner SHALL offer "Add to <table>" naming the first table without an item container when one exists, else "New page table" with an editable name prefilled with the default new table name, and "Re-pick". When the picked element repeats on its own outside the list, the banner SHALL also say how many times it repeats and offer "New list table". When the pick is inside an item container of another list table, the banner SHALL instead say "Belongs to the <table> list", show that table's list parent and item container as a selector stack with the number of the item holding the pick, and offer "Switch to <table>" and "Re-pick". "Add to <table>", "New page table", and "Switch to <table>" SHALL activate (or create and activate) that table and recompute the kept selection for it, without adding a field. "New list table" SHALL create and activate a new table and open the list setup there from the kept selection. "Re-pick" SHALL start picking. These banners SHALL NOT be shown while a field is being edited or re-picked.

#### Scenario: Pick outside with a page table
- **WHEN** `results` is an active list with 11 items, a page table `summary` exists, and the user picks the result count line
- **THEN** the banner says "Outside the results list", "Add field" is unavailable, and choosing "Add to summary" activates `summary` with the line selected with scope `page`

#### Scenario: Pick outside with no page table
- **WHEN** `results` is the only table and the user picks the result count line
- **THEN** the banner offers "New page table" prefilled with `page`, and choosing it creates `page`, activates it, and keeps the line selected

#### Scenario: Repeating element outside the list
- **WHEN** the user picks a related search link that repeats 9 times outside the `results` containers
- **THEN** the banner says it repeats 9 times and offers "New list table", which creates a table and opens the list setup for the links

#### Scenario: Pick inside another list
- **WHEN** `results` is active, `ads` is a list with 2 items, and the user picks the title inside the first ad
- **THEN** the banner says "Belongs to the ads list", names item 1 of 2, and "Switch to ads" activates `ads` with the title selected with scope `item`

#### Scenario: No field added silently
- **WHEN** the user chooses "Add to summary" from the banner
- **THEN** `summary` has the same fields as before until the user adds the selection

### Requirement: Clear table
The table's "…" menu SHALL show the table's mode and, when the table has fields, a disabled line saying the mode is locked and that Clear table changes it. The menu SHALL offer Clear table when the table has fields or an item container. Clear table SHALL remove the table's fields, item container, list parent, and exclusions, keep its name and position, and leave the table with no mode. Clear table SHALL be unavailable while the list setup is open or a field is being edited.

#### Scenario: Locked mode hint
- **WHEN** the user opens the "…" menu of the list `results` with 3 fields
- **THEN** the menu shows that the mode is locked to list and offers Clear table

#### Scenario: Clear a list
- **WHEN** the user chooses Clear table on `results`
- **THEN** `results` has no fields and no item container, its header reads "No mode yet", and the next repeating pick in it shows the list suggestion

### Requirement: List outlines on the page
While picking with a list as the active table, the page overlay SHALL outline the active table's list parent in the list parent level color and its item containers in the item level color, the same colors the selector chips use for those levels, and SHALL lightly dim the rest of the page (skipping the dim above the dim cap). When a list has more matched item containers than the viewport highlight cap, the overlay SHALL render boxes only for the containers currently in view (updating on scroll and resize) so page interaction stays responsive, while the hover tag SHALL still report the exact 1-based index and full container count (`item k of N`). The item containers of other list tables SHALL get a muted dashed outline with a label naming the table and "list". The hover tag SHALL say "item k of N" when the hovered element is inside the k-th of the active table's N containers, and SHALL say "outside <table> list" in the warning color when it is outside all of them. With a page table or a table with no mode active, picking SHALL look as before. The overlay SHALL NOT use a color per table.

#### Scenario: Hover inside the list
- **WHEN** `results` is active with 11 containers, picking is on, and the user hovers the title in the third result
- **THEN** the 11 containers are outlined in the item color, the list parent in the list parent color, the rest of the page is dimmed, and the tag says "item 3 of 11"

#### Scenario: Hover inside a large list with viewport-capped outlines
- **WHEN** `comments` is active with 245 containers (above the highlight cap), picking is on, and the user hovers inside the 120th comment after scrolling it into view
- **THEN** only the containers currently in view have rendered outline boxes, and the hover tag says `item 120 of 245`

#### Scenario: Hover outside the list
- **WHEN** the user hovers the result count line above the results
- **THEN** the tag says "outside results list" in the warning color

#### Scenario: Other list muted
- **WHEN** `results` is active and `ads` is a list with 2 containers
- **THEN** the 2 ad containers have a muted dashed outline labeled `ads · list`

### Requirement: Hover walk while picking
In every picking mode (picking a field, picking a list level, re-picking a field or a step), Up or `[` SHALL move the hover target from the current target to its parent, and Down or `]` SHALL move it one step back toward the element under the pointer (the start element). Down at the start element SHALL do nothing. The walk SHALL stop below `body`. Moving the pointer onto another element SHALL reset the hover target to that element. Clicking while the target is walked up SHALL pick the walked target when the click lands inside it, and the element under the pointer otherwise. Alt+click SHALL use the element under the cursor through overlays as the start element, and the walk SHALL apply from it. A walked target SHALL be treated like a hovered one: while picking a list level it is refused with the same reason when out of range, and while re-picking its fingerprint score is shown. While the target is walked up, the hover tag SHALL show the distance from the start element (`↑1`, `↑2`, …) and the target's size in pixels, and a small marker SHALL label the start element "start".

#### Scenario: Walk up to a wrapper
- **WHEN** picking is active, the user hovers a result title, and presses Up twice
- **THEN** the highlight moves to the title's grandparent, the tag shows `↑2`, the repeat count, and the size, and the title carries the "start" marker

#### Scenario: Click picks the walked target
- **WHEN** the hover target is walked up to the result block and the user clicks the title inside it
- **THEN** the result block is selected, not the title

#### Scenario: Walk back down
- **WHEN** the hover target is walked up twice and the user presses Down once
- **THEN** the highlight moves to the title's parent and the tag shows `↑1`

#### Scenario: Pointer move resets the walk
- **WHEN** the hover target is walked up and the user moves the pointer onto another result's snippet
- **THEN** the snippet is the hover target and the tag shows no distance

#### Scenario: Walk while picking a list parent
- **WHEN** the user picks the list parent in the list setup, hovers a title, and presses Up until the target is the results wrapper
- **THEN** the wrapper is not refused and clicking selects it as the list parent

#### Scenario: Walk refused level
- **WHEN** the user picks the item level in the list setup and walks the target up above the list parent
- **THEN** the tag says the element is outside the list and a click is ignored

### Requirement: Pick hints
While picking, the page overlay SHALL show a hint strip at the bottom of the viewport reading "Picking", followed by "in <table>" when the active table is a list, with the key hints "↑ ↓ parent / child", "click to pick", "Alt+click through overlays", and "Esc cancel". The strip SHALL NOT take pointer events. While picking, the Pick section of the panel SHALL show "Picking on the page" with a Cancel control and, when an element is hovered, a hovering card with the walk distance when walked up, the repeat count when the target repeats, and a short path from the hover target down to the start element with the start element marked "start". The card SHALL show the hint "Wrappers are hard to click — hover any child and press ↑ until the whole item is outlined." Leaving picking mode SHALL remove the strip and the card.

#### Scenario: Strip in a list table
- **WHEN** `results` is an active list and the user starts picking
- **THEN** the bottom of the page shows "Picking in results" with the key hints

#### Scenario: Hovering card follows the walk
- **WHEN** the user hovers a result title and presses Up twice
- **THEN** the Pick section shows `↑2`, "11 similar siblings", and a path from the result block down to the title marked "start"

#### Scenario: Hints go away
- **WHEN** the user presses Esc while picking
- **THEN** the strip and the hovering card are gone

### Requirement: Inferred list parent
When a list setup opened from a pick proposes a list parent, and when a list setup opened manually or from a new list table gets an item container while no list parent was set or cleared by the user, the recorder SHALL use as list parent the nearest common ancestor of every matched item container that is below `body`, or no list parent when that ancestor is `body` or the document. The item container candidates SHALL then be computed relative to that list parent, and the item count SHALL not change. Such a list parent SHALL be marked inferred. The mark SHALL be shown as an "inferred" badge on the list parent row of the selector stack in the list setup and in the Rows section, and in the "Adjust list parent" summary. Picking, typing, choosing from the "Adjust list parent" list, or clearing the list parent SHALL remove the mark; a list parent the user cleared SHALL NOT be inferred again during the same list setup. Changing the item level SHALL keep the list parent and its mark. Accepting the list setup SHALL keep the mark on the table's item container for the rest of the session. The mark SHALL NOT be saved in the recipe; a list loaded from a saved recipe SHALL show no mark.

#### Scenario: Inferred from a pick
- **WHEN** the user picks a result title in an empty table and opens the list setup from the suggestion
- **THEN** the list parent row shows `#rso` with the "inferred" badge and "Adjust list parent" summarizes `#rso · inferred`

#### Scenario: Inferred in a manual setup
- **WHEN** the user opens "Set up list manually…" and picks one product card for the item row, and all 24 cards sit in the product grid
- **THEN** the list parent becomes the product grid marked inferred, the item selector is relative to it, and the count stays 24

#### Scenario: No list parent at body
- **WHEN** a manual setup's item selector matches elements whose nearest common ancestor is `body`
- **THEN** the list parent stays empty and nothing is marked inferred

#### Scenario: User choice removes the mark
- **WHEN** the list parent is inferred and the user types `id=search` in its row
- **THEN** the list parent is `#search` and shows no "inferred" badge

#### Scenario: Cleared stays cleared
- **WHEN** the user clears an inferred list parent and then picks another item level
- **THEN** the list parent stays empty

#### Scenario: Mark kept after accept
- **WHEN** the user accepts a setup with an inferred list parent
- **THEN** the Rows section stack shows the list parent with the "inferred" badge and its control reads "Change"

#### Scenario: Not saved
- **WHEN** the recipe is saved and opened again in a new recording session
- **THEN** the Rows section shows the list parent without the "inferred" badge and the saved recipe has no field for the mark

### Requirement: Match highlight for a pick
The page SHALL highlight in the match style every element that the selection's item-relative primary candidate resolves to, inside each item container, in these states:
- The list setup is open from a pick. The containers are the proposed items, and the candidate is the pick's top relative candidate shown on the "your pick" row.
- The active table has a set item container and the selection is inside one of its containers, with scope `item`. The containers are the table's non-excluded containers.

No match highlight SHALL be shown in these states:
- For a selection while the active table has no item container and no list setup is open, including while the list suggestion is shown and after a page-scoped field is added.
- For a selection outside every container.
- For a selection that is itself an item container.
- Inside excluded containers.

The highlight SHALL follow the selection: it SHALL update when the user walks the selection up or down or chooses another candidate, and it SHALL clear when the selection is cleared or a field is added. Editing a saved field SHALL keep highlighting every match of the edited field as defined in "Edit a saved field".

#### Scenario: Suggestion without green
- **WHEN** the user picks a result title in an empty table and the list suggestion appears
- **THEN** only the picked title is highlighted and no other title shows the match highlight

#### Scenario: Green during list setup
- **WHEN** the user opens the list setup from that pick and the proposal has 11 items
- **THEN** the title in each of the 11 items shows the match highlight

#### Scenario: Green after accepting the list
- **WHEN** the user accepts the setup and the panel returns to the title selected with scope `item`
- **THEN** the title in each item container shows the match highlight without adding a field

#### Scenario: Green on a later pick
- **WHEN** the list is set, a field was added, and the user picks the price inside the third item
- **THEN** the price in every item container that has one shows the match highlight

#### Scenario: Page table without green
- **WHEN** the active table has no item container and the user picks the page heading and adds it as a field
- **THEN** no match highlight is shown before or after adding it

#### Scenario: Walk out of the item
- **WHEN** the list is set and the user walks the selection up with Left past the item container
- **THEN** the match highlight clears

#### Scenario: Excluded container
- **WHEN** the list is set with the exclusion `.sponsored` and the user picks a title inside a normal item
- **THEN** titles inside the sponsored containers show no match highlight

### Requirement: Panel dropdown menus
The panel SHALL render its choice menus (the selector input's strategy choice and the field type choice) as panel menus in the panel's theme, not as browser-native select menus.

**Trigger**
- The trigger SHALL show the current value.
- It SHALL open the menu on click, Enter, Space, ArrowDown, or ArrowUp.

**Menu**
- The menu SHALL float below the trigger, or above it when there is not enough room below inside the panel.
- It SHALL NOT be clipped by the section that contains the trigger.
- It SHALL mark the current value with the accent background and SHALL focus it on open.

**Keys in an open menu**
- ArrowDown and ArrowUp SHALL move the active row, wrapping at the ends.
- Home and End SHALL jump to the first and last row.
- Typing a letter SHALL move to the next row whose name starts with it.
- Enter or Space SHALL choose the active row and close the menu.
- Escape SHALL close the menu without changing the value and SHALL NOT trigger any other panel or page shortcut, such as cancelling picking or the list setup.
- Tab SHALL close the menu.

**Mouse**
- Clicking a row SHALL choose it.
- Clicking outside the menu SHALL close it.

**Focus and roles**
- Choosing a row or closing the menu SHALL return focus to the trigger.
- The trigger SHALL expose a button role with an expanded state, and the menu SHALL expose listbox and option roles with the selected option marked.

#### Scenario: Choose with the keyboard
- **WHEN** the field type trigger shows `text`, the user focuses it, presses ArrowDown to open the menu, presses ArrowDown once, and presses Enter
- **THEN** the field type becomes `number` and focus is on the trigger

#### Scenario: Escape only closes the menu
- **WHEN** the list setup is open and the user opens the strategy menu of the item container input and presses Escape
- **THEN** the menu closes, the strategy is unchanged, and the list setup stays open

#### Scenario: Outside click closes
- **WHEN** a menu is open and the user clicks elsewhere in the panel
- **THEN** the menu closes and the value is unchanged

#### Scenario: Menu near the panel bottom
- **WHEN** the trigger is near the bottom of the panel and the menu would not fit below it
- **THEN** the menu opens above the trigger, fully visible

### Requirement: Field type menu content
The field type menu SHALL list `text`, `number`, `url`, `image`, `date`, `html`, and `markdown`, in that order. Each row SHALL show a glyph, the type name, and a short grey example of what the type reads.

#### Scenario: Type rows
- **WHEN** the user opens the field type menu
- **THEN** it lists the seven types in order, each with a glyph and an example, and the current type has the accent background

### Requirement: Humanize toggle
The Recipe section SHALL offer a "Humanize input" toggle with a short hint that it slows runs to look like a person and that it helps on sites with bot protection. The toggle SHALL show the draft's `browser.humanize`, off when it is absent. Turning it on SHALL set `browser.humanize` to `true` in the draft. Turning it off SHALL remove the key, and an empty `browser` block SHALL then be removed too. Saving SHALL write the value to the recipe. Editing a recipe SHALL keep its other `browser` keys (`proxy`, `timezone`, `locale`) unchanged. The recording session itself SHALL NOT use humanized input.

#### Scenario: Turn on and save
- **WHEN** the user turns on "Humanize input" and saves
- **THEN** the saved recipe has `browser.humanize` set to `true`

#### Scenario: Other browser keys kept
- **WHEN** a recipe with `browser.proxy` and `browser.timezone` is edited, the toggle is turned on, and the recipe is saved
- **THEN** the saved recipe keeps `browser.proxy` and `browser.timezone` and adds `browser.humanize` set to `true`

#### Scenario: Turn off removes the key
- **WHEN** a recipe whose `browser` block holds only `humanize: true` is edited, the toggle is turned off, and the recipe is saved
- **THEN** the saved recipe has no `browser` block

### Requirement: Field hover toggle
A saved field row SHALL show a `hover` toggle next to `optional`, `fallback`, and `key`, and the pick form SHALL show one next to `optional` and `key`, so the flag can be set before the field is added; both carry a tooltip saying the mouse is moved over the element before it is read. The pick form's toggle SHALL start off for a new selection and at the stored value when a saved field is opened for editing, and Add field or Update SHALL send its value. Toggling it SHALL update the draft field's `hover` flag, and saving SHALL write it to the recipe (left out when false). Editing a recipe SHALL show the stored value.

#### Scenario: Turn on hover
- **WHEN** the user turns on the `hover` toggle of a field and saves
- **THEN** the saved recipe's field has `"hover": true`

#### Scenario: Hover from the pick form
- **WHEN** the user selects an element, turns on `hover` in the pick form, and adds the field
- **THEN** the new field has `hover` on

#### Scenario: Edit keeps hover
- **WHEN** a recipe whose field has `"hover": true` is opened with `webscoop edit`
- **THEN** that field's `hover` toggle is on

### Requirement: Preview of hover fields
The recorder's preview SHALL NOT move the mouse pointer for hover fields; it SHALL read their elements as they are. Preview values of a field with `hover` on SHALL carry a visible badge stating the value is resolved on hover at run time, in the field row and in the results preview.

#### Scenario: Badge
- **WHEN** a field has `hover` on
- **THEN** its preview value shows the hover badge and the pointer is not moved by the preview

### Requirement: Panel input events stay out of the page
User input events that start inside the recorder UI (the panel, the overlay, and the results drawer) SHALL NOT reach event listeners the page registered in the bubble phase on its own elements, `document`, or `window`. This covers keyboard (`keydown`, `keyup`, `keypress`), text input (`beforeinput`, `input`, `change`, composition events), clipboard (`copy`, `cut`, `paste`), pointer, mouse (including `click`, `dblclick`, `auxclick`, `contextmenu`), `wheel`, and focus-change (`focusin`, `focusout`) events. Characters typed into panel inputs SHALL still appear there, and every panel control SHALL keep working, including its keyboard shortcuts, menus, and outside-click closing. Listeners the page registered in the capture phase still receive these events.

Focus SHALL stay in the panel while the user types there, whatever phase the page listens in and however it decides to move focus (including by checking `document.activeElement`, which is the recorder host while panel elements are focused). When focus moves from a panel element to a page element without a user gesture aimed at the page, the panel SHALL give focus back to the panel element, with its text selection, before the key's default action, so the typed character lands in the panel input. A gesture aimed at the page is a pointer press on the page outside the recorder UI, or Tab or Shift+Tab pressed in the panel; after such a gesture the focus move SHALL be kept. The focus guard SHALL be active only in recording sessions and in runs that show the panel for a re-pick, and SHALL NOT change page prototypes or wrap page listeners.

#### Scenario: Page does not steal focus while typing
- **WHEN** the page moves focus to its search box on any `keydown` it receives on `document`, and the user types `hello` into a panel text input
- **THEN** the panel input holds `hello` and the page's search box never gains focus

#### Scenario: Page click handler
- **WHEN** the page counts clicks with a bubble-phase listener on `document`, and the user clicks buttons in the panel
- **THEN** the page's count does not change and the panel buttons act

#### Scenario: Panel shortcuts still work
- **WHEN** focus is in the panel (not in an input) and the user presses a panel shortcut such as `p`
- **THEN** the shortcut acts as before

#### Scenario: Capture-phase thief
- **WHEN** the page listens for `keydown` on `window` in the capture phase and moves focus to its search box when `document.activeElement` is not an input, and the user types `hello` into a panel text input
- **THEN** the panel input holds `hello`, the page's search box is empty, and focus is in the panel input after each key

#### Scenario: User clicks the page search box
- **WHEN** focus is in a panel input and the user clicks the page's search box and types `abc`
- **THEN** the page's search box holds `abc` and focus stays there

### Requirement: Description inputs
The panel SHALL let the user edit every description of the draft:
- The expanded Recipe section SHALL show a multiline Description input below the Name input, holding the recipe description.
- The active table SHALL have a multiline description input directly below the table tab bar, holding that table's description. Switching tabs SHALL show the newly active table's description.
- Each row of the variables table SHALL have a single-line description input for that variable.

An edit SHALL be committed when the input loses focus. Leading and trailing whitespace SHALL be trimmed on commit, and an input left empty SHALL remove the description. A variable description SHALL NOT accept a line break. A description longer than 2000 characters SHALL be refused with an inline error, and the previous value SHALL stay in effect. Editing a recipe that has descriptions SHALL load them into these inputs, and saving SHALL write them back unchanged when not edited. Renaming a variable SHALL keep its description.

#### Scenario: Describe a table
- **WHEN** the user types "table of google search results" in the description input under the tab bar for table `results`, leaves the input, and saves
- **THEN** the saved recipe's table `results` has that description

#### Scenario: Descriptions survive edit
- **WHEN** a recipe with a recipe description, a table description, and a variable description is opened with `webscoop edit` and saved without changes to them
- **THEN** the saved file holds the same three descriptions

#### Scenario: Clearing removes the key
- **WHEN** the user empties the recipe Description input and saves
- **THEN** the saved recipe has no `description` key

#### Scenario: Line break refused for a variable
- **WHEN** the user presses Enter in a variable's description input
- **THEN** no line break is inserted

### Requirement: Picking inside iframes
Hover highlighting, picking, Alt-click-through, the page overlay, list setup, and browse-mode step recording SHALL work on elements inside same-origin iframes. Iframes added or reloaded during the session SHALL be included, and overlay boxes SHALL follow the element when the iframe or its document scrolls. The panel SHALL stay in the top window. An iframe whose document is not reachable (cross-origin) SHALL stay opaque: hovering or picking it selects the `<iframe>` element.

When the selection is inside an iframe, the selection details SHALL say so and show the frame target: candidates generated for the `<iframe>` element in the top document, ranked and verified like any other target. Fields and steps whose target is inside an iframe SHALL show a frame badge. Choosing the badge, or the "Edit" action in the selection details, SHALL open the frame target editor: its candidates with stability and match count, and a selector input, as for any target. Saving a frame edit SHALL apply it to every target of the draft that has the same frame target.

#### Scenario: Pick a field inside an iframe
- **WHEN** the user hovers and picks a product title inside a same-origin iframe
- **THEN** the overlay outlines the title, and the selection details show it inside the iframe with the frame target `id` `app`

#### Scenario: Cross-origin iframe
- **WHEN** the user picks inside a cross-origin iframe
- **THEN** the `<iframe>` element itself is selected

#### Scenario: Record a click inside an iframe
- **WHEN** browse mode is on and the user clicks a menu button inside a same-origin iframe
- **THEN** a `click` step is recorded with a target that has the iframe's `frame`

### Requirement: One frame per table
A table SHALL take its frame from its first field or item container: picked inside an iframe, the table gets that frame; picked in the top document, it has none. Once a table has a field or an item container, adding a field or setting an item container from a different frame, or from the top document when the table has a frame, SHALL be refused with a reason naming the table's frame. Clearing the table SHALL clear its frame.

#### Scenario: Field from another frame refused
- **WHEN** the active table reads from `iframe#app` and the user picks an element in the top document
- **THEN** "Add field" is disabled with a reason saying the table reads from `iframe#app`

### Requirement: Flows section
The Flows section SHALL list reusable flows and reactive flows in two labeled groups, each using the unified step-tree editor. The active recording target SHALL be selectable between `Steps` (main tree, shortcut `0`) and any flow via `Alt+F` (keys `1`–`9` for flows, plus creating a new flow). Each flow's menu SHALL offer replay, rename, make reactive/reusable, duplicate, delete, and reactive `maxRetries`/`recover` settings.

#### Scenario: Switch the active flow
- **WHEN** the user presses Alt+F and then 2
- **THEN** the second flow in the switcher becomes active and the next browse click is recorded into it

#### Scenario: Switch recording target to main Steps tree
- **WHEN** the user presses Alt+F and then 0
- **THEN** the main `Steps` tree becomes the active recording target

#### Scenario: Make a flow reactive
- **WHEN** the user chooses "make reactive" on `login-wall` and picks the "Log in" button
- **THEN** `login-wall` moves to the reactive group with that trigger

### Requirement: Recording across windows
The recorder SHALL run its panel in every window of the session, including popups opened by the page, but exactly one window SHALL own the panel at a time:
- a popup becomes the owner when it opens
- when the owner popup closes, its opener becomes the owner
- otherwise, a real pointer press or key press in a window makes that window the owner

Ownership SHALL NOT depend on the operating system's window focus.
- **The owner window** SHALL show the full panel. In a window narrower than 640 pixels, the owner panel SHALL start as a 34 pixel bar at the top that pushes the page down; expanding it SHALL open a temporary sheet over the page with the Flows section and the Pick and Browse controls, which Esc closes.
- **A non-owner main window** SHALL shrink the panel to a 30 pixel rail, giving the page the rest of the width.
- **A non-owner popup** SHALL show a 22 pixel strip at the top.
- **The rail and the strip** SHALL say that the panel is active in another window, and pressing them SHALL make their window the owner. Picking and browse recording SHALL work only in the owner window.
- **Popup restriction:** in a popup, "Add as field" SHALL be disabled with the reason "Fields extract from the main window".

#### Scenario: Login popup takes the panel
- **WHEN** a click in the main window opens a 500 pixel wide login popup
- **THEN** the popup shows the 34 pixel bar and owns the panel, and the main window shows the rail

#### Scenario: Closing the popup returns the panel
- **WHEN** the owner popup closes
- **THEN** the main window owns the panel again

#### Scenario: Clicking the strip
- **WHEN** the main window owns the panel and the user clicks the popup's strip
- **THEN** the popup owns the panel and the main window shows the rail

### Requirement: Fill picks
When the selection is an element a `fill` step can set, as defined by the steps capability, the selection panel SHALL offer "Add to flow as fill". It SHALL show what the fill will set, prefilled from the element's current state:
- typed text
- the chosen option's label
- `true` or `false` for a checkbox, switch, or radio
- the combobox's shown text
- the OTP boxes' joined characters

The value is stored as literal text unless the user chooses "make variable". The panel SHALL list the element kinds a fill supports.
- **Password inputs.** Picking or recording a fill on an `input[type=password]` SHALL create a secret variable, named from the input's label, `name`, or `id` (else `password`), unique in the recipe. The step's value becomes `{that name}`, and the typed value is kept as the variable's value for the session only.
- **File inputs.** Picking or recording a fill on an `input[type=file]`, or an element that opened a file chooser while browsing, SHALL create a `path` variable, named from the input's label, `name`, or `id` (else `file`), with an empty value. The user types the path. The panel SHALL show whether every path names an existing file, checked on the host.

#### Scenario: Pick a text input
- **WHEN** the user picks an email input holding `dev@example.test` and chooses "Add to flow as fill"
- **THEN** the active flow gains a `fill` step with value `dev@example.test`

#### Scenario: Password becomes a secret
- **WHEN** browse mode is on and the user types into a password input labeled "Password"
- **THEN** the step's value is `{password}`, `password` is a secret variable, and saving writes no password value

#### Scenario: File input becomes a path variable
- **WHEN** the user picks a file input named `video` and adds it as a fill
- **THEN** the step's value is `{video}`, `video` is a path variable with an empty value, and the panel shows the file check once a path is typed

### Requirement: Browse recording of form inputs
In browse mode the recorder SHALL record:
- toggling a checkbox, switch, or radio as one `fill` with `true` or `false`, replacing an earlier fill of the same target in the same browse session
- choosing an option of a combobox as one `fill` with `pickOption: true` and the option's label, targeting the combobox
- typing into an editable combobox without clicking a `role="option"` as one plain `fill` (without `pickOption`), targeting the combobox
- typing into OTP boxes as one `fill` on the first box with the joined characters
- choosing files in a file input or file chooser as one `fill` with a path variable, as defined in "Fill picks"

#### Scenario: Combobox choice
- **WHEN** the user types `Li` into a combobox and clicks the option `Lima`
- **THEN** one `fill` step with value `Lima` and `pickOption: true` targeting the combobox is recorded, and no separate click on the option

#### Scenario: Combobox free-text search
- **WHEN** the user types `mouse` into an `<input role="combobox">` and clicks the Search button without clicking any option
- **THEN** one `fill` step with value `mouse` and no `pickOption` targeting the combobox is recorded, followed by the click on the Search button

### Requirement: Variable kinds in the panel
The Recipe section's variables list SHALL show for each variable a "shown as" value:
- `text`: the value is URL-encoded in the URL
- `raw`: a text variable whose value is put into the URL unchanged; the row SHALL show the note "not encoded in URL" when the template uses it, and "no effect: fills are never encoded" when it does not
- `secret`: a flag on a text variable; the value is masked, kept for the session only, and never saved
- `path`: the default is saved
- `external`: the value is bound outside the recipe, in the config file or on the command line, and is read-only in the panel, with a hint "from config" or "from CLI"

The note of a variable's kind and the note of where it is used SHALL be shown on separate lines. For a variable bound in the recipe, "shown as" SHALL be a select offering `text`, `raw`, `secret`, and `path`; for an external variable it SHALL be a label. Choosing one of them SHALL make it the variable's only kind: choosing `raw` SHALL clear `secret` and set the type to text, and choosing `secret` or `path` SHALL clear `raw`. Marking a variable secret SHALL remove its default from the draft. Saving SHALL write `raw: true` for a raw variable and SHALL never write a secret variable's value.

#### Scenario: Externally bound password
- **WHEN** the config binds `pass` for this recipe and the user opens the recorder
- **THEN** the variables list shows `pass` as external with "from config", and its value cannot be edited

#### Scenario: Mark a variable raw
- **WHEN** the user chooses `raw` in the "shown as" select of `q` and saves
- **THEN** the row shows "not encoded in URL" on one line and "used in URL" on another, and the saved recipe declares `q` with `raw: true`

#### Scenario: Secret clears raw
- **WHEN** `token` is raw and the user chooses `secret`
- **THEN** `token` is shown as secret, and the saved recipe declares `token` with `secret: true` and without `raw`

#### Scenario: Raw variable used only in steps
- **WHEN** `code` is raw and only a `fill` step uses `{code}`
- **THEN** the row shows "no effect: fills are never encoded"

### Requirement: Target editor for steps, triggers, and the paginate target
The target of a step, a reactive flow's trigger, and the paginate block's target SHALL be edited with one target editor. The editor SHALL show:
- the target's chip (its primary candidate) when a target is set, or a dashed `none yet` placeholder when no target is set
- a line naming how many candidates the target has (when set)
- the actions "Pick" (when no target is set) or "Re-pick" (when a target is set), and "Edit selector"
- for steps whose target is optional (`wait`, `press`, `download`) and currently set, a subtle "Clear" action that removes the target from the step

**Edit selector.** "Edit selector" SHALL open the selector input below the target, prefilled with the primary candidate (or empty when no target is set).
- While the user types, the panel SHALL show how many elements the text matches on the current page of the target's window, inside the target's frame when it has one.
- With 0 matches, it SHALL warn that the selector matches nothing and still allow applying.
- With several matches, it SHALL say that the first match is used, and outline that match on the page.
- Invalid text SHALL show an inline error and disable applying.
- Applying with Enter or "Use" SHALL make the typed selector the target's first candidate, rated for stability like any generated candidate, followed by the previous candidates in their order. Esc SHALL close the input without change.

**Re-pick / Pick.** "Pick" or "Re-pick" SHALL put the target's window in picking mode, with the page strip "Picking target for <flow> · step <n>" (or "Picking trigger for <flow>", or "Picking pagination target"). The edited row SHALL show "re-picking…", and the Pick section SHALL show a header naming the target ("Target for <flow> · step <n>", "Trigger for <flow>", or "Pagination target") and a link back to it. After a pick, the Pick section SHALL show the selection details used for tables:
- the element card with tag, accessible name, and attributes rated stable or hashed
- the breadcrumb with the walk to parent and child
- the candidates generated for the element in page scope, verified against it and ranked, with match counts and stability, where a candidate whose first match is another element is marked "reads another element"
- the selector input

"Use for step" (or "Use for trigger", "Use for pagination") SHALL show the Enter key hint, SHALL also be applied by Enter while focus is not in a panel input, and SHALL save the ranked candidates, with the highlighted row first, and a fingerprint of the picked element. A candidate marked "reads another element" SHALL stay in the list but SHALL NOT be first unless the user highlights it. Cancel or Esc SHALL end picking and keep the previous target.

**Iframes.** An element picked inside an iframe SHALL show the "Inside iframe · Edit" card, and the saved target SHALL carry that frame.

**Popup steps.** Re-picking a step whose `window` is `popup` SHALL happen in the newest open popup, which becomes the panel's owner and shows the details in its compact sheet. While no popup is open, Re-pick SHALL be disabled with the reason "popup not open — replay steps 1–<n-1> first".

Changing a `fill` step's target SHALL keep its value, including a `{var}` reference.

#### Scenario: Typed selector for a step
- **WHEN** the user opens "Edit selector" on a click step, types `css=nav a.tab`, sees 1 match, and presses Enter
- **THEN** the step's first candidate is `css=nav a.tab` rated `medium`, and the previous primary candidate is second

#### Scenario: Typed selector matching several elements
- **WHEN** the typed text matches 3 elements
- **THEN** the panel says the first match is used and outlines it, and applying is allowed

#### Scenario: Re-pick shows the selection details
- **WHEN** the user chooses Re-pick on step 1 of `flow-2` and clicks the "Images" tab
- **THEN** the Pick section shows the element card, breadcrumb, and ranked candidates with match counts, and "Use for step" replaces the step's target with them

#### Scenario: Trigger uses the same editor
- **WHEN** the user re-picks the trigger of the reactive flow `login-wall`
- **THEN** the page strip reads "Picking trigger for login-wall", the Pick section header reads "Trigger for login-wall", and "Use for trigger" saves the new candidates on the trigger

#### Scenario: Popup closed
- **WHEN** step 3 of a flow has `window` `popup` and no popup is open
- **THEN** Re-pick on step 3 is disabled with "popup not open — replay steps 1–2 first"

#### Scenario: Fill keeps its variable
- **WHEN** the user re-picks the target of a fill step whose value is `{password}`
- **THEN** the step keeps the value `{password}`

#### Scenario: Enter uses the picked target
- **WHEN** the re-pick details for step 1 are shown and focus is not in a panel input
- **THEN** Enter does what "Use for step" does

#### Scenario: Enter in the typed selector applies the typed text
- **WHEN** the re-pick details are shown and the user types a selector and presses Enter in its input
- **THEN** the typed selector is applied, as with its "Use" button, and "Use for step" is not triggered

#### Scenario: Set target on a targetless wait step by typing or picking
- **WHEN** a `wait` step has no target and is opened in edit mode
- **THEN** the target row renders the target editor with `none yet`, "Pick", and "Edit selector" buttons, allowing the user to type a selector directly without picking first

#### Scenario: Clear target on an optional-target step
- **WHEN** a `wait`, `press`, or `download` step has a target set and the user clicks "Clear"
- **THEN** the target is removed from the step and the target editor returns to the `none yet` state

### Requirement: Drag feedback in panel lists

Every list in the panel that can be reordered by drag (fields, flow steps, Sequence blocks, and table tabs) SHALL give the same drag feedback:

- **Drag image:** the image that follows the cursor SHALL be a copy of the dragged row, held at the point where the user grabbed it, from the first movement of the drag. For the paginate block the image SHALL be its header row only. The dragged row SHALL stay in place and be dimmed until the drag ends.
- **Drop slot:** while the cursor is over a row of the same list, the drop target SHALL be the gap before that row when the cursor is in the row's first half (top half for vertical lists, left half for the tab bar), else the gap after it.
- **Drop line:** the panel SHALL show a 2px line in the accent color in the drop slot: horizontal for vertical lists, vertical for the tab bar. The line SHALL be fully visible for every slot, including the slot before the first row and the slot after the last row, also when the list scrolls. At most one line SHALL show at a time.
- **No-op slots:** no line SHALL show for the slot directly before or after the dragged row, and dropping there SHALL leave the order unchanged.
- **Drop:** releasing over a row SHALL move the dragged row into the slot the line shows. Ending the drag in any other way (Esc, release outside the list) SHALL remove the line and the dimming, and SHALL leave the order unchanged.
- **Sequence nesting:** Sequence blocks SHALL have slots at the top level and inside the paginate block. An empty paginate block SHALL offer one slot inside it. The paginate block SHALL show no slot inside itself while it is the dragged block.
- A row SHALL accept only rows dragged from its own list: dragging a field over a step, or a step of one flow over a step of another flow, SHALL show no line.

The `+` tab SHALL stay outside the drop targets as defined in "Table tab bar".

#### Scenario: Line shows the slot below the hovered field
- **WHEN** the fields are `title`, `price`, `url` and the user drags `title` with the cursor over the bottom half of `price`
- **THEN** a horizontal accent line shows between `price` and `url`, and dropping orders the fields `price`, `title`, `url`

#### Scenario: Line before the first row
- **WHEN** the steps are `click`, `fill`, `press` and the user drags `press` over the top half of `click`
- **THEN** a line shows above `click`, fully visible, and dropping orders the steps `press`, `click`, `fill`

#### Scenario: No line next to the dragged row
- **WHEN** the user drags the second field over the bottom half of the first field
- **THEN** no line shows, and dropping leaves the order unchanged

#### Scenario: Drag image under the cursor in the Sequence section
- **WHEN** the sidebar is scrolled down to the Sequence section and the user starts dragging a block by its handle
- **THEN** the copy of the block's row is under the cursor at the grab point from the first movement

#### Scenario: Paginate block drag image
- **WHEN** the user drags the paginate block
- **THEN** the drag image shows only its header row, and no line shows inside the paginate block

#### Scenario: Drop into the paginate block
- **WHEN** the Sequence is `flow login`, `paginate` with `extract results` inside, and the user drags `flow login` over the bottom half of `extract results`
- **THEN** a line shows inside the paginate block after `extract results`, and dropping puts `flow login` inside the paginate block after `extract results`

#### Scenario: Empty paginate block
- **WHEN** the paginate block has no blocks inside and the user drags `extract results` over its inner area
- **THEN** a line shows inside the paginate block, and dropping puts `extract results` inside it

#### Scenario: Tab line after the last tab
- **WHEN** the tabs are `results`, `summary`, `ads` and the user drags `results` over the right half of `ads`
- **THEN** a vertical line shows after `ads`, fully visible, and dropping orders the tabs `summary`, `ads`, `results`

#### Scenario: Cancelled drag
- **WHEN** the user drags a field and presses Esc
- **THEN** the line and the dimming go away and the order is unchanged

### Requirement: Downloads while recording
A recording session SHALL save every download its windows start in the download directory, with the run's name rules, and SHALL fire `download.saved`. The panel SHALL show a notice naming the saved file for a few seconds. When the session's start URL, or a Reopen, starts a download instead of loading a document, the session SHALL NOT fail: the window SHALL show a blank page with the panel, and the panel SHALL say that the URL downloaded the file.

In browse mode, a click that starts a download SHALL be recorded as a `download` step with the clicked target instead of a `click` step. When the start URL downloaded a file and the draft has no steps, the panel SHALL offer to add a targetless `download` step to the first flow.

#### Scenario: Record a download button
- **WHEN** browse mode is on and the user clicks a link that downloads `report.csv`
- **THEN** `report.csv` is saved in the download directory, the panel shows the notice, and the flow gains a `download` step targeting the link

#### Scenario: Start URL downloads
- **WHEN** `webscoop record 'https://docs.google.com/spreadsheets/d/{id}/export?format=xlsx' --var id=11Q` starts
- **THEN** the file is saved, the panel shows on a blank page saying the URL downloaded the file, and it offers a targetless `download` step

### Requirement: Sidebar shows the pick result
When a pick on the page lands, the panel SHALL scroll its body so that the card holding the result is fully visible:
- a pick in picking mode: the selected element inspector in the Pick section;
- a re-pick of a step target, a trigger, or the paginate target: the target editor's pick panel;
- a pick in re-pick mode: the re-pick panel.

The panel SHALL NOT scroll when the card is already fully visible. When the card is taller than the panel body, its top SHALL be aligned with the top of the body. The scroll SHALL move the panel body only and SHALL NOT scroll the page. A selection changed from inside the panel (the selector input, the breadcrumb, or the level keys) SHALL NOT scroll the panel body.

#### Scenario: Pick while the sidebar shows Fields
- **WHEN** the panel body is scrolled so the Pick section is above the visible area and the user picks an element on the page
- **THEN** the panel body scrolls until the inspector card is fully visible, and the page scroll position does not change

#### Scenario: Card already visible
- **WHEN** the inspector card is fully visible and the user picks another element on the page
- **THEN** the panel body scroll position does not change

#### Scenario: Re-pick a step target
- **WHEN** the user re-picks the target of a step far down in the Flows section and clicks an element on the page
- **THEN** the panel body scrolls until the target editor's pick panel is fully visible

#### Scenario: Breadcrumb does not scroll
- **WHEN** the user scrolls the panel so the inspector is half visible and clicks a breadcrumb level in it
- **THEN** the panel body scroll position does not change

### Requirement: Captures section
The Captures section SHALL list the draft's captures, one row each, with the name, the `match` pattern in monospace (ellipsized, full on hover), and a live badge with the number of URLs in the session's request log that match it ("1 match", "2 matches", "0 matches yet"), followed by "waits for N" and "required" or "optional". The row's caret or badge SHALL expand the list of matched URLs. A "…" menu SHALL offer Edit, Show in picker, and Delete. The section's "Pick from network" action SHALL open the Network picker. The badge SHALL update as requests arrive. An optional capture with no matches SHALL stay neutral.

A required capture with no matches SHALL show an amber notice in the section saying it has not matched yet and that a run now would fail, with actions "Make optional" and "Open picker", and the footer SHALL show the number of unmatched required captures. Save SHALL stay enabled (frame N7).

#### Scenario: Live badge
- **WHEN** the draft has capture `videos` with match `/playlist\.m3u8(\?|$)` and the page fetches the playlist
- **THEN** the `videos` row's badge changes from "0 matches" to "1 match"

#### Scenario: Required capture unmatched
- **WHEN** a required capture has no match in the request log
- **THEN** the section shows the amber notice with "Make optional" and "Open picker", the footer shows "1 unmatched", and Save is enabled

#### Scenario: Make optional
- **WHEN** the user presses "Make optional" in the notice
- **THEN** the capture becomes optional and the notice disappears

### Requirement: Network picker
The Network picker SHALL list the requests in the session's request log, newest first, and SHALL update live. It SHALL offer a filter field matching the URL, host, or MIME type, and filter chips Media (default), XHR/Fetch, and All, each with its count, plus a counter "N requests · M shown" that ellipsizes when space runs out. Each row SHALL show the end of the path first, with the middle of the URL ellipsized, the relative time, and a second line with method, status, shortened host, MIME type, and a frame badge: teal with the frame's host for a request from an iframe, blue "popup" for a request from a popup. Hover or the right arrow SHALL show the full URL with a copy action.

- **Manifests first:** HLS and DASH manifests (`.m3u8`, `.mpd`) and media files SHALL carry a "stream" badge and float above other rows.
- **Segments grouped:** media segment requests (`.ts`, `.m4s`, `.aac`, and similar) that share a path prefix SHALL fold into one dimmed, expandable group row such as "video0.ts … video41.ts · 42 segments", sorted below the manifests.
- **Deduped:** requests for a URL already listed SHALL NOT add rows; the row SHALL show a repeat count such as "×3". Range requests (status 206) for the same URL without its query string SHALL count as repeats.
- **Empty:** when the active filter shows nothing, the picker SHALL say so per filter ("No media requests yet"), hint "Play the video or navigate in the page, requests appear here live", and offer "Show all N" when All has rows.

Up and Down SHALL move through rows, Enter or a click SHALL pick the row, and Esc SHALL close the picker. In a popup that owns the panel, the picker SHALL open as a compact sheet over the page showing only the picker (frame N2b); picking a row there SHALL open the capture editor in the main window.

#### Scenario: Picker shows the playlist
- **WHEN** a player iframe from `iframe.mediadelivery.net` fetched `…/playlist.m3u8` and the user opens the picker
- **THEN** the Media filter lists the playlist first with a "stream" badge and a teal `iframe.mediadelivery.net` badge

#### Scenario: Segments fold
- **WHEN** the page fetched `video0.ts` through `video41.ts` under the same path
- **THEN** the picker shows one dimmed group row "video0.ts … video41.ts · 42 segments" below the manifests

#### Scenario: Repeat count
- **WHEN** the playlist was fetched three times
- **THEN** the picker shows one row for it with "×3"

### Requirement: Capture editor
Picking a row SHALL open the capture editor, showing the picked URL and its frame, with:
- **name**: prefilled `videos` for a stream row and `requests` otherwise, made unique against tables and captures
- **pattern**: chips filename (default), extension, host + ext, and exact URL, each with its live match count, and a monospace regex input. The filename chip SHALL give the last path segment, regex escaped, preceded by `/` and followed by `(\?|$)`; extension SHALL give `\.<ext>(\?|$)`; host + ext SHALL give the escaped host, `/.*`, and the extension pattern; exact URL SHALL give the whole URL escaped. Picking a chip SHALL fill the input, and editing the input SHALL deselect the chips.
- **matches**: the number of matching requests in the log with the matching URLs listed, updating live
- **count**: a stepper, default 1
- **optional**: a toggle, off by default, with the note "required · the run fails if fewer match"
- **output**: a line naming the table and its columns

The helper under the input SHALL say the pattern is matched against the full request URL and is case-sensitive. When the exact URL chip is selected, the helper SHALL say "Matches only this URL. Other pages or videos won't match." (frame N3b). When the input does not compile, the helper SHALL be replaced by the regex error, matches SHALL say to fix the pattern, and "Add capture" SHALL be disabled (frame N6). "Add capture" (Enter) SHALL add the capture to the draft; Cancel (Esc) SHALL close the editor. Edit from a capture's menu SHALL open the same editor for that capture.

#### Scenario: Filename chip is the default
- **WHEN** the user picks `https://vz-aa93bf80-5cb.b-cdn.net/0999851b/playlist.m3u8` and the log also holds `…/1080p/video.m3u8`
- **THEN** the editor selects filename with `/playlist\.m3u8(\?|$)` and 1 match, and extension shows 2

#### Scenario: Invalid pattern
- **WHEN** the user edits the pattern to `\.m3u8(\?|$`
- **THEN** the error appears under the input, no chip is selected, and "Add capture" is disabled

#### Scenario: Exact URL hint
- **WHEN** the user selects the exact URL chip
- **THEN** the helper says the pattern matches only this URL

### Requirement: Captures in the panel test run
The panel's test run SHALL apply the draft's captures with the run's matching and waiting, and the results drawer SHALL show one tab per capture after the table tabs, with its rows, its JSON view, its status (`ok`, `partial`, `missing`), and its row count.

#### Scenario: Test run with a capture
- **WHEN** the draft has a table `page` and a capture `videos` and the user runs a test
- **THEN** the drawer shows a `page` tab and a `videos` tab holding the playlist row

### Requirement: Capture wait in the sequence
When the draft has captures, the Sequence section SHALL end with a fixed line "wait for captures" that cannot be dragged, edited, or removed, and that is not saved as a block. A draft with captures and no flows or tables SHALL show its default sequence as "open URL · wait for captures".

#### Scenario: Wait line
- **WHEN** the draft has a default sequence with `extract results` and a capture `videos`
- **THEN** the Sequence section shows `extract results` followed by the fixed "wait for captures" line

### Requirement: Injection and startup failure diagnostics
When recorder injection or sidebar startup fails on a loaded page, the recording session SHALL emit an error message describing the failure reason to the terminal and SHALL keep the browser window and session open so the user can inspect the page or navigate elsewhere.

#### Scenario: Injection error surfaced to terminal
- **WHEN** evaluating the recorder script or setting up the isolated world fails with a non-transient error on a loaded page
- **THEN** the session logs the error reason to the terminal and keeps the browser window open

#### Scenario: Sidebar fails to report ready after load
- **WHEN** a target page finishes loading and the recorder UI does not become ready (for example due to a non-http(s) URL or a startup exception inside the page)
- **THEN** the session logs the reason the sidebar did not open to the terminal and keeps the browser window open

#### Scenario: Transient mid-navigation races stay silent
- **WHEN** a page redirects immediately after committing a navigation before injection completes on the intermediate document
- **THEN** no spurious error is logged for the superseded document and the recorder mounts normally on the final page

### Requirement: Deduplicated navigation logging
When a page triggers repeated same-document navigation events with the same URL as the currently recorded page URL, the recording session SHALL NOT emit duplicate navigation log lines.

#### Scenario: Repeated replaceState with identical URL
- **WHEN** a loaded page invokes `history.replaceState` multiple times with its current URL
- **THEN** the session logs the navigation once instead of repeating identical URL lines

### Requirement: Disabled step presentation and toggle
The Flows section of the recorder sidebar SHALL preserve `id`, `disabled`, and `generatedBy` on steps through draft edits and saves, and SHALL present disabled steps according to design frames `B4f`, `B4h`, and `B4i`:
- A disabled step row SHALL display a muted dashed border (accent-tinted dashed on disabled `agent` steps, neutral dashed on standalone disabled steps), subtle strikethrough on its goal or target summary, and a compact `disabled` pill in `StepMeta`.
- The row's Replay action SHALL be dimmed and non-interactive while disabled, while Edit and Remove SHALL remain active so saved `agent` goals can still be inspected or deleted.
- Every step row SHALL offer a quick power-icon enable/disable toggle (hover-revealed on active rows, always visible on disabled rows), and the expanded step editor SHALL include a `disabled` toggle below `optional` (plus a `disabled` badge in the expanded header when disabled).
- When a flow contains at least one disabled step, the flow's step count badge SHALL display `active/total` (with muted `/total`) and a tooltip stating `"<active> active · <disabled> disabled"`.

#### Scenario: Toggling a step disabled and re-enabled in the recorder
- **WHEN** the user clicks the quick power toggle on an active step in a flow of 3 steps
- **THEN** the step sets `disabled: true`, shows the dashed row style and `disabled` pill, updates the flow counter to `2/3`, and clicking the toggle again restores it to active (`3`)

### Requirement: Generated-step provenance display
The Flows section of the recorder sidebar SHALL display provenance for steps carrying `generatedBy` according to design frames `B4f`, `B4g`, and `B4i`:
- When `generatedBy` matches the `id` of a step in the same flow, `StepMeta` SHALL display a compact `from #<N>` sparkle pill (where `<N>` is the 1-based position of the source step).
- Consecutive `generatedBy` steps positioned directly beneath their disabled source `agent` step SHALL render a soft `2px` accent-tinted left provenance rail while keeping their row surface, controls, and actions at full contrast (fully editable, reorderable, and deletable).
- Hovering either the disabled source `agent` step or any linked `from #<N>` badge SHALL pair-highlight the source `agent` step and all sibling steps sharing that `generatedBy` id, with a tooltip showing the source step's saved goal.
- When `generatedBy` does not match any step `id` in the flow (source step removed), no left rail SHALL be rendered and the pill SHALL fall back to a neutral `frozen` sparkle badge with tooltip `"Generated from a frozen agent step (source step removed)"`.

#### Scenario: Linked generated steps show rail and index badge
- **WHEN** flow step 2 is a disabled `agent` step with `id: "ag-1"` and steps 3 and 4 have `generatedBy: "ag-1"`
- **THEN** steps 3 and 4 display the `from #2` sparkle pill and the soft left provenance rail, and remain editable

#### Scenario: Orphaned generated step falls back to neutral frozen badge
- **WHEN** the user deletes the disabled `agent` step (`id: "ag-1"`) from the flow
- **THEN** the remaining `generatedBy: "ag-1"` steps stay in the flow, drop the provenance rail, and show the neutral `frozen` pill

### Requirement: Tag inputs
The expanded Recipe section (`RecipeBar`) SHALL include a Tags chip input below the Description input holding the draft's tags.
- Typing a valid kebab-case tag (`^[a-z0-9]+(?:-[a-z0-9]+)*$`) and pressing `Enter` or `,` (or blurring with non-empty text) SHALL add the tag to the draft, ignoring duplicates silently, and clear the input.
- Typing an invalid tag and attempting to add it SHALL refuse the edit with an inline error and leave the draft's tags unchanged.
- Clicking a tag chip's remove button (or pressing `Backspace` in an empty tag input) SHALL remove the tag from the draft.
- Editing an existing recipe that has `tags` SHALL load those tags into the chip input, and saving SHALL persist the draft's tags (omitting `tags` from the saved JSON when empty).

#### Scenario: Add and save tags in recorder
- **WHEN** the user types `websearch`, presses `Enter`, types `job-listing`, presses `Enter`, and saves the recipe
- **THEN** the saved recipe JSON holds `"tags": ["websearch", "job-listing"]`

#### Scenario: Invalid tag shows inline error
- **WHEN** the user types `bad tag!` and presses `Enter` in the Tags input
- **THEN** an inline error is shown next to the Tags input and the draft's tags remain unchanged

#### Scenario: Tags survive edit and removal
- **WHEN** a recipe with `"tags": ["websearch", "en"]` is opened with `webscoop edit`, the user removes `en`, and saves
- **THEN** the saved recipe JSON holds `"tags": ["websearch"]`

### Requirement: Delete saved recipe from the recorder panel
When the recorder session is editing an existing saved recipe or a draft that has been saved during the session, the Recipe section header SHALL show a delete control. Unsaved new drafts SHALL NOT show the delete control.

#### Scenario: Delete control visibility on saved recipe vs unsaved draft
- **WHEN** the recorder opens a new unsaved draft
- **THEN** the Recipe section header does not render the delete button
- **WHEN** the draft is saved or the session was opened with `--edit`
- **THEN** the Recipe section header renders the delete button

#### Scenario: Inline confirmation and cancel
- **WHEN** the user clicks the delete button in the Recipe section header
- **THEN** an inline confirmation bar appears naming the saved recipe with Cancel (`Esc`) and Delete actions, and clicking Cancel or pressing `Esc` dismisses it without deleting the recipe

#### Scenario: Confirming deletion in the recorder panel
- **WHEN** the user confirms Delete in the inline confirmation bar
- **THEN** the host removes the saved recipe file, clears any cooldown entry for that recipe, logs the deletion, and ends the recording session cleanly

### Requirement: Live log drawer and stop control for agent replay and full test run
Replaying an `agent` step or running a Full test run SHALL open the bottom drawer in live-log view, stream each navigation, page transition (`page`), flow step, and agent turn (`turn`, `action`, `target`, `reason`, `result`, `submit`) as it executes, display running status with progress and elapsed time, and provide a **Stop** control in both the drawer header and footer that aborts the active run cleanly.

#### Scenario: Replaying an agent step streams live turns
- **WHEN** the user clicks Play on an `agent` step
- **THEN** the bottom drawer opens immediately showing running status, turn progress, and each completed turn as it arrives, followed by a completion or error summary banner when finished

#### Scenario: Full test run streams page transitions in the live log
- **WHEN** a Full test run advances across multiple pages via pagination
- **THEN** the live log drawer appends a `page` entry for each page transition showing the page number, pagination kind, row count, and status

#### Scenario: Stopping an active agent replay or full test run
- **WHEN** the user clicks Stop while an agent replay or Full test run is in progress
- **THEN** the host aborts the in-flight execution, stops further turns, steps, or pages, and the drawer displays a stopped outcome banner

### Requirement: Custom portal tooltip replacing native title attributes
The recorder panel SHALL render tooltips using a reusable custom tooltip component mounted in a shadow-root portal with automatic top/bottom flipping and viewport clamping, and SHALL NOT use native HTML `title` attributes on recorder UI elements.

#### Scenario: Tooltip shows on hover and focus without native title
- **WHEN** the user hovers or keyboard-focuses a control with a tooltip in the recorder panel
- **THEN** the custom tooltip bubble appears inside the shadow-root portal clamped within the viewport, and the trigger element carries no native `title` attribute

### Requirement: Multiline textarea keyboard behavior in the recorder panel
Multiline textareas in the recorder panel (including the `agent` step goal field) SHALL use a reusable auto-growing textarea component where `Enter` and `Shift+Enter` insert a newline without closing the parent editor, and `Ctrl+Enter` (or `Cmd+Enter`) commits and closes the step editor.

#### Scenario: Enter and Shift+Enter insert newlines in agent goal
- **WHEN** the user is editing an `agent` step's goal and presses `Enter` or `Shift+Enter`
- **THEN** a newline is inserted in the goal textarea and the step editor stays open

#### Scenario: Ctrl+Enter closes the step editor
- **WHEN** the user is editing an `agent` step's goal and presses `Ctrl+Enter` or `Cmd+Enter`
- **THEN** the goal is committed and the step editor closes

### Requirement: Agent step navigation-only callout
The expanded edit state of an `agent` step SHALL display a bordered callout box stating that `agent` is strictly for navigation and page interaction and directing users to Tables or Captures for data extraction.

#### Scenario: Navigation-only callout visible in agent editor
- **WHEN** the user opens or adds an `agent` step in edit state
- **THEN** a callout box is visible in the editor stating that `agent` is strictly for navigation and page interaction and to use Tables or Captures to extract data

### Requirement: Sub-recipe field rows and target picker
The recorder Fields section SHALL provide a `+ Sub-recipe` action and render `type: "recipe"` rows with the target recipe name, URL-override badge (`URL <- field: <name>`, `URL <- picked href`, or `URL: child template`), bound variable count, and missing-variable warnings. The searchable target picker SHALL show output shape badges (`{ object }`, `[ list ]`, `{ tables }`) and disable cyclic targets as `Creates cycle`.

#### Scenario: Cyclic target recipe is disabled in the picker
- **WHEN** the user opens the target recipe picker while editing `jobs-list`
- **THEN** `jobs-list` (and any recipe that transitively references `jobs-list`) is disabled and labeled `Creates cycle`

### Requirement: Sub-recipe URL override and variable mapping editor
Expanding a `type: "recipe"` field SHALL display an amber `Override child URL` card (struck-through child URL template, `Sibling field` / `Picked element` toggle, live Row 1 preview), a `Variables` mapping table (`Field`, `Var`, `Static`, and dimmed `skipped · URL overridden` for URL-only vars), and `optional`, `delayMs`, and `timeoutMs` options.

#### Scenario: Configuring URL override from a sibling field
- **WHEN** the user adds a `type: "recipe"` field, selects `workatastartup-job`, enables `Override child URL`, and chooses `Sibling field` `job_url`
- **THEN** the amber override card strikes through the child URL template, shows a live Row 1 URL preview, and dims the child's URL-only `id` variable as `skipped · URL overridden`

#### Scenario: Missing required child variable blocks invalid state clearly
- **WHEN** `Override child URL` is off and a required child variable `slug` has no binding or default
- **THEN** the compact row shows a missing-variable warning badge and the expanded editor highlights `slug *` with a validation note

### Requirement: Sub-recipe test preview
The recorder Results drawer SHALL support a `Quick` preview (showing each row's target recipe and resolved URL/vars without executing child recipes) and a `Full` preview that samples `type: "recipe"` fields on the first 3 rows and displays their nested object/array values.

#### Scenario: Quick preview avoids executing sub-recipes
- **WHEN** the user runs a Quick preview on a table with a `type: "recipe"` field
- **THEN** each row displays `-> <recipe> (URL: ...)` without opening detail tabs

#### Scenario: Full preview samples the first 3 rows
- **WHEN** the user runs a Full preview on an 11-row table with a `type: "recipe"` field
- **THEN** the recorder executes the sub-recipe for the first 3 rows, displays their returned object/array preview, and indicates that sub-recipes were sampled on the first 3 rows

### Requirement: Parameterized step target editing
The recorder step target editor SHALL display a `{var}` badge when a target selector contains variables, highlight `{name}` tokens inside the selector input, offer clickable `{var}` insert chips (with `secret` variables shown locked and disabled), and show a live evaluated preview using test values from Variables. Unset test values SHALL display an amber warning while still allowing save, and inserting a `secret` variable SHALL display a red validation error and disable saving.

#### Scenario: Live evaluated preview with test variable value
- **WHEN** a `click` step target selector is `role` `link|{title}` and `title` has test value `"Senior Staff Engineer"`
- **THEN** the editor shows the highlighted `{title}` token and a live preview `Evaluated: link|"Senior Staff Engineer" -> 1 match`

#### Scenario: Secret variable is blocked in step target editor
- **WHEN** the user types `{api_key}` (declared `secret: true`) into a step target selector
- **THEN** the editor shows a red validation error and disables applying the selector

### Requirement: Outside-click dismissal for all panel pop-up menus
Every floating pop-up menu in the recorder panel—including the flow "…" menu, the flow switcher ("into <flow>"), the table "…" menu, the tab-bar overflow menu, the capture "…" menu, the "+ Add step" menu, and all `Dropdown` choice menus—SHALL close when the user clicks or taps outside the menu and its trigger, whether inside the panel's shadow root or on the host page, and SHALL close on `Escape`.

#### Scenario: Clicking outside a flow menu closes it
- **WHEN** the user opens a flow's "…" menu and clicks elsewhere in the panel or on the page
- **THEN** the flow menu closes immediately

#### Scenario: Clicking outside the flow switcher closes it
- **WHEN** the user opens the flow switcher via "into <flow>" or Alt+F and clicks elsewhere in the panel or on the page
- **THEN** the flow switcher closes immediately

### Requirement: Wait step mode editing and collapsed summaries
In the recorder panel, a `wait` step SHALL expose its five modes through a "wait for" `Dropdown` inside `StepEditor` offering:
- `Delay (ms)` (fixed ms)
- `Element appears` (visible)
- `Element disappears` (detached or hidden)
- `Network idle` (no requests)
- `Response URL` (regex)

Switching the "wait for" mode SHALL update the step's `until`, `target`, and `value` cleanly so the step remains valid or ready to configure:
- `Delay (ms)` shows the numeric `duration` (ms) input and hides the `timeout` row;
- `Element appears` and `Element disappears` show `TargetEditor` (pick, edit selector, clear) plus `window`, `timeout`, and `optional`;
- `Network idle` shows a short explanatory note plus `window`, `timeout`, and `optional`;
- `Response URL` shows a monospace `pattern` regex input (with live regex validation error if invalid) plus `window`, `timeout`, and `optional`.

Collapsed `wait` step rows SHALL display a concise single-line summary for every mode:
- Delay: `<ms>ms` (e.g. `1000ms`)
- Element appears: `appears · <target chip or summary>`
- Element disappears: `disappears · <target chip or summary>`
- Network idle: `networkidle` badge
- Response URL: `response · <pattern>`

#### Scenario: Switch a wait step between modes in StepEditor
- **WHEN** the user opens a `wait` step in edit mode and switches "wait for" from `Delay (ms)` to `Network idle`
- **THEN** `until` becomes `"networkidle"`, the ms `value` is cleared, the `duration` input is hidden, and the `timeout` and `optional` controls appear

#### Scenario: Collapsed wait rows show distinct summaries per mode
- **WHEN** a flow contains `wait` steps for delay, appears, disappears, networkidle, and response
- **THEN** each collapsed row displays its mode and concise summary (`1000ms`, `appears · <target>`, `disappears · <target>`, `networkidle`, `response · <pattern>`) on one line

### Requirement: Automatic loading-state detection and suggestion
While the recorder is attached to a page (during Browse recording and after initial page load), the injected page script SHALL observe transient loading indicators—including elements with loading ARIA semantics (`role="progressbar"`, `role="status"`, `aria-busy="true"`), loading class/id/test-id tokens (`spinner`, `loading`, `loader`, `skeleton`, `shimmer`, `busy`, `progress`), or loading state attribute toggles—that appear (or become visible/active) and subsequently disappear (or hide/deactivate).

When a candidate loading element appears, the observer SHALL immediately generate and snapshot its selector candidates and fingerprint before it vanishes, and track its visible duration. Multiple simultaneous instances matching the same primary selector (such as skeleton list rows) SHALL be grouped into a single suggestion.

Once a transient loading state disappears, the recorder SHALL display a non-intrusive, dismissible inline suggestion card inside the active flow—anchored immediately after the step that triggered it, or at the top of the flow if detected on initial page load—showing:
- the heading "Loading state detected" and the observed duration (e.g. `0.3s`);
- the captured primary `SelectorChip` and status (`disappeared`);
- a primary "+ Add wait (disappears)" action that inserts a `wait` step (`until: "disappears"`, with the captured target) directly at that anchor position and dismisses the card;
- a "Dismiss" (`×`) action that removes the suggestion without modifying the flow.

The recorder SHALL NOT auto-insert `wait` steps without user confirmation.

#### Scenario: Fleeting spinner after a recorded click triggers a suggestion
- **WHEN** the user is in Browse mode, clicks a "Search" button (recording step #2), and a `.search-spinner` element mounts for 300ms and then unmounts
- **THEN** the recorder captures `.search-spinner`'s selectors before it unmounts and displays a dismissible "Loading state detected (0.3s)" suggestion card directly below step #2

#### Scenario: Accepting a loading-state suggestion inserts a wait disappears step
- **WHEN** the user clicks "+ Add wait (disappears)" on the suggestion card below step #2
- **THEN** a `wait` step with `until: "disappears"` and the captured target is inserted at index 2 (directly beneath step #2), the suggestion card closes, and the inserted step is highlighted

#### Scenario: Dismissing a loading-state suggestion leaves the flow unchanged
- **WHEN** the user clicks "Dismiss" on a loading-state suggestion card
- **THEN** the card is removed and no step is added to the flow

### Requirement: Optional scroll container target in pagination settings
When the paginate block's `kind` is `scroll`, the recorder panel's pagination settings SHALL display the `TargetEditor` for the optional scroll container target with Pick and Edit selector actions when empty (indicating window scroll fallback) and Re-pick, Edit selector, and Clear actions when set. Clearing the target SHALL remove `target` from the paginate block so pagination falls back to scrolling the window.

#### Scenario: Empty scroll target shows Pick and Edit selector
- **WHEN** the paginate block has `kind: 'scroll'` and no `target`
- **THEN** the target row renders the empty `TargetEditor` state with Pick and Edit selector controls and indicates that scrolling falls back to the window

#### Scenario: Picking or editing sets the scroll container target
- **WHEN** the user picks an element or saves a selector in the `scroll` pagination target editor
- **THEN** the paginate block stores that target and displays it with Re-pick, Edit selector, and Clear controls

#### Scenario: Clearing the scroll container target reverts to window scroll
- **WHEN** the user clicks Clear on a filled `scroll` pagination target
- **THEN** `pagination.target` is cleared to null/omitted and the target row returns to the empty state

### Requirement: Full test run executes the full recipe via the runner
Triggering a Full test run in the recorder SHALL run the validated draft through the recipe runner against the recorder's headed session with selector healing disabled, honoring sequence order, pagination up to the configured `limit`, hover fields, reactive flows and guards, deduplication, captures, and sub-recipes. Quick extract SHALL remain a single-page DOM extraction without navigation or pagination.

#### Scenario: Full test run executes pagination up to configured limit
- **WHEN** the draft has a `paginate` block (`scroll`, `more`, `next`, or `url`) with `limit: 2` and the user triggers Full test run
- **THEN** the recorder executes both pages in the headed browser tab, deduplicates rows across pages, and reports combined multi-page rows in `TestResults`

#### Scenario: Full test run preserves sequence order and hover fields
- **WHEN** the draft sequence extracts a table, runs a flow, and extracts a second table (or includes a `hover: true` field) and the user triggers Full test run
- **THEN** blocks run in exact sequence order and hover fields hover their elements before reading

#### Scenario: Full test run runs with selector healing disabled
- **WHEN** a required selector in the draft is broken and the user triggers Full test run
- **THEN** the run fails loudly with the selector error instead of silently healing or rewriting selectors

### Requirement: Paginate per-page timeout control
The recorder panel's pagination settings SHALL include a `timeout` row for all pagination kinds (`url`, `next`, `more`, `scroll`) that sets or clears `paginate.timeoutMs`. When a custom `timeoutMs` is set, the paginate block header row SHALL display a compact timeout pill (e.g., `5s`) so the override is visible while collapsed; when unset, no pill SHALL render.

#### Scenario: Paginate settings show default timeout and allow overriding
- **WHEN** the user expands pagination settings for a `scroll` paginate block with no custom `timeoutMs`
- **THEN** the `timeout` row shows `run timeout · 30s` with an `Override` button, and clicking `Override` and committing `5` saves `timeoutMs: 5000` on the draft

#### Scenario: Paginate block header shows pill only when timeout is overridden
- **WHEN** a paginate block has `timeoutMs: 5000`
- **THEN** the paginate block header row renders a `5s` timeout pill; clicking `Reset` clears `timeoutMs` and removes the pill

### Requirement: Inline default duration on timeout controls
The shared `timeout` row used by Flow step editors and pagination settings SHALL display the inherited default duration inline when unset: `run timeout · 30s` for pagination and standard flow steps, and `guard budget · 10m` for `await-user` steps, next to an `Override` button. When overridden, it SHALL show a numeric seconds input with an `s` unit and a `Reset` button that restores the default.

#### Scenario: Standard flow step shows 30s default timeout inline
- **WHEN** the user expands a `wait` (non-delay) or `click` step with no custom `timeoutMs`
- **THEN** the `timeout` row displays `run timeout · 30s` next to `Override`

#### Scenario: Await-user step shows 10m guard budget inline
- **WHEN** the user expands an `await-user` step with no custom `timeoutMs`
- **THEN** the `timeout` row displays `guard budget · 10m` next to `Override`

### Requirement: Pick option toggle in fill step editor
When editing a `fill` step in the Flows section, the step editor SHALL include a `pick option` toggle bound to the step's `pickOption` flag. Toggling it on SHALL set `pickOption: true` via `draft.updateStep`; toggling it off SHALL clear `pickOption` (`false`).

#### Scenario: Toggle pickOption on a fill step
- **WHEN** the user expands a `fill` step in the Flows section and turns on the `pick option` toggle
- **THEN** the recorder sends `draft.updateStep` with `{ pickOption: true }` for that step

### Requirement: Steps section and control-flow tree
The `Steps` section SHALL render the recipe's main step tree with nested collapsible control-flow containers (`each`, `if`/`else`, `paginate`), dotted numbering (`1.1.2`), vertical guide lines, inline `+ Add step` triggers inside every container body, drag-and-drop reordering, and inline scope validation errors when a step references an out-of-scope `$var`.

#### Scenario: Nested control-flow tree renders within 400px width
- **WHEN** `Steps` contains `paginate` → `each $company` → `if` → `each $job` → `extract jobs-out`
- **THEN** each level indents with dotted numbering and a vertical guide line without horizontal overflow

#### Scenario: Out-of-scope loop variable shows inline error
- **WHEN** a step using `within $company` is dragged outside its enclosing `each $company` loop
- **THEN** the step displays an inline error badge naming `$company` and the required enclosing loop

### Requirement: Grouped Add step menu
Opening the `Add step` menu (in `Steps`, a `Flow`, or any nested container body) SHALL present step kinds grouped under **Actions** (`click`, `fill`, `press`, `wait`, `await-user`, `download`, `agent`), **Data** (`extract`), and **Control flow** (`each`, `if`, `paginate`, `call`).

#### Scenario: Insert control-flow step inside a loop body
- **WHEN** the user opens `+ Add step` inside an `each` loop and chooses `if` under Control flow
- **THEN** a new `if` step is inserted into that `each` loop's `do` body

### Requirement: Control-flow step editors
Expanding a control-flow step SHALL open its inline editor:
- `each`: `Named list | Inline` source, list picker + `Edit`, `within` parent `$var`, `$as`, `{index}`, `optional`, and `+ Promote to named List`.
- `if`: `all (and) | any (or)`, `not`, 8 predicates (`exists`/`visible`/`enabled`/`disabled`/`matches`/`text`/`attr`/`count`), `$var`/list/selector subjects, and `else branch` toggle.
- `call`: reusable flow picker + `Open`.
- `paginate`: `driving` list or table picker.

#### Scenario: Edit each loop and promote inline list
- **WHEN** the user switches an `each` step to `Inline`, picks a selector, and clicks `+ Promote to named List`
- **THEN** a named list is created in `Lists` and the `each` step switches to referencing it

#### Scenario: Configure compound if condition with else branch
- **WHEN** the user adds two predicates (`not matches $color ".sold-out"` and `enabled $color`) under `all (and)` and enables `else branch`
- **THEN** the `if` step updates its condition tree and reveals an editable `else` body

### Requirement: Loop variable targets and index interpolation
Inside one or more enclosing `each` loops, the step target editor SHALL offer `Loop element` (`$var`) and `Scoped selector` (`within $var` + selector with per-parent match count, e.g. `Matches in 9 of 24 $company items`), the empty target editor SHALL offer a quick `Use $var` bind button, and parameterized selector / value editors SHALL include active loop `{index}` pills in their `Insert:` bar.

#### Scenario: Target loop element directly
- **WHEN** the user edits a `click` step inside `each $opt` and selects `Loop element` → `$opt`
- **THEN** the step saves `target: { ref: "$opt" }` and displays the `$opt` chip

#### Scenario: Scope selector within enclosing loop variable
- **WHEN** the user edits a `click` step inside `each $company`, selects `Scoped selector`, picks `within $company`, and picks `"See all jobs"`
- **THEN** the step saves `target: { selectors: [...], within: "$company" }` and shows how many `$company` items match

### Requirement: Lists section and named list editor
The collapsible `Lists` section SHALL display all named top-level lists with live match count badges, `used in N` reference counts, and a `relative` pill for lists without a root parent selector. Expanding a list SHALL edit only its structural properties (`name`, `parent` + `item` selectors with `Open picker` into list setup `K1`, `exclude`, and `frame`) without binding to a loop variable name.

#### Scenario: Create and reuse a named list
- **WHEN** the user creates a named list `jobs` with item selector `.job-row` and exclude `.archived`
- **THEN** `jobs` appears in `Lists` with its live count and becomes selectable in `each`, `if`, `paginate`, and `Tables`

### Requirement: Table row sources and cross-scope field editor
Each table SHALL expose a `row source` mode of `From list` (linking a named `List` or inline list) or `Per extract` (`1 row / call`). The field editor SHALL support `source: Selector | Value / {var}`, `scope` choices for `page`, `item` (when list-backed), or any enclosing `$loopVar`, `read: Child selector | Self ($var)` when scoped to a `$loopVar`, and field flags `optional`, `key`, `fallback`, and `hover`.

#### Scenario: Configure self-read and index fields on a Per-extract table
- **WHEN** a `Per extract` table `offers` adds field `company_idx` (`Value / {var}` = `"{ci}"`) and field `opt_label` (`scope: $opt`, `read: Self ($opt)`)
- **THEN** both fields validate and save without requiring child selectors
