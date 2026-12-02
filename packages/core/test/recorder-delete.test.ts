import { describe, expect, it } from 'vitest';
import { draftFromRecipe, emptyDraft, type HostMessage, type StoragePort } from '../src';
import { CATALOG, harness, referenceRecipe } from './recorder-helpers';
import { tier0Snapshot } from './snapshot';

describe('RecorderController recipe.delete', () => {
  it('deletes a recipe opened via --edit (initial saved), emits recorder.deleted, and ends the session', async () => {
    const deleted: string[] = [];
    const base = await harness(tier0Snapshot(), draftFromRecipe(referenceRecipe()), CATALOG, {}, {}, {
      saved: { name: 'shop-catalog', path: '/recipes/shop-catalog.json' },
      storage: {
        list: async () => [],
        load: async () => referenceRecipe(),
        save: async () => {},
        delete: async (ref) => {
          deleted.push(ref);
        },
      } satisfies StoragePort,
    });

    expect(base.controller.state.saved).toEqual({
      name: 'shop-catalog',
      path: '/recipes/shop-catalog.json',
      at: '',
    });

    const closed = base.controller.closed();
    const reply = (await base.send({ kind: 'recipe.delete' })) as HostMessage;
    expect(reply).toEqual({ kind: 'recipe.deleted', name: 'shop-catalog', path: '/recipes/shop-catalog.json' });
    expect(deleted).toEqual(['/recipes/shop-catalog.json']);
    expect(base.controller.state.saved).toBeNull();
    expect(base.events.at(-1)).toEqual({
      name: 'recorder.deleted',
      payload: { name: 'shop-catalog', path: '/recipes/shop-catalog.json' },
    });
    expect(await closed).toBe('ended');
  });

  it('deletes a newly recorded draft after saving it in the session', async () => {
    const deleted: string[] = [];
    const t = await harness(tier0Snapshot(), draftFromRecipe(referenceRecipe()), CATALOG, {}, {}, {
      storage: {
        list: async () => [],
        load: async () => referenceRecipe(),
        save: async () => {},
        delete: async (ref) => {
          deleted.push(ref);
        },
      } satisfies StoragePort,
    });

    expect(t.controller.state.saved).toBeNull();
    await t.send({ kind: 'save.request' });
    expect(t.controller.state.saved?.name).toBe('playground-catalog');

    const closed = t.controller.closed();
    const reply = (await t.send({ kind: 'recipe.delete' })) as HostMessage;
    expect(reply).toEqual({ kind: 'recipe.deleted', name: 'playground-catalog', path: '/recipes/playground-catalog.json' });
    expect(deleted).toEqual(['/recipes/playground-catalog.json']);
    expect(await closed).toBe('ended');
  });

  it('rejects recipe.delete on an unsaved draft', async () => {
    const t = await harness(tier0Snapshot(), emptyDraft({ name: 'new-recipe', url: CATALOG, vars: [] }));
    await t.send({ kind: 'recipe.delete' });
    expect(t.controller.state.error).toBe('recipe has not been saved yet');
  });
});
