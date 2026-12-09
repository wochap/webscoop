// @vitest-environment jsdom
import { cleanup, fireEvent } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { baseState, renderPanel } from './panel';

afterEach(cleanup);

describe('Recipe section delete control (Sections Q1-Q3)', () => {
  it('hides the delete button on an unsaved new draft', () => {
    const view = renderPanel({ ...baseState(), saved: null });
    expect(view.container.querySelector('[data-ws="recipe-delete"]')).toBeNull();
  });

  it('shows the delete button on a saved recipe and opens/cancels the expanded confirmation card (Q3)', () => {
    const view = renderPanel({
      ...baseState(),
      saved: { name: 'acme-monthly-report', path: '/recipes/acme-monthly-report.json', at: '' },
    });
    const delBtn = view.container.querySelector('[data-ws="recipe-delete"]') as HTMLButtonElement;
    expect(delBtn).not.toBeNull();
    expect(view.container.querySelector('[data-ws="recipe-delete-confirm"]')).toBeNull();

    fireEvent.click(delBtn);
    const confirm = view.container.querySelector('[data-ws="recipe-delete-confirm"]')!;
    expect(confirm).not.toBeNull();
    expect(confirm.classList.contains('ws-recipe-delete-confirm-card')).toBe(true);
    expect(confirm.textContent).toContain("'acme-monthly-report'");
    expect(view.container.querySelector('.ws-recipe-dimmed')).not.toBeNull();

    fireEvent.click(view.container.querySelector('[data-ws="recipe-delete-cancel"]')!);
    expect(view.container.querySelector('[data-ws="recipe-delete-confirm"]')).toBeNull();
    expect(view.sent).toEqual([]);
  });

  it('shows the inline confirmation bar when collapsed (Q2), dismisses on Esc, and sends recipe.delete on confirm', () => {
    const view = renderPanel({
      ...baseState(),
      saved: { name: 'acme-monthly-report', path: '/recipes/acme-monthly-report.json', at: '' },
      panel: { collapsed: { recipe: true, steps: true, flows: false, lists: true, captures: true } },
    });

    const delBtn = view.container.querySelector('[data-ws="recipe-delete"]') as HTMLButtonElement;
    fireEvent.click(delBtn);
    const confirm = view.container.querySelector('[data-ws="recipe-delete-confirm"]')!;
    expect(confirm).not.toBeNull();
    expect(confirm.classList.contains('ws-recipe-delete-confirm-inline')).toBe(true);
    expect(confirm.textContent).toContain('Removes the saved recipe file. This cannot be undone.');

    // Escape dismisses confirmation without deleting
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(view.container.querySelector('[data-ws="recipe-delete-confirm"]')).toBeNull();
    expect(view.sent).toEqual([]);

    // Re-open and confirm deletion
    fireEvent.click(delBtn);
    fireEvent.click(view.container.querySelector('[data-ws="recipe-delete-confirm-btn"]')!);
    expect(view.sent).toContainEqual({ kind: 'recipe.delete' });
  });
});
