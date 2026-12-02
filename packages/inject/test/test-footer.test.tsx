// @vitest-environment jsdom
import { act, cleanup, fireEvent } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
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
});
