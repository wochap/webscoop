/** Minimal cross-browser MV3 WebExtension API surface (Firefox `browser` / Chromium `chrome`). */

export interface NativePort {
  postMessage(message: unknown): void;
  disconnect(): void;
  onMessage: { addListener(cb: (message: unknown) => void): void };
  onDisconnect: { addListener(cb: () => void): void };
}

export interface BrowserTab {
  id?: number;
  url?: string;
  title?: string;
  status?: string;
  active?: boolean;
}

export interface WebExtActionApi {
  onClicked?: {
    addListener(cb: (tab: BrowserTab) => void): void;
  };
  setPopup?(details: { tabId?: number; popup: string }): Promise<void> | void;
  setIcon?(details: { tabId?: number; path: Record<number, string> }): Promise<void> | void;
  setBadgeText?(details: { tabId?: number; text: string }): Promise<void> | void;
  setBadgeBackgroundColor?(details: { tabId?: number; color: string }): Promise<void> | void;
  setBadgeTextColor?(details: { tabId?: number; color: string }): Promise<void> | void;
  setTitle?(details: { tabId?: number; title: string }): Promise<void> | void;
}

export interface WebExtApi {
  runtime: {
    id?: string;
    lastError?: { message?: string };
    connectNative(application: string): NativePort;
    sendMessage?(message: unknown): Promise<unknown>;
    onMessage: {
      addListener(
        cb: (
          message: unknown,
          sender: { tab?: BrowserTab; id?: string },
          sendResponse: (response?: unknown) => void,
        ) => boolean | void | Promise<unknown>,
      ): void;
    };
  };
  tabs: {
    get(tabId: number): Promise<BrowserTab>;
    query(queryInfo: { active?: boolean; currentWindow?: boolean }): Promise<BrowserTab[]>;
    update(tabId: number, props: { url?: string }): Promise<BrowserTab>;
    goBack?(tabId: number): Promise<void>;
    sendMessage(tabId: number, message: unknown): Promise<unknown>;
    onUpdated: {
      addListener(
        cb: (tabId: number, changeInfo: { url?: string; title?: string; status?: string }, tab: BrowserTab) => void,
      ): void;
    };
    onRemoved: {
      addListener(cb: (tabId: number) => void): void;
    };
    onActivated?: {
      addListener(cb: (activeInfo: { tabId: number; windowId: number }) => void): void;
    };
    onCreated?: {
      addListener(cb: (tab: BrowserTab) => void): void;
    };
  };
  action?: WebExtActionApi;
  commands?: {
    onCommand: {
      addListener(cb: (command: string, tab?: BrowserTab) => void): void;
    };
  };
  scripting?: {
    executeScript(injection: {
      target: { tabId: number };
      files?: string[];
      world?: 'ISOLATED' | 'MAIN';
      func?: (...args: never[]) => unknown;
      args?: unknown[];
    }): Promise<{ result?: unknown }[]>;
  };
}

export function getWebExt(): WebExtApi | undefined {
  const g = globalThis as unknown as { browser?: WebExtApi; chrome?: WebExtApi };
  return g.browser ?? g.chrome;
}
