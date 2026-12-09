// @vitest-environment jsdom
import { cleanup, fireEvent } from '@testing-library/react';
import { validateDraft } from '@webscoop/core';
import { afterEach, describe, expect, it } from 'vitest';
import { baseState, newDraft, renderPanel } from './panel';

afterEach(cleanup);

const css = (value: string) => ({ strategy: 'css' as const, value, stability: 'medium' as const });

describe('Lists section and named list editor (Task 4.1: K0a / K0b)', () => {
  it('renders root and relative lists with live counts, used-in badges, inline structural editor, and K1 picker action', () => {
    const draft = validateDraft({
      ...newDraft(),
      lists: [
        { name: 'companies', within: [css('.list-root')], selectors: [css('.company-card')], exclude: [], count: 24, total: 24 },
        { name: 'jobs', selectors: [css('.job-row')], exclude: [css('.archived')], count: 6, total: 8 },
      ],
      stepsCustom: true,
      steps: [
        {
          kind: 'each',
          list: 'companies',
          as: 'company',
          optional: false,
          window: 'same',
          count: null,
          do: [
            { kind: 'each', list: 'jobs', within: '$company', as: 'job', optional: false, window: 'same', count: null, do: [] },
          ],
        },
      ],
    });
    const state = {
      ...baseState(draft),
      panel: { collapsed: { recipe: false, steps: false, flows: false, lists: false, captures: true } },
    };
    const p = renderPanel(state);

    // K0a: root vs relative pill, live counts, usage count
    expect(p.q('list-card-companies')).not.toBeNull();
    expect(p.q('list-relative-companies')).toBeNull();
    expect(p.q('list-count-companies')!.textContent).toBe('24');
    expect(p.q('list-usage-companies')!.textContent).toBe('used in 1');

    expect(p.q('list-card-jobs')).not.toBeNull();
    expect(p.q('list-relative-jobs')!.textContent).toBe('relative');
    expect(p.q('list-count-jobs')!.textContent).toBe('6');

    // K0b: expand inline editor, edit selector, open K1 picker
    fireEvent.click(p.q('list-toggle-jobs')!);
    expect(p.q('list-editor-jobs')).not.toBeNull();
    const itemInput = p.q('list-item-input-jobs') as HTMLInputElement;
    fireEvent.change(itemInput, { target: { value: '.open-job' } });
    fireEvent.blur(itemInput);
    expect(p.sent.at(-1)).toEqual({
      kind: 'list.update',
      index: 1,
      patch: { selectors: [{ strategy: 'css', value: '.open-job', stability: 'medium' }] },
    });

    fireEvent.click(p.q('list-open-picker-jobs')!);
    expect(p.sent.at(-1)).toEqual({ kind: 'list.editPicker', index: 1 });

    // Add & remove list
    fireEvent.click(p.q('lists-add-btn')!);
    expect(p.sent.at(-1)).toEqual({ kind: 'list.add' });
    fireEvent.click(p.q('list-remove-jobs')!);
    expect(p.sent.at(-1)).toEqual({ kind: 'list.remove', index: 1 });
  });
});
