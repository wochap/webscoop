// @vitest-environment jsdom
import { act, cleanup, fireEvent } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { validateDraft, type DraftFlow, type DraftStep } from '@webscoop/core';
import { eventToPlaywrightKey, normalizePlaywrightKey, parseKeyCaps } from '../src/ui/press-key';
import { baseState, newDraft, renderPanel } from './panel';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const step = (extra: Partial<DraftStep> = {}): DraftStep => ({
  kind: 'press',
  window: 'same',
  optional: false,
  count: 1,
  value: 'Control+p',
  ...extra,
});

function setup(steps: DraftStep[]) {
  const flows: DraftFlow[] = [{ name: 'setup', steps }];
  return validateDraft({ ...newDraft(), flows, activeFlow: 0 });
}

describe('press-key helpers', () => {
  it('parses single keys and combos into display keycaps', () => {
    expect(parseKeyCaps('')).toEqual([]);
    expect(parseKeyCaps('Enter')).toEqual(['Enter']);
    expect(parseKeyCaps('Escape')).toEqual(['Esc']);
    expect(parseKeyCaps('ArrowDown')).toEqual(['↓']);
    expect(parseKeyCaps('Control+/')).toEqual(['Ctrl', '/']);
    expect(parseKeyCaps('Control+Shift+k')).toEqual(['Ctrl', 'Shift', 'k']);
    expect(parseKeyCaps('+')).toEqual(['+']);
    expect(parseKeyCaps('Control++')).toEqual(['Ctrl', '+']);
    expect(parseKeyCaps('ControlOrMeta+k')).toEqual(['Ctrl/⌘', 'k']);
  });

  it('normalizes user aliases into valid Playwright key strings', () => {
    expect(normalizePlaywrightKey(' ')).toBe('Space');
    expect(normalizePlaywrightKey('ctrl+/')).toBe('Control+/');
    expect(normalizePlaywrightKey('esc')).toBe('Escape');
    expect(normalizePlaywrightKey('cmd+shift+k')).toBe('Meta+Shift+k');
    expect(normalizePlaywrightKey('ctrl++')).toBe('Control++');
    expect(normalizePlaywrightKey('Control+p')).toBe('Control+p');
  });

  it('converts KeyboardEvents into Playwright key strings and ignores modifier-only presses', () => {
    expect(eventToPlaywrightKey(new KeyboardEvent('keydown', { key: 'Control', ctrlKey: true }))).toBeNull();
    expect(eventToPlaywrightKey(new KeyboardEvent('keydown', { key: 'Shift', shiftKey: true }))).toBeNull();
    expect(eventToPlaywrightKey(new KeyboardEvent('keydown', { key: ' ' }))).toBe('Space');
    expect(eventToPlaywrightKey(new KeyboardEvent('keydown', { key: 'Escape' }))).toBe('Escape');
    expect(eventToPlaywrightKey(new KeyboardEvent('keydown', { key: 'p', ctrlKey: true }))).toBe('Control+p');
    expect(eventToPlaywrightKey(new KeyboardEvent('keydown', { key: '/', ctrlKey: true }))).toBe('Control+/');
    expect(eventToPlaywrightKey(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true }))).toBe('Shift+Tab');
    expect(eventToPlaywrightKey(new KeyboardEvent('keydown', { key: 'K', ctrlKey: true, shiftKey: true }))).toBe('Control+Shift+K');
    expect(eventToPlaywrightKey(new KeyboardEvent('keydown', { key: '?', shiftKey: true }))).toBe('?');
  });
});

describe('press-key UI', () => {
  it('renders formatted keycaps in collapsed rows without duplicating plain step-value-text', () => {
    const p = renderPanel(baseState(setup([step({ value: 'Control+/' })])));
    expect(p.q('press-keycaps')!.textContent).toBe('Ctrl+/');
    expect(p.q('step-target')!.textContent).toBe('focused element');
    expect(p.q('step-value-text')).toBeNull();
  });

  it('renders key label with helptip, populated keycaps, and quick-pick chips when expanded', () => {
    const p = renderPanel(baseState(setup([step({ value: 'Control+p' })])), { editingStep: { flow: 0, index: 0 } });
    expect(p.q('step-hint-key')).not.toBeNull();
    expect(p.q('press-key-display')!.textContent).toBe('Ctrl+p');
    expect(p.q('press-key-quick')).not.toBeNull();

    vi.useFakeTimers();
    fireEvent.mouseEnter(p.q('step-hint-key')!);
    act(() => {
      vi.advanceTimersByTime(300);
    });
    const tip = document.body.querySelector('[data-ws="tooltip"]')?.textContent ?? '';
    expect(tip).toContain('Control+p');
    expect(tip).toContain('Control+/');
    fireEvent.mouseLeave(p.q('step-hint-key')!);
  });

  it('applies quick-pick chips directly', () => {
    const p = renderPanel(baseState(setup([step({ value: 'Enter' })])), { editingStep: { flow: 0, index: 0 } });
    fireEvent.click(p.q('press-quick-Escape')!);
    expect(p.sent.at(-1)).toEqual({ kind: 'draft.updateStep', flow: 0, index: 0, patch: { value: 'Escape' } });
  });

  it('switches to manual text editing on click and normalizes on blur', () => {
    const p = renderPanel(baseState(setup([step({ value: 'Control+p' })])), { editingStep: { flow: 0, index: 0 } });
    fireEvent.click(p.q('press-key-display')!);
    const input = p.q('step-value') as HTMLInputElement;
    expect(input.value).toBe('Control+p');
    fireEvent.change(input, { target: { value: 'ctrl+/' } });
    fireEvent.blur(input);
    expect(p.sent.at(-1)).toEqual({ kind: 'draft.updateStep', flow: 0, index: 0, patch: { value: 'Control+/' } });
  });

  it('records keys including Escape and Control+p, and cancels without modifying value', () => {
    const p = renderPanel(baseState(setup([step({ value: 'Enter' })])), { editingStep: { flow: 0, index: 0 } });
    fireEvent.click(p.q('press-key-record')!);
    expect(p.q('press-recording-badge')).not.toBeNull();
    expect(p.q('press-key-cancel')).not.toBeNull();

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(p.sent.at(-1)).toEqual({ kind: 'draft.updateStep', flow: 0, index: 0, patch: { value: 'Escape' } });
    expect(p.q('press-recording-badge')).toBeNull();
    expect(p.q('step-edit')).not.toBeNull();

    fireEvent.click(p.q('press-key-record')!);
    fireEvent.keyDown(window, { key: 'p', ctrlKey: true });
    expect(p.sent.at(-1)).toEqual({ kind: 'draft.updateStep', flow: 0, index: 0, patch: { value: 'Control+p' } });

    const countBeforeCancel = p.sent.length;
    fireEvent.click(p.q('press-key-record')!);
    fireEvent.click(p.q('press-key-cancel')!);
    expect(p.q('press-recording-badge')).toBeNull();
    expect(p.sent.length).toBe(countBeforeCancel);
  });
});
