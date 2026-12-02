// @vitest-environment jsdom
import { act, cleanup, fireEvent } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

function tooltipOnHover(el: Element): string {
  vi.useFakeTimers();
  fireEvent.mouseEnter(el);
  act(() => {
    vi.advanceTimersByTime(300);
  });
  const text = document.body.querySelector('[data-ws="tooltip"]')?.textContent ?? '';
  fireEvent.mouseLeave(el);
  vi.useRealTimers();
  return text;
}
import { validateDraft, type Draft, type DraftFlow, type DraftStep } from '@webscoop/core';
import { baseState, newDraft, renderPanel, withTable } from './panel';

afterEach(cleanup);

const field = {
  name: 'title',
  type: 'text' as const,
  scope: 'page' as const,
  selectors: [{ strategy: 'css' as const, value: 'h1', stability: 'medium' as const, count: 1 }],
  optional: false,
  key: false,
  count: 1,
  sample: 'x',
};
const btn = { selectors: [{ strategy: 'css' as const, value: '#contact', stability: 'stable' as const, count: 1 }] };

const step = (kind: DraftStep['kind'], extra: Partial<DraftStep> = {}): DraftStep => ({
  kind,
  ...(kind === 'agent' ? { goal: 'Click contact link' } : { target: btn }),
  window: 'same',
  optional: false,
  disabled: false,
  count: kind === 'agent' ? null : 1,
  ...extra,
});

function withFlows(flows: DraftFlow[]): Draft {
  return validateDraft({ ...withTable(newDraft(), { fields: [field] }), flows, activeFlow: 0 });
}

describe('disabled steps & frozen provenance UI (B4f-B4i)', () => {
  it('renders active/total count, disabled badge, dimmed replay, provenance rail, from #N pill, and pair-highlighting', () => {
    const flow: DraftFlow = {
      name: 'main',
      steps: [
        step('click'),
        step('agent', { id: 'agent-1', disabled: true, goal: 'Click contact link' }),
        step('click', { generatedBy: 'agent-1' }),
        step('click', { generatedBy: 'agent-1' }),
      ],
    };
    const p = renderPanel(baseState(withFlows([flow])));

    // Header counter: 3/4 with tooltip
    const counter = p.q('flow-step-count')!;
    expect(counter.textContent).toBe('3/4');
    expect(tooltipOnHover(counter)).toBe('3 active · 1 disabled');

    const rows = p.qa('step');
    expect(rows[1]!.className).toContain('ws-step-disabled');
    expect(rows[1]!.dataset.disabled).toBe('true');
    expect(rows[1]!.querySelector('[data-ws="step-disabled-badge"]')?.textContent).toContain('disabled');
    expect((rows[1]!.querySelector('[data-ws="step-replay"]') as HTMLButtonElement).disabled).toBe(true);

    // Consecutive generatedBy steps get provenance rail + "from #2" badge
    expect(rows[2]!.className).toContain('ws-step-prov-rail');
    expect(rows[3]!.className).toContain('ws-step-prov-rail');
    expect(rows[2]!.querySelector('[data-ws="step-provenance-badge"]')?.textContent).toContain('from #2');
    expect(rows[3]!.querySelector('[data-ws="step-provenance-badge"]')?.textContent).toContain('from #2');

    // Hovering the disabled source agent step pair-highlights source + siblings
    fireEvent.mouseEnter(rows[1]!);
    expect(p.qa('step')[1]!.dataset.pairHighlighted).toBe('true');
    expect(p.qa('step')[2]!.dataset.pairHighlighted).toBe('true');
    expect(p.qa('step')[3]!.dataset.pairHighlighted).toBe('true');
    expect(p.qa('step')[0]!.dataset.pairHighlighted).toBeUndefined();

    fireEvent.mouseLeave(rows[1]!);
    expect(p.qa('step')[2]!.dataset.pairHighlighted).toBeUndefined();
  });

  it('toggles disabled via quick power button and expanded editor toggle', () => {
    const flow: DraftFlow = {
      name: 'main',
      steps: [step('click', { disabled: false })],
    };
    const p = renderPanel(baseState(withFlows([flow])));

    fireEvent.click(p.q('step-disable-toggle')!);
    expect(p.sent.at(-1)).toEqual({ kind: 'draft.updateStep', flow: 0, index: 0, patch: { disabled: true } });

    // Expanded editor also has disabled toggle
    const pEdit = renderPanel(baseState(withFlows([{ name: 'main', steps: [step('click', { disabled: true })] }])), {
      editingStep: { flow: 0, index: 0 },
    });
    expect(pEdit.q('step-disabled-header')!.textContent).toContain('disabled');
    fireEvent.click(pEdit.q('step-disabled')!);
    expect(pEdit.sent.at(-1)).toEqual({ kind: 'draft.updateStep', flow: 0, index: 0, patch: { disabled: false } });
  });

  it('renders orphaned generatedBy step with neutral frozen pill and no rail', () => {
    const flow: DraftFlow = {
      name: 'main',
      steps: [step('click', { generatedBy: 'deleted-agent' })],
    };
    const p = renderPanel(baseState(withFlows([flow])));

    const row = p.q('step')!;
    expect(row.className).not.toContain('ws-step-prov-rail');
    const badge = p.q('step-provenance-badge')!;
    expect(badge.textContent).toContain('frozen');
    expect(badge.className).toContain('ws-step-prov-orphan');
  });
});
