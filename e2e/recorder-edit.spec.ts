import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { loadRecipe } from '@webscoop/core';
import { expect, hasDisplay, test } from './fixtures';
import { callTestHook } from './recorder-fixture';
import { sidebar, ws } from './sidebar';

test.skip(!hasDisplay, 'the recorder needs WAYLAND_DISPLAY or DISPLAY');

test('--edit shows six fields with counts, test runs 24 rows, and Ctrl+S saves it unchanged', async ({ scoop }) => {
  const original = loadRecipe(await readFile(scoop.recipePath, 'utf8'));
  const r = await scoop.record(['--edit', 'playground-catalog']);
  const panel = sidebar(r);
  const counted = await r.until((s) => (s.host?.draft.tables[0]!.fields.every((f) => f.count !== null) ? s : undefined));
  expect(counted.host!.draft.tables[0]!.fields.map((f) => [f.name, f.count])).toEqual([
    ['title', 24],
    ['price', 24],
    ['url', 24],
    ['image', 24],
    ['rating', 24],
    ['category', 1],
  ]);
  expect(await r.count(ws('field'))).toBe(6);
  const results = await panel.testRun();
  expect(results.tables[0]!.rowCount).toBe(24);
  expect(results.tables[0]!.fields.map((f) => f.status)).toEqual(['ok', 'ok', 'ok', 'ok', 'ok', 'ok']);
  expect(await r.count(ws('results-row'))).toBe(24);
  await panel.save();
  const result = await r.closeWindow();
  expect(result.code, result.stderr).toBe(0);
  expect(result.stderr).not.toContain('unsaved');
  expect(loadRecipe(await readFile(scoop.recipePath, 'utf8'))).toEqual(original);
});

test('dense list (250 items): preserves manual selector on Edit, reports exact count, and caps highlights to viewport', async ({ scoop }) => {
  const rows = Array.from(
    { length: 250 },
    (_, i) =>
      `<tr class="athing comtr" style="height:60px"><td><table><tr><td class="ind" indent="0"></td><td class="default"><div class="comment">Comment #${i + 1}</div></td></tr></table></td></tr>`,
  ).join('');
  const html = `<!doctype html><html><body><h1>Thread</h1><table class="comment-tree"><tbody>${rows}</tbody></table></body></html>`;
  const server = createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(html);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const url = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}/`;

  try {
    const r = await scoop.record([url, '--name', 'dense-comments']);
    const panel = sidebar(r);
    // Pick heading (non-repeating) -> "Set up list manually…"
    await r.pick('h1');
    await r.until((s) => s.host?.selected !== null);
    await r.clickPanel(ws('pick-cta-manual'));
    await r.until((s) => s.host?.proposal?.origin === 'manual');

    // Type a complex manual CSS selector matching 250 rows.
    const manualSel = 'tr.athing.comtr:has(.ind[indent="0"])';
    await r.submit(ws('list-input-item'), manualSel);
    await r.until((s) => s.host?.proposal?.proposed.count === 250);

    expect((await r.query(ws('list-count')))!.text).toBe('250');
    expect((await r.query(ws('list-samples-more')))!.text).toBe('+ 247 more · highlighting items in view');
    expect((await r.query(ws('list-adjust-item-toggle')))!.text).toContain('manual selector');
    // Viewport-capped highlights: fewer than or equal to 80 boxes rendered on screen, not 250.
    await expect
      .poll(async () => (await callTestHook<{ variant: string }[]>(r.page, 'boxes')).filter((b) => b.variant === 'sibling').length)
      .toBeGreaterThan(0);
    const boxes = (await callTestHook<{ variant: string }[]>(r.page, 'boxes')).filter((b) => b.variant === 'sibling');
    expect(boxes.length).toBeLessThanOrEqual(80);

    // Accept the list and verify the saved item selector and exact count.
    const accepted = await panel.acceptList();
    const item = accepted.host!.draft.tables[0]!.item!;
    expect(item.count).toBe(250);
    expect(item.selectors[0]).toMatchObject({ strategy: 'css', value: manualSel });

    // Reopen Edit list: saved manual selector must be preserved with the manual badge.
    await r.clickPanel(ws('rows-edit'));
    const reopened = await r.until((s) => (s.host?.proposal?.origin === 'edit' ? s.host.proposal : undefined));
    expect(reopened.itemManual).toBe(true);
    expect(reopened.proposed.selectors[0]).toMatchObject({ strategy: 'css', value: manualSel, count: 250 });
    expect((await r.query(ws('list-item-manual')))!.text).toBe('manual');
    expect((await r.query(ws('list-count')))!.text).toBe('250');
    await r.clickPanel(ws('list-row-item'));
    expect((await r.query(ws('list-input-item')))!.value).toBe(manualSel);

    // Cancel via Esc closes the setup cleanly.
    await r.clickPanel(ws('list-cancel'));
    await r.until((s) => s.host?.proposal === null);
    expect((await r.closeWindow()).code).toBe(0);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
