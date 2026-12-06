import { dataset, render } from '@webscoop/playground';
import { describe, expect, it } from 'vitest';
import { detach, emptyDraft, pathOf, type Draft, type RecorderState } from '../src';
import { h } from '../src/testing';
import { acceptList, byClass, cardPath, harness, manualList, openList, type Harness } from './recorder-helpers';
import { snapshotFromHtml, tier0Snapshot } from './snapshot';

function newDraft(): Draft {
  return emptyDraft({ name: 'shop-catalog', url: 'http://127.0.0.1:4777/catalog?tier={tier}', vars: [{ name: 'tier', value: '0' }] });
}

const proposal = (t: { controller: { state: RecorderState } }) => t.controller.state.proposal!;

/** Tier 0 catalog with the 24 cards confirmed and a title and a price field. */
async function confirmed(snapshot = tier0Snapshot()): Promise<Harness> {
  const t = await harness(snapshot, newDraft());
  await openList(t, byClass(t.page, 'product-title', 0));
  await acceptList(t, { name: 'title' });
  const price = byClass(t.page, 'product-price', 0);
  await t.pick(price, cardPath(price));
  await t.send({ kind: 'draft.addField', patch: { name: 'price' } });
  expect(t.controller.draft.tables[0]!.fields.map((f) => [f.name, f.count])).toEqual([
    ['title', 24],
    ['price', 24],
  ]);
  return t;
}

describe('editing the confirmed item container', () => {
  it('reopens the proposal seeded from the confirmed item', async () => {
    const t = await confirmed();
    const before = t.controller.draft.tables[0]!.item!;
    await t.send({ kind: 'draft.editItem' });
    expect(t.controller.state.error).toBeNull();
    const p = proposal(t);
    expect(p.origin).toBe('edit');
    expect(p.proposed).toMatchObject({ tag: 'article', count: 24 });
    expect(p.proposed.paths).toHaveLength(24);
    expect(p.proposed.samples[0]).toContain(dataset[0]!.title);
    expect(p.within!.selectors[0]).toMatchObject({ strategy: 'role', value: 'list', count: 1 });
    expect(p.within!.label).toBe('ul.product-list');
    expect(p).toMatchObject({ previousCount: 24, pick: null, fieldPreview: [], exclude: [] });
    // The draft does not change until the update.
    expect(t.controller.draft.tables[0]!.item).toEqual(before);
    expect(t.controller.draft.tables[0]!.fields).toHaveLength(2);
  });

  it('uses the snapshot the page attaches instead of asking the browser', async () => {
    const t = await confirmed();
    const scoped = t.session.snapshot.bind(t.session);
    t.session.snapshot = async (within) => {
      if (!within) throw new Error('snapshot: the host should not ask for the document');
      return scoped(within);
    };
    await t.send({ kind: 'draft.editItem', snapshot: detach(t.page) });
    expect(t.controller.state.error).toBeNull();
    const p = proposal(t);
    expect(p.origin).toBe('edit');
    expect(p.proposed).toMatchObject({ tag: 'article', count: 24 });
  });

  it('reopens the setup on a page nested more than 200 elements deep, from the snapshot the page attaches', async () => {
    const html = render(dataset, { tier: 0, seed: 1 });
    const depth = 250;
    const deep = snapshotFromHtml(html.replace('<body>', `<body>${'<div>'.repeat(depth)}`).replace('</body>', `${'</div>'.repeat(depth)}</body>`));
    const t = await confirmed(deep);
    expect(cardPath(byClass(t.page, 'product-title', 0)).length).toBeGreaterThan(depth);
    expect(t.controller.draft.tables[0]!.item!.count).toBe(24);
    await t.send({ kind: 'draft.editItem', snapshot: detach(t.page) });
    expect(t.controller.state.error).toBeNull();
    expect(proposal(t)).toMatchObject({ origin: 'edit', proposed: { tag: 'article', count: 24 } });
  });

  it('updates to the broader level, keeps the fields, and refreshes their counts', async () => {
    const t = await confirmed();
    await t.send({ kind: 'draft.editItem' });
    await t.send({ kind: 'draft.setLevel', level: 'item', by: 'path', path: cardPath(byClass(t.page, 'product-title', 0)).slice(0, -1) });
    expect(proposal(t).proposed).toMatchObject({ tag: 'li', count: 24 });
    await t.send({ kind: 'draft.confirmItems' });
    expect(t.controller.state.proposal).toBeNull();
    expect(t.controller.state.selected).toBeNull();
    const { draft } = t.controller;
    expect(draft.tables[0]!.item).toMatchObject({ count: 24, total: 24, fingerprint: { tag: 'li' } });
    expect(draft.tables[0]!.item!.selectors[0]!.value).toBe('listitem');
    expect(draft.tables[0]!.item!.within![0]).toMatchObject({ strategy: 'role', value: 'list' });
    expect(draft.tables[0]!.fields.map((f) => [f.name, f.scope, f.count])).toEqual([
      ['title', 'item', 24],
      ['price', 'item', 24],
    ]);
    expect(draft.tables[0]!.fields[0]!.sample).toBe(dataset[0]!.title);
    const results = await t.controller.testRun();
    expect(results.tables[0]!.rowCount).toBe(24);
  });

  it('keeps a field that the new level breaks, with a zero count', async () => {
    const t = await confirmed();
    await t.send({ kind: 'draft.editItem' });
    await t.send({ kind: 'draft.setLevel', level: 'item', by: 'selector', selector: '.product-title' });
    expect(proposal(t).error).toBeNull();
    expect(proposal(t).proposed.count).toBe(24);
    await t.send({ kind: 'draft.confirmItems' });
    const { draft } = t.controller;
    expect(draft.tables[0]!.item!.count).toBe(24);
    expect(draft.tables[0]!.fields.map((f) => f.name)).toEqual(['title', 'price']);
    expect(draft.tables[0]!.fields[1]).toMatchObject({ name: 'price', count: 0, sample: null });
  });

  it('leaves the item unchanged on cancel', async () => {
    const t = await confirmed();
    const before = t.controller.draft;
    await t.send({ kind: 'draft.editItem' });
    await t.send({ kind: 'draft.setLevel', level: 'item', by: 'selector', selector: 'role=listitem' });
    expect(proposal(t).proposed.tag).toBe('li');
    await t.send({ kind: 'draft.cancelItems' });
    expect(t.controller.state.proposal).toBeNull();
    expect(t.controller.state.selected).toBeNull();
    expect(t.controller.draft.tables[0]!.item).toEqual(before.tables[0]!.item);
    expect(t.controller.draft.tables[0]!.fields).toEqual(before.tables[0]!.fields);
  });

  it('seeds the exclusions and keeps them on update', async () => {
    const t = await confirmed(tier0Snapshot({ sponsored: 2 }));
    await t.send({ kind: 'draft.addExclusion', selector: '.sponsored' });
    expect(t.controller.draft.tables[0]!.item).toMatchObject({ count: 22, total: 24 });
    await t.send({ kind: 'draft.editItem' });
    expect(proposal(t).exclude).toMatchObject([{ value: '.sponsored' }]);
    expect(proposal(t).proposed).toMatchObject({ count: 22, total: 24 });
    // Exclusions added while editing go to the proposal, not the draft.
    await t.send({ kind: 'draft.addExclusion', selector: '#product-1' });
    expect(t.controller.draft.tables[0]!.item!.exclude).toHaveLength(1);
    await t.send({ kind: 'draft.removeExclusion', index: 1 });
    await t.send({ kind: 'draft.confirmItems' });
    expect(t.controller.draft.tables[0]!.item).toMatchObject({ count: 22, total: 24, exclude: [{ value: '.sponsored' }] });
  });

  it('includes all siblings on the mixed catalog after confirming the product cards', async () => {
    const t = await harness(tier0Snapshot({ mixed: true }), newDraft());
    await openList(t, byClass(t.page, 'product-title', 1));
    expect(proposal(t).skipped).toBe(6);
    await acceptList(t);
    expect(t.controller.draft.tables[0]!.item!.count).toBe(24);
    await t.send({ kind: 'draft.editItem' });
    expect(proposal(t)).toMatchObject({ skipped: 6, includeAll: false, origin: 'edit' });
    await t.send({ kind: 'draft.toggleIncludeAll' });
    expect(proposal(t)).toMatchObject({ skipped: 0, includeAll: true });
    await t.send({ kind: 'draft.confirmItems' });
    expect(t.controller.draft.tables[0]!.item!.count).toBe(30);
    expect(t.controller.draft.tables[0]!.fields).toHaveLength(1);
  });

  it('re-picks both levels while editing', async () => {
    const t = await confirmed();
    await t.send({ kind: 'draft.editItem' });
    const title = byClass(t.page, 'product-title', 0);
    await t.send({ kind: 'draft.pickLevel', level: 'item' });
    // Without a pick, any element inside the list parent may become the item.
    expect(t.controller.state.levelPick).toMatchObject({ level: 'item', containing: null, descendantOf: expect.any(Array) });
    await t.send({ kind: 'draft.setLevel', level: 'item', by: 'pick', path: cardPath(title).slice(0, -1) });
    expect(proposal(t).proposed).toMatchObject({ tag: 'li', count: 24 });
    expect(proposal(t).origin).toBe('edit');
    await t.send({ kind: 'draft.setLevel', level: 'within', by: 'clear' });
    expect(proposal(t).within).toBeNull();
    expect(t.controller.draft.tables[0]!.item!.fingerprint!.tag).toBe('article');
    await t.send({ kind: 'draft.confirmItems' });
    expect(t.controller.draft.tables[0]!.item!.within).toBeUndefined();
    expect(t.controller.draft.tables[0]!.item).toMatchObject({ count: 24, fingerprint: { tag: 'li' } });
  });

  it('refuses item and field edits while editing the items', async () => {
    const t = await confirmed();
    await t.send({ kind: 'draft.editItem' });
    await t.send({ kind: 'draft.clearItem' });
    expect(t.controller.state.error).toMatch(/finish the list setup/);
    await t.send({ kind: 'draft.editField', index: 0 });
    expect(t.controller.state.error).toMatch(/finish the list setup/);
    await t.send({ kind: 'draft.selectTable', index: 0 });
    expect(t.controller.state.error).toMatch(/finish the list setup/);
    await t.send({ kind: 'draft.clearTable' });
    expect(t.controller.state.error).toMatch(/finish the list setup/);
    expect(t.controller.state.editing).toBeNull();
    expect(proposal(t).origin).toBe('edit');
  });

  it('falls back to a single container when nothing is like it', async () => {
    const page = h('html', {}, h('body', {}, h('main', {}, h('section', { class: 'only' }, h('h2', {}, 'Lone'), h('p', {}, 'Text')))));
    const t = await harness(page, newDraft());
    await manualList(t, byClass(t.page, 'only'));
    expect(t.controller.draft.tables[0]!.item!.count).toBe(1);
    await t.send({ kind: 'draft.editItem' });
    expect(t.controller.state.error).toBeNull();
    expect(proposal(t)).toMatchObject({ origin: 'edit', skipped: 0 });
    expect(proposal(t).proposed).toMatchObject({ tag: 'section', count: 1 });
  });

  it('shows the previous count and the fields the new level would break', async () => {
    const t = await confirmed();
    await t.send({ kind: 'draft.editItem' });
    // The title element itself as the item: the price reads nothing inside it, the title reads the title itself.
    await t.send({ kind: 'draft.setLevel', level: 'item', by: 'selector', selector: '.product-title' });
    const p = proposal(t);
    expect(p).toMatchObject({ previousCount: 24, proposed: { count: 24 } });
    expect(p.fieldPreview).toEqual([
      { name: 'title', matched: 0, total: 24 },
      { name: 'price', matched: 0, total: 24 },
    ]);
    await t.send({ kind: 'draft.setLevel', level: 'item', by: 'path', path: cardPath(byClass(t.page, 'product-title', 0)).slice(0, -1) });
    expect(proposal(t).fieldPreview).toEqual([]);
  });

  it('reopens the edit setup with saved selectors when the item container matches nothing on the page', async () => {
    const t = await confirmed();
    const other = 'http://127.0.0.1:4777/about';
    t.browser.setPage(other, h('html', {}, h('body', {}, h('div', { class: 'cards' }, h('article', { class: 'product-card' }, h('h2', { class: 'product-title' }, 'New item'))))));
    await t.session.goto(other, { timeoutMs: 1000 });
    await t.controller.recount();
    expect(t.controller.draft.tables[0]!.item!.count).toBe(0);

    await t.send({ kind: 'draft.editItem' });
    expect(t.controller.state.error).toBeNull();
    const p = proposal(t);
    expect(p.origin).toBe('edit');
    expect(p.proposed.count).toBe(0);
    expect(p.proposed.selectors.length).toBeGreaterThan(0);
    expect(p.within).not.toBeNull();
    expect(p.within!.count).toBe(0);
    expect(p.error).toMatchObject({ level: 'within' });

    // Clearing the broken list parent re-resolves the saved item selector on the page and lets the user confirm while keeping fields.
    await t.send({ kind: 'draft.setLevel', level: 'within', by: 'clear' });
    expect(proposal(t).within).toBeNull();
    expect(proposal(t).proposed.count).toBe(1);
    await t.send({ kind: 'draft.confirmItems' });
    expect(t.controller.draft.tables[0]!.item!.count).toBe(1);
    expect(t.controller.draft.tables[0]!.fields.map((f) => f.name)).toEqual(['title', 'price']);
  });

  it('preserves a manually entered item and within selector on Edit and marks itemManual', async () => {
    const t = await confirmed();
    // Normal auto-generated list should not be marked manual.
    await t.send({ kind: 'draft.editItem' });
    expect(proposal(t).itemManual).toBe(false);
    // Enter a custom CSS selector for the list parent and item container.
    await t.send({ kind: 'draft.setLevel', level: 'within', by: 'selector', selector: 'css=ul.product-list' });
    await t.send({ kind: 'draft.setLevel', level: 'item', by: 'selector', selector: 'css=li > article.product-card' });
    expect(proposal(t).itemManual).toBe(true);
    expect(proposal(t).proposed.selectors[0]).toMatchObject({ strategy: 'css', value: 'li > article.product-card', count: 24 });
    expect(proposal(t).within!.selectors[0]).toMatchObject({ strategy: 'css', value: 'ul.product-list', count: 1 });
    await t.send({ kind: 'draft.confirmItems' });
    expect(t.controller.draft.tables[0]!.item!.selectors[0]).toMatchObject({ strategy: 'css', value: 'li > article.product-card' });
    expect(t.controller.draft.tables[0]!.item!.within![0]).toMatchObject({ strategy: 'css', value: 'ul.product-list' });

    // Reopening Edit preserves both saved primary selectors instead of replacing them with regenerated candidates.
    await t.send({ kind: 'draft.editItem' });
    expect(t.controller.state.error).toBeNull();
    const reopened = proposal(t);
    expect(reopened.itemManual).toBe(true);
    expect(reopened.proposed.primary).toBe(0);
    expect(reopened.proposed.selectors[0]).toMatchObject({ strategy: 'css', value: 'li > article.product-card', count: 24 });
    expect(reopened.within!.primary).toBe(0);
    expect(reopened.within!.selectors[0]).toMatchObject({ strategy: 'css', value: 'ul.product-list', count: 1 });

    // Switching primary to an auto-generated candidate clears itemManual.
    expect(reopened.proposed.selectors.length).toBeGreaterThan(1);
    await t.send({ kind: 'draft.setPrimary', level: 'item', index: 1 });
    expect(proposal(t).itemManual).toBe(false);
  });

  it('bounds snapshot calls for large typed item sets while keeping exact counts and samples', async () => {
    const rows = Array.from({ length: 250 }, (_, i) =>
      h('tr', { class: 'athing comtr' }, h('td', {}, h('div', { class: 'comment' }, `Comment #${i + 1}`))),
    );
    const page = h('html', {}, h('body', {}, h('table', { class: 'comment-tree' }, h('tbody', {}, ...rows))));
    const t = await harness(page, newDraft());
    await t.send({ kind: 'list.open', from: 'manual', snapshot: detach(t.page) });

    let elementSnapshots = 0;
    const origSnapshot = t.session.snapshot.bind(t.session);
    t.session.snapshot = async (within) => {
      if (within) elementSnapshots++;
      return origSnapshot(within);
    };

    await t.send({ kind: 'draft.setLevel', level: 'item', by: 'selector', selector: 'css=tr.athing.comtr' });
    expect(t.controller.state.error).toBeNull();
    const p = proposal(t);
    expect(p.proposed.count).toBe(250);
    expect(p.proposed.samples).toEqual(['Comment #1', 'Comment #2', 'Comment #3']);
    expect(p.itemManual).toBe(true);
    // Bounded to first 3 + last ref rather than 250 snapshots.
    expect(elementSnapshots).toBeLessThanOrEqual(8);

    // Confirm and verify exact item count and batched field count.
    await t.send({ kind: 'draft.confirmItems' });
    expect(t.controller.draft.tables[0]!.item!.count).toBe(250);
    const comment = byClass(t.page, 'comment', 0);
    await t.pick(comment, pathOf(byClass(t.page, 'athing', 0)));
    await t.send({ kind: 'draft.addField', patch: { name: 'body' } });
    expect(t.controller.draft.tables[0]!.fields[0]).toMatchObject({ name: 'body', count: 250, coverage: { matched: 250, total: 250 } });
  });

  it('aborts a superseded draft.setLevel when draft.cancelItems or a newer draft.setLevel arrives', async () => {
    const t = await confirmed();
    await t.send({ kind: 'draft.editItem' });

    const origResolve = t.session.resolve.bind(t.session);
    let releaseFirst!: () => void;
    const firstBlocked = new Promise<void>((r) => {
      releaseFirst = r;
    });
    let blockedOnce = false;
    t.session.resolve = async (sel, within) => {
      if (!blockedOnce && sel.value === '.product-title') {
        blockedOnce = true;
        await firstBlocked;
      }
      return origResolve(sel, within);
    };

    // Start slow setLevel #1, then immediately send setLevel #2 while #1 is in flight.
    const p1 = t.controller.handle({ kind: 'draft.setLevel', level: 'item', by: 'selector', selector: 'css=.product-title' });
    const p2 = t.controller.handle({ kind: 'draft.setLevel', level: 'item', by: 'selector', selector: 'css=li' });
    releaseFirst();
    await Promise.all([p1, p2]);
    // Final proposal reflects #2 (`li`), not #1 (`.product-title`).
    expect(proposal(t).proposed.tag).toBe('li');
    expect(proposal(t).proposed.selectors[0]).toMatchObject({ strategy: 'css', value: 'li', count: 24 });

    // Now test overlapping setLevel followed by cancelItems.
    let releaseSecond!: () => void;
    const secondBlocked = new Promise<void>((r) => {
      releaseSecond = r;
    });
    let blockedTwice = false;
    t.session.resolve = async (sel, within) => {
      if (!blockedTwice && sel.value === '.product-price') {
        blockedTwice = true;
        await secondBlocked;
      }
      return origResolve(sel, within);
    };
    const p3 = t.controller.handle({ kind: 'draft.setLevel', level: 'item', by: 'selector', selector: 'css=.product-price' });
    const pCancel = t.controller.handle({ kind: 'draft.cancelItems' });
    releaseSecond();
    await Promise.all([p3, pCancel]);
    expect(t.controller.state.proposal).toBeNull();
    expect(t.controller.state.error).toBeNull();
  });

  it('aborts an in-flight draft.setLevel when draft.confirmItems arrives', async () => {
    const t = await confirmed();
    await t.send({ kind: 'draft.editItem' });
    const origResolve = t.session.resolve.bind(t.session);
    let release!: () => void;
    const blocked = new Promise<void>((r) => {
      release = r;
    });
    let once = false;
    t.session.resolve = async (sel, within) => {
      if (!once && sel.value === '.product-title') {
        once = true;
        await blocked;
      }
      return origResolve(sel, within);
    };

    const pSet = t.controller.handle({ kind: 'draft.setLevel', level: 'item', by: 'selector', selector: 'css=.product-title' });
    const pConfirm = t.controller.handle({ kind: 'draft.confirmItems' });
    release();
    await Promise.all([pSet, pConfirm]);
    expect(t.controller.state.error).toBeNull();
    expect(t.controller.state.proposal).toBeNull();
    // Kept the confirmed article container rather than the aborted .product-title edit.
    expect(t.controller.draft.tables[0]!.item!.fingerprint?.tag).toBe('article');
  });
});
