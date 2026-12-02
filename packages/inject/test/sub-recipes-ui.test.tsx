// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { fireEvent, waitFor } from '@testing-library/react';
import { baseState, renderPanel } from './panel';

describe('Section T: Sub-recipe fields UI', () => {
  it('renders compact recipe field rows, amber URL override editor, cycle-disabled picker, and sampled preview badge', () => {
    const state = baseState();
    state.availableRecipes = [
      {
        name: 'workatastartup-job',
        url: 'https://www.workatastartup.com/jobs/{id}',
        shape: 'object',
        vars: [
          { name: 'id', type: 'string', urlOnly: true },
          { name: 'mode', type: 'string', default: 'full', urlOnly: false },
        ],
        createsCycle: false,
      },
      {
        name: 'shop-catalog',
        url: 'http://127.0.0.1:4777/catalog',
        shape: 'list',
        vars: [],
        createsCycle: true,
        cyclePath: 'shop-catalog → shop-catalog',
      },
    ];
    state.draft.tables[0]!.fields = [
      {
        name: 'job_url',
        type: 'url',
        scope: 'item',
        selectors: [{ strategy: 'css', value: 'a.job', stability: 'stable' }],
        optional: false,
        key: false,
        count: 11,
        sample: 'https://www.workatastartup.com/jobs/88412',
      },
      {
        name: 'details',
        type: 'recipe',
        scope: 'item',
        selectors: [],
        recipe: 'workatastartup-job',
        overrideUrl: { field: 'job_url' },
        optional: true,
        key: false,
        delayMs: 500,
        count: null,
        sample: null,
      },
    ];
    state.test = {
      tables: [
        {
          name: 'items',
          rows: [{ _page: 1, _index: 0, job_url: 'https://work.test/1', details: { salary: '$180k' } }],
          rowCount: 1,
          dropped: { count: 0, fields: [] },
          fields: [{ name: 'job_url', status: 'ok' }, { name: 'details', status: 'ok' }],
        },
      ],
      captures: [],
      durationMs: 42,
      warnings: [],
      mode: 'full',
      subRecipeSampled: 3,
    };

    const p = renderPanel(state, { drawerOpen: true });
    expect(p.container.querySelector('[data-ws="fields-add-subrecipe"]')).not.toBeNull();
    expect(p.container.querySelector('[data-ws="field-subrecipe-url-badge"]')?.textContent).toContain('URL ← field: job_url');
    expect(p.container.querySelector('[data-ws="results-subrecipe-sampled"]')?.textContent).toContain('Sub-recipes sampled on first 3 rows');

    // Expand sub-recipe editor
    const editBtn = p.container.querySelector('[data-ws="field"][data-type="recipe"] [data-ws="field-edit"]') as HTMLButtonElement;
    fireEvent.click(editBtn);

    const editor = p.container.querySelector('[data-ws="field-subrecipe-editor"]')!;
    expect(editor).not.toBeNull();
    expect(editor.textContent).toContain('Child URL template overridden');
    expect(editor.textContent).toContain('skipped · URL overridden');

    // Open target recipe picker and check cycle-disabled option
    fireEvent.click(editor.querySelector('[data-ws="field-subrecipe-picker-btn"]')!);
    const cyclic = editor.querySelector('[data-ws="field-subrecipe-option"][data-recipe="shop-catalog"]') as HTMLButtonElement;
    expect(cyclic.disabled).toBe(true);
    expect(cyclic.textContent).toContain('Creates cycle');
  });
});

describe('Section U: Parameterized step target editor UI', () => {
  it('shows {var} insert chips with locked secret var, live evaluated preview, and healing note', async () => {
    const state = baseState();
    state.draft.vars = [
      { name: 'title', value: 'Senior Staff Engineer' },
      { name: 'api_key', value: '', secret: true },
    ];
    state.draft.flows = [
      {
        name: 'open',
        steps: [
          {
            kind: 'click',
            target: { selectors: [{ strategy: 'role', value: 'link|{title}', stability: 'stable' }] },
            window: 'same',
            optional: false,
            disabled: false,
            count: 1,
          },
        ],
      },
    ];
    state.draft.activeFlow = 0;
    state.targetEdit = {
      ref: { kind: 'step', flow: 0, index: 0 },
      phase: 'typing',
      title: 'Target for open · step 1',
      strip: 'Picking target',
      use: 'Use',
      frame: null,
      selection: null,
      primary: 0,
    };

    const p = renderPanel(state, { editingStep: { flow: 0, index: 0 } });
    p.actions.countTarget = async (_ref, selector) => {
      if (selector.includes('{api_key}')) {
        return { count: 0, error: 'Secret variable {api_key} cannot be used in a target selector.' };
      }
      return { count: 1, error: null, evaluated: 'link|Senior Staff Engineer' };
    };

    await waitFor(() => {
      expect(p.container.querySelector('[data-ws="step-target-edit-var-badge"]')?.textContent).toBe('{var}');
      expect(p.container.querySelector('[data-ws="var-chip"][data-var="title"]')).not.toBeNull();
      expect(p.container.querySelector('[data-ws="var-chip"][data-var="api_key"][data-locked="true"]')).not.toBeNull();
      expect(p.container.querySelector('[data-ws="step-target-edit-evaluated"]')?.textContent).toContain('Evaluated: link|Senior Staff Engineer → 1 match');
      expect(p.container.querySelector('[data-ws="step-target-edit-healing-note"]')?.textContent).toContain('Healing with {var}');
    });
  });
});
