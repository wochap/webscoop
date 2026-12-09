// @vitest-environment jsdom
import { cleanup, fireEvent } from '@testing-library/react';
import { validateDraft, type DraftStep } from '@webscoop/core';
import { afterEach, describe, expect, it } from 'vitest';
import { baseState, newDraft, renderPanel } from './panel';

afterEach(cleanup);

const css = (value: string) => ({ strategy: 'css' as const, value, stability: 'medium' as const });

describe('Steps tree, grouped Add step menu, and control-flow editors (Tasks 2.2 & 3.1)', () => {
  it('opens the grouped Add step menu (V2: Actions / Data / Control flow) and inserts a step', () => {
    const p = renderPanel(baseState(newDraft()));
    fireEvent.click(p.q('steps-add-step')!);
    expect(p.q('add-step-menu')).not.toBeNull();
    expect(p.q('add-step-group-actions')).not.toBeNull();
    expect(p.q('add-step-group-data')).not.toBeNull();
    expect(p.q('add-step-group-control-flow')).not.toBeNull();
    fireEvent.click(p.q('add-step-each')!);
    expect(p.sent.at(-1)).toEqual({ kind: 'step.insert', owner: 'main', stepKind: 'each' });
    expect(p.q('add-step-menu')).toBeNull();
  });

  it('renders nested dotted numbering, each editor (C2) + promote to named List, and inline out-of-scope error (C4)', () => {
    const steps: DraftStep[] = [
      {
        kind: 'each',
        item: { selectors: [css('.color')], exclude: [], count: 3, total: 3 },
        as: 'color',
        index: 'ci',
        optional: false,
        window: 'same',
        count: null,
        do: [
          {
            kind: 'if',
            condition: { kind: 'not', condition: { kind: 'matches', ref: '$color', selector: '.sold-out' } },
            window: 'same',
            optional: false,
            count: null,
            then: [
              { kind: 'click', target: { ref: '$color' }, window: 'same', optional: false, count: null },
            ],
          },
        ],
      },
      // Out-of-scope `$color` at top level triggers inline C4 error banner
      { kind: 'click', target: { ref: '$color' }, window: 'same', optional: false, count: null },
    ];

    const draft = validateDraft({
      ...newDraft(),
      lists: [{ name: 'sku-colors', selectors: [css('.color')], exclude: [], count: 3, total: 3 }],
      stepsCustom: true,
      steps,
    });
    const p = renderPanel(baseState(draft));

    // Nested nodes and dotted numbers
    expect(p.q('step-node-0')).not.toBeNull();
    expect(p.q('step-node-0.do.0')).not.toBeNull();
    expect(p.q('step-node-0.do.0.then.0')).not.toBeNull();
    expect(p.q('step-error-1')!.textContent).toContain('$color');

    // Expand `each` editor (C2) and click Promote to named List
    fireEvent.click(p.q('step-toggle-0')!);
    expect(p.q('each-editor')).not.toBeNull();
    fireEvent.click(p.q('each-promote-list')!);
    expect(p.sent.at(-1)).toEqual({ kind: 'list.promote', source: { kind: 'each', owner: 'main', path: [0] } });

    // Expand `if` editor (C3) and toggle else branch + add compound condition
    fireEvent.click(p.q('step-toggle-0.do.0')!);
    expect(p.q('if-editor')).not.toBeNull();
    fireEvent.click(p.q('if-else-toggle')!);
    expect(p.sent.at(-1)).toEqual({ kind: 'step.update', owner: 'main', path: [0, 'do', 0], patch: { hasElse: true } });
    fireEvent.click(p.q('if-add-cond')!);
    const condMsg = p.sent.at(-1) as { kind: string; patch?: { condition?: { kind: string } } };
    expect(condMsg.kind).toBe('step.update');
    expect(condMsg.patch?.condition?.kind).toBe('and');
  });

  it('edits call and paginate driving list/table (C4)', () => {
    const draft = validateDraft({
      ...newDraft(),
      lists: [{ name: 'companies', selectors: [css('.company')], exclude: [], count: 10, total: 10 }],
      flows: [{ name: 'dismiss-banner', steps: [] }],
      stepsCustom: true,
      steps: [
        { kind: 'call', flow: 'dismiss-banner', window: 'same', optional: false, count: null },
        { kind: 'paginate', mode: 'scroll', limit: 5, stopRules: [], delayMs: 0, do: [], window: 'same', optional: false, count: null },
      ],
    });
    const p = renderPanel(baseState(draft));

    fireEvent.click(p.q('step-toggle-0')!);
    expect(p.q('call-editor')).not.toBeNull();
    fireEvent.click(p.q('call-open-flow')!);
    expect(p.sent.at(-1)).toEqual({ kind: 'draft.selectFlow', index: 0 });

    fireEvent.click(p.q('step-toggle-1')!);
    expect(p.q('paginate-editor')).not.toBeNull();
    fireEvent.change(p.q('paginate-driving-select')!, { target: { value: 'companies' } });
    expect(p.sent.at(-1)).toEqual({ kind: 'step.update', owner: 'main', path: [1], patch: { driving: 'companies' } });
  });
});
