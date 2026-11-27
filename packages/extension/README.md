# `@webscoop/extension`

Firefox and Chromium Manifest V3 browser extension for sharing individual open tabs with local `webscoop` agents via scoped, origin-locked, revocable capability tokens (`ws_...`).

## Usage

1. Click the **webscoop** toolbar icon (or press `Alt+Shift+W`) on any `http://` or `https://` tab to open the right-docked 400px sidebar.
2. Choose **Mode**:
   - **Read-only** (default): allows `outline`, `find`, `get`, and `html`; blocks `click`, `fill`, `press`, `goto`, `back`, and `eval`.
   - **Interactive**: allows clicking, filling, pressing keys, and scrolling within the selected DOM scope. Raw JS `eval` is automatically blocked whenever `Whitelist` or `Blacklist` scope is active.
3. Choose **DOM access scope** (`1 mode per tab`):
   - **All DOM**: entire document is accessible.
   - **Whitelist**: only elements matching 1 or more CSS selectors (picked visually with `P` or typed manually) are visible to the agent.
   - **Blacklist**: matched elements and their subtrees are pruned from `outline`, text, HTML, and click targets.
4. Click **Copy token & share** (or press `Enter`). The `ws_...` token is copied to your clipboard, the sidebar collapses so the page regains full width, and a brief top-right confirmation toast appears.
5. Pass the token to an agent or CLI command (e.g., `webscoop tab outline ws_...`).

## Toolbar Badges

The toolbar icon updates **per tab**:

| State | Badge | Color | Meaning |
| --- | --- | --- | --- |
| Off / Idle | `""` | Monochrome | Tab is not shared |
| Configuring | `""` | Blurple `#9184d9` | Sidebar open, not yet shared |
| Pending claim | `WAIT` | Amber `#e6c98f` | Unclaimed 3:00 TTL countdown running |
| Active · Read-only | `RO` | Teal `#85cad4` | Claimed by agent in Read-only mode |
| Active · Interactive | `RW` | Mint `#9fdcbc` | Claimed by agent in Interactive mode |
| Expired unused | `EXP` | Coral `#f0a9a9` | Claim TTL elapsed; rules are preserved for 1-click renewal |

## Troubleshooting

- **Restricted pages (`chrome://*`, `about:*`, `moz-extension://*`)**: browsers disallow content-script injection on internal pages; clicking the toolbar icon opens a 320px fallback popup instead of the sidebar. Switch to an `http://` or `https://` tab.
- **Host offline (`dev.wochap.webscoop`)**: verify the Native Messaging host manifest is installed for your browser:
  ```sh
  webscoop native-host --print-manifest firefox
  webscoop native-host --print-manifest chromium
  ```
  If using Nix Home Manager, enable `programs.webscoop.nativeMessaging.<browser> = true`.
- **Origin changed · revoked**: navigating a shared tab to a different origin automatically revokes the capability token to prevent cross-site leaks. Click **Configure for `<new-origin>`** to share the new page explicitly.
