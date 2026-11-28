/**
 * Nocturne design tokens and Shadow DOM stylesheets for the Webscoop Extension.
 * All values are literal inside closed Shadow Roots; nothing is read from host pages.
 */

export const NOCTURNE_TOKENS = `
  --ws-bg: #161826;
  --ws-surface: #232532;
  --ws-surface-2: #292b31;
  --ws-text: #e9e9ed;
  --ws-text-muted: #b2b6ca;
  --ws-text-faint: #9397ab;
  --ws-accent: #9184d9;
  --ws-accent-100: #f3f2ff;
  --ws-accent-200: #e7e5fe;
  --ws-accent-300: #d2cefd;
  --ws-accent-400: #b5abfc;
  --ws-accent-500: #968ae0;
  --ws-accent-700: #5d5294;
  --ws-accent-800: #423a6a;
  --ws-accent-900: #2b2741;
  --ws-neutral-100: #f2f4fc;
  --ws-neutral-200: #e4e7f5;
  --ws-neutral-300: #cfd3e5;
  --ws-neutral-400: #b2b6ca;
  --ws-neutral-500: #9397ab;
  --ws-neutral-600: #75798c;
  --ws-neutral-700: #595d6c;
  --ws-neutral-800: #3f424d;
  --ws-neutral-900: #292b31;
  --ws-ok: #9fdcbc;
  --ws-teal: #85cad4;
  --ws-warn: #e6c98f;
  --ws-danger: #f0a9a9;
  --ws-danger-bg: #42262b;
  --ws-stab-stable: #9fdcbc;
  --ws-stab-medium: #e6c98f;
  --ws-stab-fragile: #f0a9a9;
  --ws-divider: linear-gradient(90deg, transparent, #3f424d 48px, #3f424d calc(100% - 48px), transparent);
  --ws-sans: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif;
  --ws-mono: "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
`;

export const PANEL_CSS = `
:host {
  all: initial;
}

#ws-ext-panel {
${NOCTURNE_TOKENS}
  position: fixed;
  inset: 0 0 0 auto;
  width: 400px;
  height: 100vh;
  z-index: 2147483647;
  isolation: isolate;
  contain: layout style;
  color-scheme: dark;
  font: 400 12.5px/1.4 var(--ws-sans);
  color: var(--ws-text);
  background: var(--ws-bg);
  border-left: 1px solid var(--ws-neutral-900);
  box-shadow: -1px 0 0 var(--ws-neutral-800), -12px 0 32px rgba(0, 0, 0, 0.45);
  display: flex;
  flex-direction: column;
  text-align: left;
  letter-spacing: normal;
  text-transform: none;
  -webkit-font-smoothing: antialiased;
}

#ws-ext-panel[hidden] {
  display: none !important;
}

#ws-ext-panel *,
#ws-ext-panel *::before,
#ws-ext-panel *::after {
  box-sizing: border-box;
  font-family: inherit;
}

#ws-ext-panel button,
#ws-ext-panel input {
  font: inherit;
  color: inherit;
  margin: 0;
}

#ws-ext-panel :focus-visible {
  outline: 2px solid var(--ws-accent-400);
  outline-offset: 1px;
}

/* Header */
.ws-header {
  flex: none;
  height: 44px;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 0 12px;
  border-bottom: 1px solid var(--ws-neutral-900);
}
.ws-brand {
  display: flex;
  align-items: center;
  gap: 7px;
  font: 600 13px/1 var(--ws-sans);
  letter-spacing: -0.01em;
}
.ws-brand-mark {
  width: 11px;
  height: 11px;
  border-radius: 3px;
  border: 1.5px solid var(--ws-accent);
  box-shadow: 0 0 7px rgba(145, 132, 217, 0.4);
}
.ws-brand-accent {
  color: var(--ws-accent-300);
}
.ws-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 20px;
  padding: 0 8px;
  border-radius: 10px;
  border: 1px solid var(--ws-neutral-800);
  background: transparent;
  color: var(--ws-neutral-400);
  font: 500 11px/1 var(--ws-sans);
  white-space: nowrap;
}
.ws-pill-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--ws-neutral-600);
}
.ws-pill[data-tone="picking"] {
  border-color: var(--ws-accent-700);
  background: var(--ws-accent-900);
  color: var(--ws-accent-200);
}
.ws-pill[data-tone="picking"] .ws-pill-dot {
  background: var(--ws-accent-300);
  box-shadow: 0 0 6px var(--ws-accent);
}
.ws-pill[data-tone="pending"] {
  border-color: rgba(230, 201, 143, 0.45);
  background: rgba(230, 201, 143, 0.12);
  color: var(--ws-warn);
}
.ws-pill[data-tone="pending"] .ws-pill-dot {
  background: var(--ws-warn);
  box-shadow: 0 0 6px var(--ws-warn);
}
.ws-pill[data-tone="ro"] {
  border-color: rgba(133, 202, 212, 0.45);
  background: rgba(133, 202, 212, 0.11);
  color: var(--ws-teal);
}
.ws-pill[data-tone="ro"] .ws-pill-dot {
  background: var(--ws-teal);
  box-shadow: 0 0 6px var(--ws-teal);
}
.ws-pill[data-tone="rw"] {
  border-color: rgba(159, 220, 188, 0.45);
  background: rgba(159, 220, 188, 0.11);
  color: var(--ws-ok);
}
.ws-pill[data-tone="rw"] .ws-pill-dot {
  background: var(--ws-ok);
  box-shadow: 0 0 6px var(--ws-ok);
}
.ws-pill[data-tone="danger"] {
  border-color: rgba(240, 169, 169, 0.45);
  background: rgba(240, 169, 169, 0.1);
  color: var(--ws-danger);
}
.ws-pill[data-tone="danger"] .ws-pill-dot {
  background: var(--ws-danger);
}
.ws-spacer {
  flex: 1;
}
.ws-icon-btn {
  flex: none;
  width: 26px;
  height: 26px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: var(--ws-neutral-400);
  cursor: pointer;
}
.ws-icon-btn:hover {
  background: var(--ws-neutral-900);
  color: var(--ws-neutral-200);
}
.ws-header-danger-btn {
  height: 24px;
  padding: 0 7px;
  border-radius: 5px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--ws-danger);
  font: 500 11.5px/1 var(--ws-sans);
  cursor: pointer;
}
.ws-header-danger-btn:hover {
  background: rgba(240, 169, 169, 0.12);
}

/* Origin Lock Strip */
.ws-origin {
  flex: none;
  display: flex;
  align-items: center;
  gap: 6px;
  height: 32px;
  padding: 0 12px;
  background: rgba(35, 37, 50, 0.45);
  border-bottom: 1px solid var(--ws-neutral-900);
}
.ws-origin-url {
  min-width: 0;
  flex: 1;
  font: 500 11.5px/1 var(--ws-mono);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.ws-origin-host {
  color: var(--ws-neutral-100);
}
.ws-origin-path {
  color: var(--ws-neutral-500);
}
.ws-origin-tag {
  flex: none;
  font-size: 10.5px;
  color: var(--ws-neutral-500);
}

/* Body scroll container */
.ws-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
}

/* Compact Mode Row */
.ws-mode-block {
  flex: none;
  display: flex;
  flex-direction: column;
  gap: 5px;
  padding: 9px 12px;
  min-height: 55px;
}
.ws-mode-row {
  display: flex;
  align-items: center;
  gap: 8px;
}
.ws-kicker {
  font: 600 10.5px/1 var(--ws-sans);
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--ws-neutral-500);
  white-space: nowrap;
}
.ws-mode-seg {
  display: inline-flex;
  border-radius: 5px;
  border: 1px solid var(--ws-neutral-800);
  overflow: hidden;
  font-size: 11.5px;
}
.ws-mode-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 4px 8px;
  border: 0;
  background: transparent;
  color: var(--ws-neutral-400);
  font: 500 11.5px/1 var(--ws-sans);
  cursor: pointer;
}
.ws-mode-btn + .ws-mode-btn {
  border-left: 1px solid var(--ws-neutral-800);
}
.ws-mode-btn:hover {
  background: var(--ws-neutral-900);
  color: var(--ws-neutral-200);
}
.ws-mode-btn[aria-pressed="true"] {
  background: var(--ws-accent-900);
  color: var(--ws-accent-200);
}
.ws-mode-btn[data-active-tone="ro"][aria-pressed="true"] {
  background: rgba(133, 202, 212, 0.14);
  color: var(--ws-teal);
}
.ws-mode-btn[data-active-tone="rw"][aria-pressed="true"] {
  background: rgba(159, 220, 188, 0.14);
  color: var(--ws-ok);
}
.ws-eval-indicator {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  font-size: 10.5px;
  color: var(--ws-neutral-500);
  white-space: nowrap;
}
.ws-mode-sub {
  flex: none;
  font-size: 10.5px;
  line-height: 1.35;
  color: var(--ws-neutral-500);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.ws-divider {
  flex: none;
  height: 1px;
  background: var(--ws-divider);
}

/* Scope Header & 3-way Bar (fixed height across all scope modes) */
.ws-scope-header {
  flex: none;
  display: flex;
  align-items: center;
  gap: 6px;
  height: 36px;
  padding: 0 12px;
}
.ws-scope-badge {
  padding: 2px 6px;
  border-radius: 4px;
  font: 500 10.5px/1 var(--ws-sans);
}
.ws-scope-badge[data-tone="muted"] {
  color: var(--ws-neutral-500);
  padding: 0;
}
.ws-scope-badge[data-tone="whitelist"] {
  background: rgba(159, 220, 188, 0.12);
  color: var(--ws-ok);
}
.ws-scope-badge[data-tone="blacklist"] {
  background: rgba(240, 169, 169, 0.13);
  color: var(--ws-danger);
}
.ws-scope-badge[data-tone="warn"] {
  background: rgba(230, 201, 143, 0.14);
  color: var(--ws-warn);
}

.ws-scope-bar-wrap {
  flex: none;
  padding: 0 12px 10px;
}
.ws-scope-bar {
  display: grid;
  grid-template-columns: 1fr 1fr 1fr;
  border-radius: 6px;
  border: 1px solid var(--ws-neutral-800);
  background: rgba(35, 37, 50, 0.45);
  overflow: hidden;
}
.ws-scope-btn {
  height: 30px;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  border: 0;
  background: transparent;
  color: var(--ws-neutral-400);
  font: 500 12px/1 var(--ws-sans);
  cursor: pointer;
}
.ws-scope-btn + .ws-scope-btn {
  border-left: 1px solid var(--ws-neutral-800);
}
.ws-scope-btn:hover {
  background: var(--ws-neutral-900);
  color: var(--ws-neutral-200);
}
.ws-scope-btn[data-state="active-all"] {
  background: var(--ws-accent-900);
  box-shadow: inset 0 0 0 1px var(--ws-accent-700);
  color: var(--ws-accent-200);
}
.ws-scope-btn[data-state="active-whitelist"] {
  background: rgba(159, 220, 188, 0.11);
  box-shadow: inset 0 0 0 1px rgba(159, 220, 188, 0.5);
  color: var(--ws-ok);
}
.ws-scope-btn[data-state="active-blacklist"] {
  background: rgba(240, 169, 169, 0.12);
  box-shadow: inset 0 0 0 1px rgba(240, 169, 169, 0.55);
  color: var(--ws-danger);
}
.ws-scope-btn[data-state="pending"] {
  background: rgba(230, 201, 143, 0.12);
  box-shadow: inset 0 0 0 1px rgba(230, 201, 143, 0.55);
  color: var(--ws-warn);
}

/* Info Cards */
.ws-card {
  margin: 0 12px 12px;
  padding: 10px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  border-radius: 7px;
  border: 1px solid var(--ws-neutral-800);
  background: rgba(35, 37, 50, 0.45);
}
.ws-card-dashed {
  margin: 0 12px 10px;
  padding: 14px;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 8px;
  border-radius: 8px;
  border: 1px dashed var(--ws-neutral-700);
  background: rgba(35, 37, 50, 0.35);
}
.ws-card-title {
  font: 500 12.5px/1.2 var(--ws-sans);
  color: var(--ws-neutral-100);
}
.ws-card-copy {
  font-size: 11.5px;
  line-height: 1.45;
  color: var(--ws-neutral-400);
}
.ws-mono {
  font-family: var(--ws-mono);
}

/* Inline Scope Switch Confirmation Guard (A2b) */
.ws-switch-guard {
  margin: 0 12px 10px;
  padding: 9px 10px;
  border-radius: 6px;
  border: 1px solid rgba(230, 201, 143, 0.45);
  background: rgba(230, 201, 143, 0.08);
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.ws-switch-guard-title {
  font: 600 12px/1.3 var(--ws-sans);
  color: var(--ws-text);
}
.ws-switch-guard-sub {
  font-size: 11px;
  line-height: 1.4;
  color: var(--ws-neutral-400);
}
.ws-switch-guard-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 6px;
}
.ws-dimmed {
  opacity: 0.55;
  pointer-events: none;
}

/* Buttons */
.ws-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  height: 26px;
  padding: 0 9px;
  border-radius: 5px;
  border: 1px solid var(--ws-neutral-800);
  background: transparent;
  color: var(--ws-neutral-200);
  font: 500 11.5px/1 var(--ws-sans);
  cursor: pointer;
}
.ws-btn:hover:not(:disabled) {
  background: var(--ws-neutral-900);
}
.ws-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
.ws-btn-accent {
  border-color: var(--ws-accent);
  color: var(--ws-accent-200);
  background: rgba(145, 132, 217, 0.08);
}
.ws-btn-accent:hover:not(:disabled) {
  background: rgba(145, 132, 217, 0.18);
}
.ws-btn-danger {
  border-color: rgba(240, 169, 169, 0.55);
  background: rgba(240, 169, 169, 0.1);
  color: var(--ws-danger);
}
.ws-btn-danger:hover:not(:disabled) {
  background: rgba(240, 169, 169, 0.2);
}
.ws-kbd {
  font: 500 9.5px/1 var(--ws-mono);
  padding: 1px 4px;
  border-radius: 3px;
  border: 1px solid var(--ws-accent-800);
  color: var(--ws-accent-400);
}
.ws-kbd-muted {
  font: 500 9.5px/1 var(--ws-mono);
  color: var(--ws-neutral-500);
}

/* Rule Builder */
.ws-rules-section {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 2px 12px 12px;
}
.ws-rules-header {
  display: flex;
  align-items: center;
  gap: 6px;
}
.ws-count-badge {
  min-width: 16px;
  height: 16px;
  padding: 0 4px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: 8px;
  background: var(--ws-neutral-900);
  font: 500 10.5px/1 var(--ws-mono);
  color: var(--ws-neutral-300);
}
.ws-rule-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.ws-rule-row {
  display: flex;
  align-items: center;
  gap: 6px;
  min-height: 30px;
  padding: 4px 6px;
  border-radius: 6px;
  border: 1px solid transparent;
}
.ws-rule-row:hover,
.ws-rule-row[data-hovered="true"] {
  background: var(--ws-neutral-900);
  border-color: var(--ws-neutral-800);
}
.ws-rule-row-warn {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 5px 6px;
  border-radius: 6px;
  background: rgba(230, 201, 143, 0.07);
  box-shadow: inset 2px 0 0 var(--ws-warn);
}
.ws-rule-row-warn-top {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.ws-rule-warn-msg {
  font-size: 10.5px;
  color: var(--ws-warn);
  padding-left: 2px;
}
.ws-rule-tag {
  flex: none;
  padding: 2px 5px;
  border-radius: 3px;
  background: var(--ws-accent-900);
  color: var(--ws-accent-300);
  font: 500 9.5px/1 var(--ws-sans);
}
.ws-rule-onpage {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 2px 5px;
  border-radius: 4px;
  background: var(--ws-neutral-800);
  color: var(--ws-neutral-200);
  font: 500 10px/1 var(--ws-sans);
}
.ws-match-pill {
  flex: none;
  min-width: 20px;
  height: 18px;
  padding: 0 5px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 3px;
  border-radius: 9px;
  font: 600 10.5px/1 var(--ws-mono);
}
.ws-match-pill[data-tone="whitelist"] {
  background: rgba(159, 220, 188, 0.14);
  color: var(--ws-ok);
}
.ws-match-pill[data-tone="blacklist"] {
  background: rgba(240, 169, 169, 0.13);
  color: var(--ws-danger);
}
.ws-match-pill[data-tone="zero"] {
  background: rgba(230, 201, 143, 0.16);
  color: var(--ws-warn);
}
.ws-row-action {
  flex: none;
  width: 20px;
  height: 20px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--ws-neutral-500);
  cursor: pointer;
}
.ws-row-action:hover {
  background: var(--ws-neutral-800);
  color: var(--ws-neutral-100);
}
.ws-row-action[data-danger="true"]:hover {
  color: var(--ws-danger);
}

/* SelectorChip */
.ws-sel-chip {
  display: inline-flex;
  align-items: center;
  height: 20px;
  max-width: 100%;
  min-width: 0;
  border-radius: 4px;
  background: rgba(35, 37, 50, 0.85);
  border: 1px solid var(--ws-neutral-800);
  border-left: 3px solid var(--ws-accent);
  font: 500 11.5px/1 var(--ws-mono);
  color: var(--ws-neutral-200);
  overflow: hidden;
  cursor: default;
}
.ws-sel-chip[data-scope="blacklist"] {
  border-left-color: var(--ws-neutral-500);
}
.ws-sel-tag {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 18px;
  height: 100%;
  padding: 0 3px;
  background: rgba(63, 66, 77, 0.55);
  color: var(--ws-neutral-300);
  font: 700 10px/1 var(--ws-mono);
}
.ws-sel-body {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 0 6px;
  min-width: 0;
}
.ws-sel-val {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ws-sel-dot {
  flex: none;
  width: 6px;
  height: 6px;
  border-radius: 50%;
}
.ws-sel-dot[data-stab="stable"] { background: var(--ws-stab-stable); }
.ws-sel-dot[data-stab="medium"] { background: var(--ws-stab-medium); }
.ws-sel-dot[data-stab="fragile"] { background: var(--ws-stab-fragile); }

/* Inline Selector Editor & Quick Add Input */
.ws-edit-card {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 8px;
  border-radius: 7px;
  border: 1px solid var(--ws-accent-700);
  background: rgba(145, 132, 217, 0.06);
}
.ws-edit-card[data-invalid="true"] {
  border-color: rgba(240, 169, 169, 0.55);
  background: rgba(240, 169, 169, 0.06);
}
.ws-sel-input-wrap {
  display: flex;
  align-items: stretch;
  height: 28px;
  border-radius: 5px;
  border: 1px solid var(--ws-neutral-800);
  background: rgba(35, 37, 50, 0.65);
  overflow: hidden;
  min-width: 0;
}
.ws-sel-input-wrap:focus-within {
  border-color: var(--ws-accent-700);
}
.ws-sel-input-wrap[data-state="invalid"] {
  border-color: var(--ws-danger);
  box-shadow: 0 0 0 2px rgba(240, 169, 169, 0.16);
}
.ws-sel-input-prefix {
  flex: none;
  display: flex;
  align-items: center;
  gap: 3px;
  padding: 0 6px;
  border-right: 1px solid var(--ws-neutral-800);
  color: var(--ws-neutral-400);
  font: 600 10px/1 var(--ws-mono);
}
.ws-sel-input {
  flex: 1;
  min-width: 0;
  border: 0;
  background: transparent;
  padding: 0 7px;
  font: 400 12px/1 var(--ws-mono);
  color: var(--ws-text);
  outline: none;
}
.ws-sel-input::placeholder {
  color: var(--ws-neutral-600);
}
.ws-sel-input-count {
  flex: none;
  display: flex;
  align-items: center;
  gap: 3px;
  padding: 0 6px;
  font: 600 11px/1 var(--ws-mono);
  color: var(--ws-neutral-500);
}
.ws-sel-input-count[data-tone="ok"] { color: var(--ws-ok); }
.ws-sel-input-count[data-tone="zero"] { color: var(--ws-warn); }
.ws-sel-input-count[data-tone="invalid"] { color: var(--ws-danger); }
.ws-input-error {
  font-size: 11px;
  line-height: 1.35;
  color: var(--ws-danger);
  padding-left: 2px;
}

.ws-quick-add {
  display: flex;
  align-items: center;
  gap: 6px;
  padding-top: 2px;
}
.ws-summary-bar {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 8px;
  border-radius: 5px;
  background: var(--ws-neutral-900);
  font-size: 11px;
  color: var(--ws-neutral-400);
}

/* Guard Banners & Footer CTA */
.ws-guard-banner {
  flex: none;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 12px;
  font-size: 11.5px;
}
.ws-guard-banner[data-tone="warn"] {
  border-top: 1px solid rgba(230, 201, 143, 0.35);
  background: rgba(230, 201, 143, 0.07);
  color: var(--ws-warn);
}
.ws-guard-banner[data-tone="danger"] {
  border-top: 1px solid rgba(240, 169, 169, 0.35);
  background: rgba(240, 169, 169, 0.07);
  color: var(--ws-danger);
}

.ws-footer {
  flex: none;
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 12px 12px;
  border-top: 1px solid var(--ws-neutral-900);
  background: rgba(35, 37, 50, 0.3);
}
.ws-footer-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 11px;
  color: var(--ws-neutral-400);
}
.ws-cta {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
  width: 100%;
  height: 34px;
  padding: 0 12px;
  border-radius: 6px;
  border: 1px solid var(--ws-accent);
  background: rgba(145, 132, 217, 0.14);
  color: var(--ws-accent-100);
  font: 500 13px/1 var(--ws-sans);
  cursor: pointer;
}
.ws-cta:hover:not(:disabled) {
  background: rgba(145, 132, 217, 0.24);
}
.ws-cta:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

/* Session Docks (B1–B4) */
.ws-dock {
  margin: auto 12px 12px;
  padding: 10px;
  display: flex;
  flex-direction: column;
  gap: 9px;
  border-radius: 8px;
}
.ws-dock[data-tone="pending"] {
  border: 1px solid rgba(230, 201, 143, 0.45);
  background: rgba(230, 201, 143, 0.06);
}
.ws-dock[data-tone="ro"] {
  border: 1px solid rgba(133, 202, 212, 0.35);
  background: rgba(133, 202, 212, 0.05);
}
.ws-dock[data-tone="rw"] {
  border: 1px solid rgba(159, 220, 188, 0.38);
  background: rgba(159, 220, 188, 0.05);
}
.ws-dock[data-tone="expired"] {
  border: 1px solid rgba(240, 169, 169, 0.45);
  background: rgba(240, 169, 169, 0.06);
}
.ws-progress-track {
  height: 3px;
  border-radius: 2px;
  background: var(--ws-neutral-800);
  overflow: hidden;
}
.ws-progress-fill {
  height: 100%;
  background: var(--ws-warn);
  transition: width 0.25s linear;
}
.ws-token-row {
  display: flex;
  align-items: center;
  gap: 5px;
  padding: 4px 5px 4px 8px;
  border-radius: 6px;
  border: 1px solid var(--ws-neutral-800);
  background: var(--ws-surface);
}
.ws-token-text {
  flex: 1;
  min-width: 0;
  font: 500 12px/1 var(--ws-mono);
  color: var(--ws-neutral-100);
  letter-spacing: 0.02em;
}
.ws-copied-badge {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 2px 6px;
  border-radius: 4px;
  background: rgba(159, 220, 188, 0.14);
  color: var(--ws-ok);
  font: 500 10.5px/1 var(--ws-sans);
}
.ws-disconnect-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  width: 100%;
  height: 32px;
  border-radius: 6px;
  border: 1px solid rgba(240, 169, 169, 0.55);
  background: rgba(240, 169, 169, 0.09);
  color: var(--ws-danger);
  font: 500 12.5px/1 var(--ws-sans);
  cursor: pointer;
}
.ws-disconnect-btn:hover {
  background: rgba(240, 169, 169, 0.18);
}

/* Picking Mode View */
.ws-pick-card {
  padding: 10px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  border-radius: 8px;
  border: 1px solid var(--ws-accent-700);
  background: rgba(145, 132, 217, 0.07);
}
.ws-breadcrumb {
  display: flex;
  align-items: center;
  gap: 4px;
  font: 400 11px/1 var(--ws-mono);
  color: var(--ws-neutral-400);
  overflow: hidden;
  white-space: nowrap;
}
.ws-breadcrumb-active {
  padding: 2px 6px;
  border-radius: 4px;
  background: var(--ws-accent-900);
  color: var(--ws-accent-200);
  font-weight: 600;
}
`;

export const OVERLAY_CSS = `
:host {
  all: initial;
}

#ws-ext-overlay {
${NOCTURNE_TOKENS}
  position: fixed;
  inset: 0;
  pointer-events: none;
  z-index: 2147483646;
  contain: strict;
  overflow: hidden;
  font-family: var(--ws-sans);
}

.ws-ov-svg {
  position: fixed;
  inset: 0;
  width: 100vw;
  height: 100vh;
  pointer-events: none;
}

.ws-ov-box {
  position: fixed;
  pointer-events: none;
  box-sizing: border-box;
  border-radius: 4px;
}

.ws-ov-box[data-kind="whitelist"] {
  border: 2px solid #9fdcbc;
  box-shadow: 0 0 0 1px rgba(22, 24, 38, 0.55);
}

.ws-ov-box[data-kind="whitelist-hover"] {
  border: 2px solid #9184d9;
  box-shadow: 0 0 0 4px rgba(159, 220, 188, 0.25), 0 6px 20px rgba(0, 0, 0, 0.28);
}

.ws-ov-box[data-kind="blacklist"] {
  border: 2px dashed #f0a9a9;
  background: repeating-linear-gradient(
    -45deg,
    rgba(240, 169, 169, 0.16),
    rgba(240, 169, 169, 0.16) 6px,
    rgba(22, 24, 38, 0.08) 6px,
    rgba(22, 24, 38, 0.08) 12px
  );
}

.ws-ov-box[data-kind="blacklist-hover"] {
  border: 2px dashed #f0a9a9;
  box-shadow: 0 0 0 3px rgba(240, 169, 169, 0.35);
  background: repeating-linear-gradient(
    -45deg,
    rgba(240, 169, 169, 0.26),
    rgba(240, 169, 169, 0.26) 6px,
    rgba(22, 24, 38, 0.12) 6px,
    rgba(22, 24, 38, 0.12) 12px
  );
}

.ws-ov-box[data-kind="pick-hover"] {
  border: 2px solid #968ae0;
  box-shadow: 0 0 0 4px rgba(22, 24, 38, 0.78);
  background: rgba(145, 132, 217, 0.12);
}

.ws-ov-tag {
  position: absolute;
  right: -2px;
  top: -18px;
  padding: 1px 6px;
  border-radius: 4px 4px 0 0;
  font: 600 10px/14px var(--ws-mono);
  white-space: nowrap;
  max-width: 280px;
  overflow: hidden;
  text-overflow: ellipsis;
}

.ws-ov-tag[data-tone="whitelist"] {
  background: #9fdcbc;
  color: #161826;
}

.ws-ov-tag[data-tone="whitelist-hover"] {
  background: #9184d9;
  color: #161826;
}

.ws-ov-tag[data-tone="blacklist"] {
  background: #42262b;
  border: 1px solid #f0a9a9;
  color: #f0a9a9;
}

.ws-ov-pick-tag {
  position: absolute;
  left: -2px;
  top: -24px;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  white-space: nowrap;
  padding: 2px 8px;
  border-radius: 5px;
  background: #161826;
  color: #e9e9ed;
  font: 500 10.5px/16px var(--ws-mono);
  box-shadow: 0 0 0 1px #968ae0, 0 6px 16px rgba(0, 0, 0, 0.35);
}

.ws-ov-hud {
  position: fixed;
  left: calc((100vw - 400px) / 2);
  bottom: 14px;
  transform: translateX(-50%);
  display: inline-flex;
  align-items: center;
  gap: 9px;
  white-space: nowrap;
  padding: 6px 11px;
  border-radius: 7px;
  background: #161826;
  color: #cfd3e5;
  font: 500 11px/1 var(--ws-sans);
  box-shadow: 0 0 0 1px #5d5294, 0 8px 24px rgba(0, 0, 0, 0.4);
}

.ws-ov-caption {
  position: fixed;
  left: 16px;
  bottom: 12px;
  padding: 4px 9px;
  border-radius: 5px;
  background: #161826;
  border: 1px solid #3f424d;
  font: 500 11px/1.2 var(--ws-sans);
  color: #cfd3e5;
}
`;

export const TOAST_CSS = `
:host {
  all: initial;
}

#ws-ext-toast {
${NOCTURNE_TOKENS}
  position: fixed;
  top: 12px;
  right: 12px;
  z-index: 2147483647;
  color-scheme: dark;
  font-family: var(--ws-sans);
  color: var(--ws-text);
}

#ws-ext-toast *,
#ws-ext-toast *::before,
#ws-ext-toast *::after {
  box-sizing: border-box;
  font-family: inherit;
}

.ws-toast-card {
  width: 306px;
  display: flex;
  flex-direction: column;
  border-radius: 8px;
  background: var(--ws-bg);
  border: 1px solid rgba(230, 201, 143, 0.45);
  box-shadow: 0 14px 36px rgba(0, 0, 0, 0.45);
  overflow: hidden;
}

.ws-toast-body {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 10px;
}

.ws-toast-title {
  font: 500 12px/1.2 var(--ws-sans);
  color: var(--ws-text);
}

.ws-toast-sub {
  font-size: 11px;
  color: var(--ws-warn);
}

.ws-toast-open {
  height: 22px;
  padding: 0 7px;
  border-radius: 4px;
  border: 1px solid var(--ws-neutral-800);
  background: transparent;
  color: var(--ws-neutral-300);
  font: 500 11px/1 var(--ws-sans);
  cursor: pointer;
}

.ws-toast-open:hover {
  background: var(--ws-neutral-900);
  color: var(--ws-neutral-100);
}

.ws-toast-bar {
  height: 2px;
  background: var(--ws-neutral-800);
}

.ws-toast-bar-fill {
  height: 100%;
  background: var(--ws-warn);
  transition: width 0.25s linear;
}
`;

export const RESTRICTED_CSS = `
* {
  box-sizing: border-box;
}
html, body {
  margin: 0;
  padding: 0;
  width: 320px;
  background: #161826;
  color: #e9e9ed;
  font: 400 12px/1.4 Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif;
  color-scheme: dark;
}
.ws-restricted {
  width: 320px;
  display: flex;
  flex-direction: column;
  background: #161826;
  overflow: hidden;
}
.ws-restricted-header {
  height: 36px;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 0 12px;
  border-bottom: 1px solid #292b31;
}
.ws-restricted-brand {
  font: 600 12.5px/1 Inter, system-ui, sans-serif;
}
.ws-restricted-brand span {
  color: #d2cefd;
}
.ws-restricted-pill {
  display: inline-flex;
  align-items: center;
  height: 18px;
  padding: 0 7px;
  border-radius: 9px;
  border: 1px solid #3f424d;
  color: #b2b6ca;
  font: 500 10.5px/1 Inter, system-ui, sans-serif;
}
.ws-restricted-meta {
  margin-left: auto;
  font: 400 10px/1 "JetBrains Mono", ui-monospace, monospace;
  color: #9397ab;
}
.ws-restricted-body {
  padding: 10px 12px;
  display: flex;
  flex-direction: column;
  gap: 7px;
}
.ws-restricted-url {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 5px 8px;
  border-radius: 5px;
  background: #292b31;
  font: 400 10.5px/1.3 "JetBrains Mono", ui-monospace, monospace;
  color: #b2b6ca;
}
.ws-restricted-url span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ws-restricted-copy {
  font-size: 11px;
  line-height: 1.45;
  color: #b2b6ca;
}
.ws-restricted-copy code {
  font-family: "JetBrains Mono", ui-monospace, monospace;
  color: #e4e7f5;
}
`;
