import { expect, hasDisplay, test } from './fixtures';
import { template, ws } from './sidebar';

test.skip(!hasDisplay, 'the recorder needs WAYLAND_DISPLAY or DISPLAY');

test('interactive authoring of Steps tree (each -> click $opt), named List, and 400px layout without horizontal overflow', async ({ scoop }) => {
  const r = await scoop.record([template(scoop.playground.port), '--var', 'tier=0', '--name', 'step-tree-e2e']);

  // Verify the new section order exists: Steps, Flows, Lists
  expect(await r.query(ws('section-steps'))).not.toBeNull();
  expect(await r.query(ws('section-flows'))).not.toBeNull();
  expect(await r.query(ws('section-lists'))).not.toBeNull();

  // Add a named list via Lists section
  await r.clickPanel(ws('lists-add-btn'));
  await expect.poll(async () => (await r.state()).host?.draft.lists.length ?? 0).toBe(1);

  // Open grouped Add step menu in Steps and insert an `each` loop
  await r.clickPanel(ws('steps-add-step'));
  expect(await r.query(ws('add-step-group-control-flow'))).not.toBeNull();
  await r.clickPanel(ws('add-step-each'));
  await expect.poll(async () => (await r.state()).host?.draft.steps.some((s) => s.kind === 'each') ?? false).toBe(true);

  const eachIdx = ((await r.state()).host?.draft.steps ?? []).findIndex((s) => s.kind === 'each');
  expect(eachIdx).toBeGreaterThanOrEqual(0);

  // Insert a `click` step inside `each.do`
  await r.clickPanel(ws(`add-step-${eachIdx}-do`));
  await r.clickPanel(ws('add-step-click'));
  await expect
    .poll(async () => ((await r.state()).host?.draft.steps[eachIdx]?.do ?? []).length)
    .toBe(1);

  // Expand the nested `click` step and click quick `Use $opt`
  await r.clickPanel(ws(`step-toggle-${eachIdx}.do.0`));
  await r.clickPanel(ws('quick-use-$opt'));
  await expect
    .poll(async () => {
      const target = (await r.state()).host?.draft.steps[eachIdx]?.do?.[0]?.target;
      return target && 'ref' in target ? target.ref : null;
    })
    .toBe('$opt');

  // Verify 400px sidebar body fits within 400px width
  const panelBody = await r.query(ws('panel-body'));
  expect(panelBody).not.toBeNull();
  expect(panelBody!.rect.w).toBeLessThanOrEqual(400);

  // Pick a field on the page and save a valid schemaVersion: 3 recipe
  await r.pick('h1', 0);
  await r.clickPanel(ws('pick-add-field'));
  await expect.poll(async () => (await r.state()).host?.draft.tables[0]?.fields.length ?? 0).toBe(1);
  await r.clickPanel(ws('footer-save'));
  await expect.poll(async () => (await r.state()).host?.saved?.name ?? null).toBe('step-tree-e2e');

  const result = await r.closeWindow();
  expect(result.code, result.stderr).toBe(0);
});
