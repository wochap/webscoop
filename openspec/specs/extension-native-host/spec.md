# extension-native-host Specification

## Purpose

Bridges Firefox and Chromium WebExtensions to the local `webscoop` daemon over OS-authenticated Native Messaging without opening network ports, manages short-lived origin-locked capability tokens for attached tabs, and enforces DOM scope and permission boundaries in the content-script session.

## Requirements

### Requirement: Native messaging stdio-to-daemon bridge
The system SHALL provide Native Messaging host `dev.wochap.webscoop` exchanging 4-byte native-endian length-prefixed UTF-8 JSON messages on stdin/stdout with `daemon.sock`, without opening any localhost TCP or WebSocket port. If no daemon is running when a message arrives, the host SHALL start one automatically. On stdin EOF, the host SHALL revoke any tab sessions owned by that port and exit 0.

#### Scenario: First extension share starts the daemon
- **WHEN** no `webscoop` daemon is running and the browser extension sends a tab-share request to `dev.wochap.webscoop`
- **THEN** `webscoop native-host` starts the daemon on `daemon.sock`, registers the shared tab, and returns the capability token over stdout

#### Scenario: Browser closes native messaging port
- **WHEN** the browser disconnects standard input of `webscoop native-host` while a shared tab session is active
- **THEN** `webscoop native-host` revokes that connection's attached tab sessions in the daemon and exits 0

### Requirement: Capability token unclaimed Claim TTL
Sharing a tab SHALL issue a random `ws_...` token (at least 96 bits entropy) paired with public ID `ext_<n>`, starting in `unclaimed` state with a 180000 ms (3-minute) Claim TTL. If unused when the Claim TTL expires, the daemon SHALL revoke the token and notify the extension while preserving the tab's configured mode and scope rules.

#### Scenario: Unclaimed token expires after 3 minutes
- **WHEN** a user shares a tab receiving `ws_a1b2c3...` and no CLI command uses it within 180 seconds
- **THEN** the daemon revokes `ws_a1b2c3...`, notifies the extension that it expired unused, and a later `webscoop tab outline ws_a1b2c3...` fails

### Requirement: Capability token activation and rotation
The first valid CLI `tab` command using an `unclaimed` `ws_...` token SHALL cancel the Claim TTL and transition the session to `active`, keeping the token valid until disconnected, rotated, closed, navigated cross-origin, stopped, or timed out via `daemon.idleTabTimeoutMs`. Rotating a token SHALL immediately invalidate the old token and start a fresh 3-minute `unclaimed` `ws_...` token.

#### Scenario: Token claimed within 3-minute window
- **WHEN** a user shares a tab receiving `ws_a1b2c3...` and an agent runs `webscoop tab outline ws_a1b2c3...` 90 seconds later
- **THEN** the command succeeds, the session transitions to `active`, and commands continue succeeding past 3 minutes

#### Scenario: Token rotation invalidates old token
- **WHEN** a shared tab has active token `ws_old` and the user rotates the token issuing `ws_new`
- **THEN** `webscoop tab outline ws_old` fails immediately and `ws_new` enters the 3-minute `unclaimed` window

### Requirement: Origin-locked capability revocation
Every shared tab token SHALL be bound to the top-level document's `origin` (`scheme://host:port`) when issued. Same-origin navigations SHALL keep the token active under the configured mode and scope rules; navigating to another origin or a non-`http(s)` URL SHALL immediately revoke the token.

#### Scenario: Same-origin navigation preserves capability
- **WHEN** a tab shared on `https://portal.example.test/orders` navigates to `https://portal.example.test/orders?page=2`
- **THEN** the capability token remains valid and subsequent `outline` commands inspect the new page

#### Scenario: Cross-origin navigation revokes capability
- **WHEN** a tab shared on `https://portal.example.test/orders` navigates to `https://checkout.other.test/pay`
- **THEN** the capability token is immediately revoked and subsequent `webscoop tab` commands fail stating the tab left its bound origin

### Requirement: Permission mode enforcement (`read-only` vs `interactive`)
Each shared tab SHALL enforce `read-only` (default) or `interactive` mode, updatable live for the next command. `read-only` SHALL permit only `outline`, `find`, `html`, `get`, and `wait`, rejecting mutating, navigation, or script commands. `interactive` SHALL additionally allow `click`, `fill`, `press`, and `scroll` within scope (with `<webscoop-visuals>` feedback unless `--no-visual`), plus same-origin `goto`/`back` when scope is `all`.

#### Scenario: Click rejected in read-only mode
- **WHEN** a tab is shared in `read-only` mode and an agent runs `webscoop tab click <token> e1`
- **THEN** the command fails without dispatching any DOM event and reports `read-only` mode

#### Scenario: Live switch from read-only to interactive
- **WHEN** a tab is active in `read-only` mode, the user switches it to `interactive`, and the agent runs `webscoop tab click <token> e1`
- **THEN** the click executes on the element without requiring a new token

### Requirement: Whitelist and Blacklist DOM scope enforcement
Each shared tab SHALL enforce one scope mode (`all`, `whitelist` with >=1 valid CSS selector, or `blacklist` with >=0 valid CSS selectors). Under `whitelist`, `outline`/`find` emit only matched subtrees and `html`/`get`/`click`/`fill`/`press` reject targets outside matched subtrees. Under `blacklist`, matched subtrees and their descendants are pruned from `outline`, `find`, and `html` output and rejected as action targets.

#### Scenario: Whitelist hides outside DOM and blocks outside click
- **WHEN** a tab is shared in `interactive` mode with whitelist `[ "#orders-table" ]` on a page with `header#account-bar` and `table#orders-table`
- **THEN** `webscoop tab outline <token>` outputs only `#orders-table` nodes, and `webscoop tab click <token> "header#account-bar a"` fails with an out-of-scope error

#### Scenario: Blacklist prunes descendants from outline and outer HTML
- **WHEN** a tab is shared with blacklist `[ "aside.dm-sidebar", "[data-secret]" ]` and an agent runs `outline` and `html <token> body`
- **THEN** neither the outline nor the returned HTML contains `aside.dm-sidebar`, `[data-secret]`, or their text

### Requirement: Raw JavaScript `eval` restriction on extension tabs
`webscoop tab eval` on an attached extension tab SHALL be rejected whenever permission mode is `read-only` OR whenever DOM access scope is `whitelist` or `blacklist`, instructing the agent to use `outline`, `find`, `get`, or `html`. `tab eval` SHALL be allowed only when permission mode is `interactive` AND scope is `all`.

#### Scenario: Eval blocked under blacklist even in interactive mode
- **WHEN** a tab is shared in `interactive` mode with blacklist `[ "[data-secret]" ]` and an agent runs `webscoop tab eval <token> "document.body.innerText"`
- **THEN** the command fails without executing JavaScript and explains that `eval` is blocked while a DOM scope filter is active
