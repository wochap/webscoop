// @vitest-environment jsdom
import { cleanup, fireEvent } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { DraftFlow, DraftStep } from '@webscoop/core/page';
import { baseState, newDraft, renderPanel } from './panel';

afterEach(cleanup);

function agentState(goal = 'Open reports') {
  const step: DraftStep = {
    kind: 'agent',
    goal,
    maxTurns: 10,
    window: 'same',
    optional: false,
    count: null,
  };
  const flow: DraftFlow = { name: 'setup', steps: [step] };
  const draft = { ...newDraft(), flows: [flow], activeFlow: 0 };
  return baseState(draft);
}

describe('Agent step editor: multiline textarea, Ctrl+Enter, and navigation callout (Section S1)', () => {
  it('renders the navigation-only callout and Ctrl ↵ Done badge in the expanded agent editor', () => {
    const view = renderPanel(agentState());
    fireEvent.click(view.container.querySelector('[data-ws="step-edit-toggle"]')!);

    const callout = view.container.querySelector('[data-ws="step-agent-callout"]')!;
    expect(callout).not.toBeNull();
    expect(callout.textContent).toContain('agent is strictly for navigation and page interaction. Use Tables or Captures to extract data.');
    expect(view.container.querySelector('[data-ws="step-done"]')?.textContent).toContain('Ctrl ↵');
  });

  it('keeps StepEditor open on Enter and Shift+Enter in goal textarea, and commits + closes on Ctrl+Enter and Meta+Enter', () => {
    const view = renderPanel(agentState('Line 1'));
    fireEvent.click(view.container.querySelector('[data-ws="step-edit-toggle"]')!);
    expect(view.container.querySelector('[data-ws="step-edit"]')).not.toBeNull();

    const goal = view.container.querySelector('[data-ws="step-goal"]') as HTMLTextAreaElement;
    fireEvent.keyDown(goal, { key: 'Enter' });
    expect(view.container.querySelector('[data-ws="step-edit"]')).not.toBeNull();

    fireEvent.keyDown(goal, { key: 'Enter', shiftKey: true });
    expect(view.container.querySelector('[data-ws="step-edit"]')).not.toBeNull();

    fireEvent.change(goal, { target: { value: 'Line 1\nLine 2' } });
    fireEvent.keyDown(goal, { key: 'Enter', ctrlKey: true });
    expect(view.sent.at(-1)).toEqual({
      kind: 'draft.updateStep',
      flow: 0,
      index: 0,
      patch: { goal: 'Line 1\nLine 2' },
    });
    expect(view.container.querySelector('[data-ws="step-edit"]')).toBeNull();

    // Re-open and test Meta+Enter
    fireEvent.click(view.container.querySelector('[data-ws="step-edit-toggle"]')!);
    const goal2 = view.container.querySelector('[data-ws="step-goal"]') as HTMLTextAreaElement;
    fireEvent.keyDown(goal2, { key: 'Enter', metaKey: true });
    expect(view.container.querySelector('[data-ws="step-edit"]')).toBeNull();
  });
});
