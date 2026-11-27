import { getWebExt } from './webext';

async function initRestrictedPopup(): Promise<void> {
  const urlEl = document.getElementById('ws-restricted-url-text');
  if (!urlEl) return;
  const ext = getWebExt();
  if (!ext) return;
  try {
    const tabs = await ext.tabs.query({ active: true, currentWindow: true });
    const raw = tabs[0]?.url;
    if (raw) {
      urlEl.textContent = raw;
      urlEl.title = raw;
    }
  } catch {
    // Keep default restricted pattern text.
  }
}

void initRestrictedPopup();
