# browser-extension Specification

## Purpose

Provides a cross-browser Firefox and Chromium Manifest V3 user interface for sharing an open tab with an AI agent, visually picking or editing Whitelist and Blacklist DOM selector rules inside an isolated in-page Shadow DOM sidebar, previewing scoped regions on the page, and displaying live per-tab capability status in the browser toolbar.

## Requirements

### Requirement: In-page closed-Shadow-DOM sidebar mounting and isolation
Clicking the toolbar icon (or pressing `Alt+Shift+W`) on an `http(s)` tab SHALL toggle a 400px right-docked Nocturne sidebar inside a closed Shadow Root on `document.documentElement`, stopping bubble-phase input events from reaching the host page. Hiding the sidebar via `×` or shortcut while a token is `unclaimed` or `active` SHALL keep the session running.

#### Scenario: Clicking toolbar icon opens isolated sidebar on an https page
- **WHEN** the user clicks the extension toolbar icon on `https://portal.example.test/orders`
- **THEN** the 400px closed-Shadow-DOM sidebar mounts on the right showing `Not shared`, `Origin-locked`, `Read-only` mode, and `All DOM` scope

#### Scenario: Typing in sidebar does not trigger page shortcuts
- **WHEN** the user types `/`, `p`, or `k` into the sidebar's selector input on a page with global keydown listeners
- **THEN** the host page's bubble-phase listeners receive no keyboard events and focus remains inside the sidebar input

### Requirement: Restricted-page toolbar popup fallback
On non-`http(s)` or browser-restricted tabs where content scripts cannot run, the background worker SHALL set `action.setPopup` for that tab to a 320px restricted-page fallback card (`B5c`) instructing the user to switch to an `http(s)` tab, while keeping `action.setPopup` empty (`""`) on `http(s)` tabs.

#### Scenario: Clicking toolbar icon on about:config or chrome://settings
- **WHEN** the user clicks the extension toolbar icon on `chrome://settings/passwords` or `about:config`
- **THEN** the 320px restricted-page popup card opens from the toolbar button explaining that internal pages block content scripts

### Requirement: Fixed-height mode and mutually exclusive scope controls
The sidebar SHALL render `Header`, `Origin Lock`, compact `Mode` (`Read-only` default vs `Interactive` + `eval` indicator), and 3-way `DOM access scope` (`All DOM`, `Whitelist`, `Blacklist`) at a fixed vertical height across all scope modes. A tab SHALL hold one rule list at a time; `Whitelist` with 0 rules disables sharing (`A4`), `Blacklist` with 0 rules allows sharing (`A4b`), and any invalid CSS rule blocks sharing (`A3`).

#### Scenario: Empty Whitelist disables Copy token while empty Blacklist allows sharing
- **WHEN** the user selects `Whitelist` with 0 rules
- **THEN** `Copy token & share` is disabled; when the user switches to `Blacklist` with 0 rules, `Copy token & share` is enabled and scope buttons do not shift vertically

### Requirement: Inline confirmation guard on populated scope switch
When a tab has 1 or more rules in `Whitelist` or `Blacklist` and the user clicks another scope mode, the sidebar SHALL display an inline confirmation guard (`A2b`) keeping existing rules dimmed underneath until the user confirms `Switch & clear` or cancels (`Cancel` / `Esc`).

#### Scenario: Switching from populated Whitelist prompts before clearing rules
- **WHEN** the user has 3 rules in `Whitelist` and clicks `Blacklist`
- **THEN** the inline confirmation guard appears without deleting the 3 rules, `Esc` keeps `Whitelist` intact, and `Switch & clear` switches to an empty `Blacklist`

### Requirement: Multi-element page picker and CSS selector rule editor
Under `Whitelist` or `Blacklist`, users SHALL add, edit, spotlight, and remove 1 or more selector rules via manual CSS input (`A2`, `A3` with live match counts, `0`-match amber warnings, and invalid-CSS errors) or via the in-page multi-element `Picker` (`C1`: `P` shortcut, `ArrowUp`/`ArrowDown` and `[`/`]` ancestor walk, `Alt+click` overlay pierce, `Esc` finish).

#### Scenario: Picking two elements sequentially with ancestor walk
- **WHEN** the user starts `Pick element` in `Whitelist` mode, walks up to `table#orders-table` with `[`, clicks, clicks `form[role="search"]`, and presses `Esc`
- **THEN** both selectors are added to the Whitelist rule list with live match counts without triggering host page clicks

### Requirement: On-page scope preview overlays and Interactive action ripples
While configuring or hovering rules in the sidebar, a closed-Shadow-DOM page overlay SHALL dim non-whitelisted areas in `Whitelist` mode (`C2`) and draw dashed coral (`#f0a9a9`) hatched boxes over matched elements in `Blacklist` mode (`C3`). In `Interactive` mode (without `--no-visual`), agent actions SHALL render brief page highlight ripples and action tags (`C4b`).

#### Scenario: Hovering a Whitelist rule spotlights matched elements
- **WHEN** the user hovers rule `#orders-table` in the sidebar
- **THEN** `#orders-table` is outlined on the page while regions outside the Whitelist remain softly dimmed

### Requirement: Post-copy sidebar collapse and confirmation toast
Clicking `Copy token & share` (or pressing `Enter` when ready) SHALL write the `ws_...` token to the clipboard, immediately collapse the 400px sidebar restoring full viewport width, and display a brief auto-dismissing top-right toast (`C4a`) showing the masked token, countdown, and an `Open` button.

#### Scenario: Copy token collapses sidebar and shows toast
- **WHEN** the user clicks `Copy token & share` in `A1` or `A2`
- **THEN** the `ws_...` token is copied to the clipboard, the 400px sidebar closes restoring 100% page width, and the top-right copied toast appears briefly

### Requirement: Session lifecycle views (`Pending`, `Active`, `Expired`, `Error`)
Re-opening the sidebar SHALL render the tab's live session state: `B1` (`Pending claim` 3:00 countdown + `Copy`/`Rotate`/`Revoke`), `B2`/`B3` (`Active` `Read-only`/`Interactive` with last-action telemetry, live-synced `Mode`/rule edits, and `Disconnect & revoke token`), `B4` (`Expired unused` preserving rules with 1-click `Copy new token`), `B5a` (`Origin changed`), and `B5b` (`Host offline` naming `dev.wochap.webscoop`).

#### Scenario: Expired token preserves rules for 1-click renewal
- **WHEN** a 3-minute `Pending claim` token expires unused on a tab with 3 `Whitelist` rules and the user re-opens the sidebar
- **THEN** `B4` (`Token expired unused`) is shown with all 3 `Whitelist` rules intact and a 1-click `Copy new token` button

### Requirement: Per-tab browser toolbar icon and badge states
The background worker SHALL update the toolbar icon and badge **per tab** (`D1`) across all 6 states: `Off / Idle` (monochrome, badge `""`), `Configuring` (blurple icon, badge `""`), `Pending claim` (`WAIT`, `#e6c98f`), `Active · Read-only` (`RO`, `#85cad4`), `Active · Interactive` (`RW`, `#9fdcbc`), and `Expired unused` (`EXP`, `#f0a9a9`).

#### Scenario: Toolbar badge transitions from WAIT to RO on first agent command
- **WHEN** a user shares a tab in `Read-only` mode and an agent runs `webscoop tab outline <token>`
- **THEN** that tab's toolbar badge changes immediately from `WAIT` (`#e6c98f`) to `RO` (`#85cad4`), while unshared tabs remain blank and monochrome
