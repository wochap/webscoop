import type {
  ContentScriptRequest,
  ContentScriptResponse,
  ExtensionMode,
  ExtensionScope,
} from '@webscoop/core/page';
import { ContentDomSession, OriginError, ScopeError } from './dom-session';
import { mountExtensionUi, type MountedExtensionUi } from './mount';
import { ExtensionOverlay } from './overlay';
import { ExtensionPicker } from './picker';
import { ExtensionSidebar } from './sidebar';
import type { SidebarSessionInfo, TabUiSnapshot } from './sidebar-state';
import { ExtensionToast } from './toast';
import { getWebExt } from './webext';

const GLOBAL_FLAG = '__webscoopContentLoaded';

interface BackgroundMessageResponse {
  ok: boolean;
  session?: SidebarSessionInfo | null;
  snapshot?: TabUiSnapshot;
  error?: string;
}

async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall back to execCommand copy below.
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    ta.style.pointerEvents = 'none';
    document.body?.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

if (!(globalThis as Record<string, unknown>)[GLOBAL_FLAG]) {
  (globalThis as Record<string, unknown>)[GLOBAL_FLAG] = true;
  const ext = getWebExt();
  const session = new ContentDomSession(document);

  let mounted: MountedExtensionUi | null = null;
  let overlay: ExtensionOverlay | null = null;
  let toast: ExtensionToast | null = null;
  let sidebar: ExtensionSidebar | null = null;
  let picker: ExtensionPicker | null = null;

  const sendBg = async (payload: Record<string, unknown>): Promise<BackgroundMessageResponse> => {
    if (!ext?.runtime.sendMessage) {
      throw new Error('WebExtension runtime messaging unavailable');
    }
    return (await ext.runtime.sendMessage(payload)) as BackgroundMessageResponse;
  };

  const ensureUi = (): {
    mounted: MountedExtensionUi;
    sidebar: ExtensionSidebar;
    toast: ExtensionToast;
  } => {
    if (!mounted || !overlay || !toast || !sidebar || !picker) {
      mounted = mountExtensionUi(document);
      overlay = new ExtensionOverlay(document, mounted.overlay);
      toast = new ExtensionToast(document, mounted.toast);
      sidebar = new ExtensionSidebar(document, mounted.panel, overlay, {
        onClose: () => {
          setSidebarVisible(false);
        },
        onShare: async (mode: ExtensionMode, scope: ExtensionScope) => {
          const res = await sendBg({ type: 'ws.ext.share', mode, scope });
          if (!res.ok || !res.session) throw new Error(res.error ?? 'failed to share tab');
          return res.session;
        },
        onUpdate: async (mode: ExtensionMode, scope: ExtensionScope) => {
          const res = await sendBg({ type: 'ws.ext.update', mode, scope });
          if (!res.ok || !res.session) throw new Error(res.error ?? 'failed to update tab');
          return res.session;
        },
        onRotate: async () => {
          const res = await sendBg({ type: 'ws.ext.rotate' });
          if (!res.ok || !res.session) throw new Error(res.error ?? 'failed to rotate token');
          return res.session;
        },
        onRevoke: async () => {
          const res = await sendBg({ type: 'ws.ext.revoke' });
          if (!res.ok) throw new Error(res.error ?? 'failed to revoke token');
          if (res.snapshot) sidebar?.applySnapshot(res.snapshot);
        },
        onRetryHost: async () => {
          const res = await sendBg({ type: 'ws.ext.retryHost' });
          if (res.snapshot) sidebar?.applySnapshot(res.snapshot);
        },
        onDismissOriginRevoked: async () => {
          const res = await sendBg({ type: 'ws.ext.dismissOriginRevoked' });
          if (res.snapshot) sidebar?.applySnapshot(res.snapshot);
        },
        onCopyToken: (token) => copyTextToClipboard(token),
        onShareSucceeded: (sharedSession) => {
          // Immediately collapse the 400px sidebar restoring 100% page width & show C4a toast.
          setSidebarVisible(false);
          toast?.showCopied({
            token: sharedSession.token,
            claimExpiresAt: sharedSession.claimExpiresAt,
            onOpen: () => {
              void openSidebar();
            },
          });
        },
        onPickingChange: (active) => {
          if (!active) picker?.reset();
        },
      });
      picker = new ExtensionPicker(window, {
        isActive: () => sidebar?.isPicking() ?? false,
        onHover: (hover) => sidebar?.setPickHover(hover),
        onPick: (el) => sidebar?.handlePickedElement(el),
        onExit: () => sidebar?.exitPicking(),
      });
    }
    return { mounted, sidebar, toast };
  };

  const setSidebarVisible = (open: boolean): void => {
    const ui = ensureUi();
    ui.mounted.setSidebarOpen(open);
    ui.sidebar.setOpen(open);
    if (open) ui.toast.hide();
    void sendBg({ type: 'ws.ext.sidebarState', open }).catch(() => {});
  };

  const openSidebar = async (): Promise<void> => {
    const ui = ensureUi();
    try {
      const res = await sendBg({ type: 'ws.ext.status' });
      if (res.snapshot) {
        ui.sidebar.applySnapshot(res.snapshot);
      }
    } catch {
      // Render local state even if background status query fails.
    }
    setSidebarVisible(true);
  };

  ext?.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    const msg = message as
      | Partial<ContentScriptRequest>
      | { type: 'ws.content.toggle'; snapshot?: TabUiSnapshot }
      | { type: 'ws.content.state'; snapshot: TabUiSnapshot }
      | { type: 'ws.content.inspect'; root?: 'panel' | 'overlay' | 'toast'; selector: string }
      | null;
    if (!msg || typeof msg.type !== 'string') return;

    if (msg.type === 'ws.content.toggle') {
      const isOpen = mounted?.isSidebarOpen() ?? false;
      if (isOpen) {
        setSidebarVisible(false);
        sendResponse({ ok: true, open: false });
      } else {
        const ui = ensureUi();
        if ('snapshot' in msg && msg.snapshot) {
          ui.sidebar.applySnapshot(msg.snapshot);
        }
        setSidebarVisible(true);
        sendResponse({ ok: true, open: true });
      }
      return true;
    }

    if (msg.type === 'ws.content.state' && 'snapshot' in msg && msg.snapshot) {
      if (sidebar) {
        sidebar.applySnapshot(msg.snapshot);
      }
      sendResponse({ ok: true });
      return true;
    }

    if (msg.type === 'ws.content.inspect') {
      const inspectMsg = msg as unknown as {
        type: 'ws.content.inspect';
        root?: 'panel' | 'overlay' | 'toast';
        selector: string;
      };
      const container =
        inspectMsg.root === 'overlay'
          ? mounted?.overlay
          : inspectMsg.root === 'toast'
            ? mounted?.toast
            : mounted?.panel;
      const el = container?.querySelector(inspectMsg.selector) as HTMLElement | null;
      if (!el) {
        sendResponse({ ok: true, found: false });
        return true;
      }
      const rect = el.getBoundingClientRect();
      sendResponse({
        ok: true,
        found: true,
        text: el.textContent ?? '',
        disabled: 'disabled' in el ? Boolean((el as HTMLButtonElement).disabled) : false,
        rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
      });
      return true;
    }

    if (msg.type !== 'ws.content.rpc' || !('op' in msg) || !msg.op) return;

    void session
      .execute(msg.op)
      .then((result) => {
        sendResponse({ ok: true, result } satisfies ContentScriptResponse);
      })
      .catch((err: unknown) => {
        const code = err instanceof OriginError || err instanceof ScopeError ? err.code : undefined;
        sendResponse({
          ok: false,
          error: err instanceof Error ? err.message : String(err),
          ...(code ? { code } : {}),
        } satisfies ContentScriptResponse);
      });
    return true;
  });
}
