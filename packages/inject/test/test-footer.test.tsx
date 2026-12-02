// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PageMessage } from '@webscoop/core';
import { Overlay } from '../src/overlay';
import { Runtime } from '../src/runtime';
import { Store, type Actions } from '../src/store';
import { ScoopRoot } from '../src/ui/App';
import { RecorderProvider } from '../src/ui/context';
import { baseState, newDraft, renderPanel, withTable } from './panel';

afterEach(cleanup);

function testableState() {
  const draft = withTable(newDraft(), {
    fields: [
      {
        name: 'title',
        type: 'text',
        scope: 'page',
        selectors: [{ strategy: 'css', value: 'h1', stability: 'medium', count: 1 }],
        optional: false,
        key: false,
        count: 1,
        sample: 'Title',
      },
    ],
  });
  return baseState(draft);
}

describe('Two-mode test run footer (Sections O1–O3)', () => {
  it('runs Quick extract by default on primary click', () => {
    const view = renderPanel(testableState());
    fireEvent.click(view.container.querySelector('[data-ws="footer-test"]')!);
    expect(view.sent).toContainEqual({ kind: 'test.run', mode: 'quick' });
    expect(view.store.get().ui.drawerOpen).toBe(true);
    expect(view.store.get().ui.testLoading).toBe(true);
  });

  it('opens mode menu upward, closes on Escape, and runs Full test run when selected', () => {
    const view = renderPanel(testableState());
    fireEvent.click(view.container.querySelector('[data-ws="footer-test-caret"]')!);
    expect(view.container.querySelector('[data-ws="footer-test-menu"]')).not.toBeNull();

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(view.container.querySelector('[data-ws="footer-test-menu"]')).toBeNull();

    fireEvent.click(view.container.querySelector('[data-ws="footer-test-caret"]')!);
    fireEvent.click(view.container.querySelector('[data-ws="footer-test-mode-full"]')!);
    expect(view.container.querySelector('[data-ws="footer-test-menu"]')).toBeNull();
    expect(view.store.get().ui.testMode).toBe('full');
    expect(view.sent).toContainEqual({ kind: 'test.run', mode: 'full' });

    act(() => view.store.setUi({ testLoading: false }));
    fireEvent.click(view.container.querySelector('[data-ws="footer-test"]')!);
    expect(view.sent.filter((m) => m.kind === 'test.run')).toHaveLength(2);
  });

  it('shows inline Running… + Stop button when running and dispatches run.stop', () => {
    const view = renderPanel(testableState(), { testLoading: true });
    expect(view.container.querySelector('[data-ws="footer-running"]')?.textContent).toContain('Running…');
    fireEvent.click(view.container.querySelector('[data-ws="footer-stop"]')!);
    expect(view.sent).toContainEqual({ kind: 'run.stop' });
  });

  it('activates Full test run inside a closed ShadowRoot on pointerdown + click and closes on outside pointerdown', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const shadow = host.attachShadow({ mode: 'closed' });
    const container = document.createElement('div');
    shadow.appendChild(container);

    const store = new Store();
    store.setHost(testableState());
    const sent: PageMessage[] = [];
    const actions: Actions = {
      send: async (msg) => {
        sent.push(msg);
      },
      startPicking: () => {},
      cancelPicking: () => {},
      startBrowsing: () => {},
      stopBrowsing: () => {},
      selectPath: () => {},
      setUi: (patch) => store.setUi(patch),
      toast: () => {},
      dismissToast: () => {},
    };

    const view = render(
      <RecorderProvider store={store} actions={actions} drawerHost={null}>
        <ScoopRoot />
      </RecorderProvider>,
      { container },
    );

    try {
      fireEvent.click(container.querySelector('[data-ws="footer-test-caret"]')!);
      const fullBtn = container.querySelector('[data-ws="footer-test-mode-full"]')!;
      expect(fullBtn).not.toBeNull();

      // Simulate real pointer interaction: pointerdown fires before click.
      fireEvent.pointerDown(fullBtn);
      fireEvent.click(fullBtn);

      expect(container.querySelector('[data-ws="footer-test-menu"]')).toBeNull();
      expect(store.get().ui.testMode).toBe('full');
      expect(sent).toContainEqual({ kind: 'test.run', mode: 'full' });

      // Clicking outside the shadow host closes the menu.
      act(() => store.setUi({ testLoading: false }));
      fireEvent.click(container.querySelector('[data-ws="footer-test-caret"]')!);
      expect(container.querySelector('[data-ws="footer-test-menu"]')).not.toBeNull();
      fireEvent.pointerDown(document.body);
      expect(container.querySelector('[data-ws="footer-test-menu"]')).toBeNull();
    } finally {
      view.unmount();
      host.remove();
    }
  });

  it('does not show Saved toast on initial draft.state hydration, but shows it on subsequent save', () => {
    const overlay = new Overlay(document.createElement('div'));
    const store = new Store();
    const runtime = new Runtime({ win: window, store, overlay });
    try {
      const initial = { ...testableState(), saved: { name: 'shop-catalog', path: '/tmp/shop.json', at: '2026-01-01T00:00:00Z' } };
      runtime.dispatch({ kind: 'draft.state', state: initial });
      expect(runtime.store.get().ui.toasts).toEqual([]);

      const updated = { ...initial, saved: { name: 'shop-catalog', path: '/tmp/shop.json', at: '2026-01-01T00:01:00Z' } };
      runtime.dispatch({ kind: 'save.result', ok: true, path: '/tmp/shop.json', errors: [], state: updated });
      expect(runtime.store.get().ui.toasts.map((t) => t.text)).toEqual(['Saved shop-catalog to /tmp/shop.json']);
    } finally {
      runtime.dispose();
      overlay.dispose();
    }
  });

  it('shows Reload page button after 5s on Connecting screen and hides it once host arrives', () => {
    vi.useFakeTimers();
    try {
      const view = renderPanel(null);
      expect(view.container.querySelector('[data-ws="connecting-reload"]')).toBeNull();

      act(() => {
        vi.advanceTimersByTime(4999);
      });
      expect(view.container.querySelector('[data-ws="connecting-reload"]')).toBeNull();

      act(() => {
        vi.advanceTimersByTime(1);
      });
      expect(view.container.querySelector('[data-ws="connecting-reload"]')).not.toBeNull();

      act(() => {
        view.store.setHost(testableState());
      });
      expect(view.container.querySelector('[data-ws="connecting-reload"]')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});
