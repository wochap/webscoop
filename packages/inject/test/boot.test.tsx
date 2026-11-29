// @vitest-environment jsdom
import { BOOT_ERROR_GLOBAL, HOST_BINDING, PAGE_GLOBAL } from '@webscoop/core/page';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { boot, type PageGlobal } from '../src/boot';

const globals = () => window as unknown as Record<string, unknown>;

beforeEach(() => {
  (globalThis as Record<string, unknown>).__WEBSCOOP_E2E__ = false;
  document.documentElement.innerHTML = '<head></head><body><main>hi</main></body>';
  delete globals()[PAGE_GLOBAL];
  delete globals()[BOOT_ERROR_GLOBAL];
  delete globals()[HOST_BINDING];
});

afterEach(() => {
  const existing = globals()[PAGE_GLOBAL] as PageGlobal | undefined;
  existing?.detach();
  delete globals()[PAGE_GLOBAL];
  delete globals()[BOOT_ERROR_GLOBAL];
  delete globals()[HOST_BINDING];
  vi.restoreAllMocks();
});

describe('boot', () => {
  it('re-boots cleanly when an existing panel host was detached (e.g. document.open)', () => {
    const hostCalls: unknown[] = [];
    globals()[HOST_BINDING] = async (msg: unknown) => {
      hostCalls.push(msg);
      return { kind: 'inspect.countResult', count: 0 };
    };

    boot(window);
    const firstRoot = document.querySelector('webscoop-root');
    expect(firstRoot).not.toBeNull();
    expect((globals()[PAGE_GLOBAL] as PageGlobal).isConnected()).toBe(true);

    // Simulate document.open() wiping the root element's children without running onDetach.
    firstRoot!.remove();
    // Disconnect the mutation observer by simulating a detached host state.
    const stale = globals()[PAGE_GLOBAL] as PageGlobal;
    vi.spyOn(stale, 'isConnected').mockReturnValue(false);

    boot(window);
    const secondRoot = document.querySelector('webscoop-root');
    expect(secondRoot).not.toBeNull();
    expect(secondRoot).not.toBe(firstRoot);
    expect((globals()[PAGE_GLOBAL] as PageGlobal).isConnected()).toBe(true);
  });

  it('boots immediately on a loaded document that has no <body>', () => {
    const hostCalls: unknown[] = [];
    globals()[HOST_BINDING] = async (msg: unknown) => {
      hostCalls.push(msg);
      return { kind: 'inspect.countResult', count: 0 };
    };

    document.body?.remove();
    expect(document.body).toBeNull();
    expect(document.readyState).toBe('complete');

    boot(window);
    expect(document.querySelector('webscoop-root')).not.toBeNull();
    expect(globals()[BOOT_ERROR_GLOBAL]).toBeUndefined();
  });

  it('captures startup errors on __webscoopBootError and notifies the host binding', () => {
    const hostCalls: unknown[] = [];
    globals()[HOST_BINDING] = async (msg: unknown) => {
      hostCalls.push(msg);
      return { kind: 'session.error', message: 'ack' };
    };

    vi.spyOn(document, 'documentElement', 'get').mockReturnValue(null as unknown as HTMLElement);

    boot(window);
    expect(globals()[BOOT_ERROR_GLOBAL]).toBe('document has no root element');
    expect(globals()[PAGE_GLOBAL]).toBeUndefined();
    expect(hostCalls).toEqual([
      { kind: 'session.bootError', message: 'document has no root element', url: window.location.href },
    ]);
  });
});
