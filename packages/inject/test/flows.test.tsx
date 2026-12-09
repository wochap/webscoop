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
import { handleKey, recordAsStep } from '../src/ui/App';
import { flowsSummary, targetSummary } from '../src/ui/flows';
import { baseState, newDraft, renderPanel, withTable } from './panel';

afterEach(cleanup);

const field = { name: 'title', type: 'text' as const, scope: 'page' as const, selectors: [{ strategy: 'css' as const, value: 'h1', stability: 'medium' as const, count: 1 }], optional: false, key: false, count: 1, sample: 'x' };
const fp = (tag: string, extra: object = {}) => ({ tag, textSample: '', attrs: {}, ancestors: [], bbox: { x: 0, y: 0, w: 1, h: 1 }, ...extra });
const accept = { selectors: [{ strategy: 'role' as const, value: 'button|Accept all', stability: 'stable' as const, count: 1 }], fingerprint: fp('button', { role: 'button', name: 'Accept all' }) };

const step = (kind: DraftStep['kind'], extra: Partial<DraftStep> = {}): DraftStep => ({ kind, target: accept, window: 'same', optional: false, count: 1, ...extra });

function withFlows(flows: DraftFlow[], extra: Partial<Draft> = {}): Draft {
  return validateDraft({ ...withTable(newDraft(), { fields: [field] }), flows, activeFlow: flows.length > 0 ? 0 : null, ...extra });
}

const setup = (steps: DraftStep[] = [step('click')]): DraftFlow => ({ name: 'setup', steps });
const loginWall: DraftFlow = { name: 'login-wall', trigger: { selectors: [{ strategy: 'role', value: 'button|Log in', stability: 'stable', count: 1 }] }, steps: [step('click')] };

/** Gives rows a vertical layout of 40px tall rows for drag tests. */
function stack(rows: HTMLElement[]) {
  rows.forEach((r, i) => (r.getBoundingClientRect = () => ({ left: 0, top: i * 40, width: 200, height: 40, right: 200, bottom: i * 40 + 40, x: 0, y: i * 40, toJSON: () => ({}) })));
}

describe('flows section', () => {
  it('drags a step into the gap the line shows, and ignores a step of another flow', () => {
    const steps = [step('click'), step('fill', { value: 'x' }), step('press', { value: 'Enter' })];
    const p = renderPanel(baseState(withFlows([setup(steps), { ...loginWall, steps: [step('click')] }])), { openFlows: ['login-wall'] });
    const rows = p.qa('step');
    expect(rows.map((r) => r.dataset.kind)).toEqual(['click', 'fill', 'press', 'click']);
    stack(rows);
    fireEvent.dragStart(rows[2]!);
    fireEvent.dragOver(rows[0]!, { clientY: 10 });
    expect(rows[0]!.className).toContain('ws-drop-before');
    fireEvent.drop(rows[0]!, { clientY: 10 });
    expect(p.sent.at(-1)).toEqual({ kind: 'draft.moveStep', flow: 0, from: 2, to: 0 });

    const before = p.sent.length;
    fireEvent.dragStart(rows[3]!);
    fireEvent.dragOver(rows[0]!, { clientY: 10 });
    expect(p.container.querySelectorAll('.ws-drop-before, .ws-drop-after')).toHaveLength(0);
    fireEvent.drop(rows[0]!, { clientY: 10 });
    expect(p.sent).toHaveLength(before);
    fireEvent.dragEnd(rows[3]!);
  });

  it('groups reusable and reactive flows, marks the active one, and counts flows and steps in the footer', () => {
    const p = renderPanel(baseState(withFlows([setup([step('click'), step('fill', { value: 'mouse', target: { selectors: [{ strategy: 'css', value: 'input', stability: 'medium' }] } })]), loginWall])));
    expect(p.qa('flow').map((f) => [f.dataset.name, f.dataset.kind, f.dataset.active ?? ''])).toEqual([
      ['setup', 'reusable', 'true'],
      ['login-wall', 'reactive', ''],
    ]);
    expect(p.q('flows-reusable')).not.toBeNull();
    expect(p.q('flows-reactive')).not.toBeNull();
    expect(p.q('flow-trigger')).not.toBeNull();
    expect(p.q('flows-into')!.textContent).toContain('setup');
    expect(p.qa('step').map((r) => r.dataset.kind)).toEqual(['click', 'fill']);
    expect(p.qa('step-target').map((t) => tooltipOnHover(t))).toEqual(['button "Accept all"', 'css=input']);
    expect(p.q('footer-count')!.textContent).toBe('1 table · 1 field · 2 flows · 3 steps');
    expect(p.q('section-flows')!.querySelector('[data-ws="section-count"]')!.textContent).toBe('2');
  });

  it('collapses to the active flow and the counts of each kind', () => {
    const draft = withFlows([setup(), loginWall]);
    expect(flowsSummary(draft)).toBe('into setup · 1 reusable · 1 reactive');
    const p = renderPanel({ ...baseState(draft), panel: { collapsed: { recipe: false, steps: true, flows: true, lists: true, captures: true } } });
    expect(p.q('flows-summary')!.textContent).toBe('into setup · 1 reusable · 1 reactive');
    fireEvent.click(p.q('section-flows')!.querySelector('[data-ws="section-toggle"]')!);
    expect(p.sent).toEqual([{ kind: 'panel.setCollapsed', section: 'flows', collapsed: false }]);
  });

  it('shows the value, the popup window badge, the frame badge, and the optional marker on step rows', () => {
    const frame = { selectors: [{ strategy: 'id' as const, value: 'address-frame', stability: 'stable' as const }] };
    const p = renderPanel(
      baseState(withFlows([setup([step('fill', { value: '{category}', window: 'popup' }), step('press', { value: 'Enter', optional: true, target: { ...accept, frame } })])])),
    );
    expect(p.q('step-value-text')!.textContent).toBe('{category}');
    expect(p.qa('step-window-badge')).toHaveLength(1);
    expect(p.qa('frame-badge')).toHaveLength(1);
    expect(p.qa('step-optional-marker')).toHaveLength(1);
  });

  it('edits a step: value with a variable chip, window, optional, and re-pick', () => {
    const p = renderPanel(baseState(withFlows([setup([step('fill', { value: 'mo' })])])));
    fireEvent.click(p.q('step-edit-toggle')!);
    expect(p.q('step-edit')).not.toBeNull();
    const value = p.q('step-value') as HTMLInputElement;
    fireEvent.change(value, { target: { value: 'mouse' } });
    fireEvent.blur(value);
    expect(p.sent.at(-1)).toEqual({ kind: 'draft.updateStep', flow: 0, index: 0, patch: { value: 'mouse' } });
    value.setSelectionRange(0, 5);
    fireEvent.click(p.q('step-var-category')!);
    expect(p.sent.at(-1)).toEqual({ kind: 'draft.updateStep', flow: 0, index: 0, patch: { value: '{category}' } });
    fireEvent.click(p.q('step-window-popup')!);
    expect(p.sent.at(-1)).toEqual({ kind: 'draft.updateStep', flow: 0, index: 0, patch: { window: 'popup' } });
    fireEvent.click(p.q('step-optional')!);
    expect(p.sent.at(-1)).toEqual({ kind: 'draft.updateStep', flow: 0, index: 0, patch: { optional: true } });
    fireEvent.click(p.q('step-pick-option')!);
    expect(p.sent.at(-1)).toEqual({ kind: 'draft.updateStep', flow: 0, index: 0, patch: { pickOption: true } });
    fireEvent.click(p.q('step-target-edit-repick')!);
    expect(p.sent.at(-1)).toEqual({ kind: 'target.edit.start', ref: { kind: 'step', flow: 0, index: 0 }, mode: 'pick' });

    const pOn = renderPanel(baseState(withFlows([setup([step('fill', { value: 'Lima', pickOption: true })])])));
    fireEvent.click(pOn.q('step-edit-toggle')!);
    fireEvent.click(pOn.q('step-pick-option')!);
    expect(pOn.sent.at(-1)).toEqual({ kind: 'draft.updateStep', flow: 0, index: 0, patch: { pickOption: false } });
  });

  it('shows download steps like click steps, with the file name as the editable value', () => {
    const p = renderPanel(baseState(withFlows([setup([step('download', { value: 'report.pdf' }), step('download', { target: undefined })])])));
    expect(p.qa('step').map((r) => r.dataset.kind)).toEqual(['download', 'download']);
    expect(p.qa('step-target').map((t) => tooltipOnHover(t))).toEqual(['button "Accept all"', 'next download']);
    expect(p.q('step-value-text')!.textContent).toBe('report.pdf');
    fireEvent.click(p.qa('step-edit-toggle')[0]!);
    const value = p.q('step-value') as HTMLInputElement;
    expect(value.placeholder).toContain('File name');
    fireEvent.change(value, { target: { value: '{category}.pdf' } });
    fireEvent.blur(value);
    expect(p.sent.at(-1)).toEqual({ kind: 'draft.updateStep', flow: 0, index: 0, patch: { value: '{category}.pdf' } });
    expect(p.q('step-var-category')).not.toBeNull();
    fireEvent.click(p.q('step-target-edit-repick')!);
    expect(p.sent.at(-1)).toEqual({ kind: 'target.edit.start', ref: { kind: 'step', flow: 0, index: 0 }, mode: 'pick' });
  });

  it('adds an agent step to a flow via one-click Agent button and adds any step kind via + Add step popover', () => {
    const p = renderPanel(baseState(withFlows([setup()])));
    fireEvent.click(p.q('flow-add-agent')!);
    expect(p.sent.at(-1)).toEqual({ kind: 'draft.addStep', step: { kind: 'agent' }, selection: null, flow: 0 });
    expect(p.store.get().ui.editingStep).toEqual({ flow: 0, index: 1 });

    fireEvent.click(p.q('flow-add-step')!);
    const menu = p.q('flow-add-step-menu')!;
    expect(menu).not.toBeNull();
    for (const kind of ['click', 'fill', 'press', 'wait', 'download', 'await-user', 'agent']) {
      expect(p.q(`flow-add-step-${kind}`)).not.toBeNull();
    }
    fireEvent.click(p.q('flow-add-step-wait')!);
    expect(p.q('flow-add-step-menu')).toBeNull();
    expect(p.sent.at(-1)).toEqual({ kind: 'draft.addStep', step: { kind: 'wait' }, selection: null, flow: 0 });
  });

  it('closes FlowMenu, FlowSwitcher, and + Add step popover on outside click and Escape', () => {
    const p = renderPanel(baseState(withFlows([setup(), loginWall])));
    // FlowMenu closes on outside mousedown
    fireEvent.click(p.qa('flow-menu-toggle')[0]!);
    expect(p.q('flow-menu')).not.toBeNull();
    fireEvent.mouseDown(document.body);
    expect(p.q('flow-menu')).toBeNull();

    // FlowSwitcher closes on outside mousedown
    fireEvent.click(p.q('flows-into')!);
    expect(p.q('flow-switcher')).not.toBeNull();
    fireEvent.mouseDown(document.body);
    expect(p.q('flow-switcher')).toBeNull();

    // + Add step popover closes on outside mousedown and Escape
    fireEvent.click(p.q('flow-add-step')!);
    expect(p.q('flow-add-step-menu')).not.toBeNull();
    fireEvent.mouseDown(document.body);
    expect(p.q('flow-add-step-menu')).toBeNull();

    fireEvent.click(p.q('flow-add-step')!);
    expect(p.q('flow-add-step-menu')).not.toBeNull();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(p.q('flow-add-step-menu')).toBeNull();
  });

  it('shows an agent step by its goal, hides the target editor, and edits goal, entry, turns, until, and save-as', () => {
    const agent = step('agent', { target: undefined, goal: 'Download the PDF\nof the report', until: 'download', count: null });
    const p = renderPanel(baseState(withFlows([setup([agent])])));
    expect(p.q('step-goal-text')!.textContent).toBe('Download the PDF');
    expect(p.q('step-target')).toBeNull();
    expect(p.q('step-agent-meta')!.textContent).toBe('until download · 20 turns');
    fireEvent.click(p.q('step-edit-toggle')!);
    expect(p.q('step-target-edit')).toBeNull();
    const goal = p.q('step-goal') as HTMLTextAreaElement;
    fireEvent.change(goal, { target: { value: 'Get the file for {category}' } });
    fireEvent.blur(goal);
    expect(p.sent.at(-1)).toEqual({ kind: 'draft.updateStep', flow: 0, index: 0, patch: { goal: 'Get the file for {category}' } });
    goal.setSelectionRange(0, 0);
    fireEvent.click(p.q('step-goal-var-category')!);
    expect(p.sent.at(-1)).toMatchObject({ patch: { goal: '{category}Get the file for {category}' } });
    const entry = p.q('step-llm') as HTMLInputElement;
    fireEvent.change(entry, { target: { value: 'smart' } });
    fireEvent.blur(entry);
    expect(p.sent.at(-1)).toEqual({ kind: 'draft.updateStep', flow: 0, index: 0, patch: { llm: 'smart' } });
    const turns = p.q('step-max-turns') as HTMLInputElement;
    fireEvent.change(turns, { target: { value: '8' } });
    fireEvent.blur(turns);
    expect(p.sent.at(-1)).toEqual({ kind: 'draft.updateStep', flow: 0, index: 0, patch: { maxTurns: 8 } });
    fireEvent.click(p.q('step-agent-until-done')!);
    expect(p.sent.at(-1)).toEqual({ kind: 'draft.updateStep', flow: 0, index: 0, patch: { until: null } });
    const saveAs = p.q('step-value') as HTMLInputElement;
    fireEvent.change(saveAs, { target: { value: '{category}.pdf' } });
    fireEvent.blur(saveAs);
    expect(p.sent.at(-1)).toEqual({ kind: 'draft.updateStep', flow: 0, index: 0, patch: { value: '{category}.pdf' } });
  });

  it('shows a hint on every agent field, and none on a click step', () => {
    const agent = step('agent', { target: undefined, goal: 'x', until: 'download', count: null });
    const p = renderPanel(baseState(withFlows([setup([agent])])));
    fireEvent.click(p.q('step-edit-toggle')!);
    const hints: Record<string, string> = { goal: 'secret variables stay placeholders', entry: 'Name of an entry under llms', turns: 'max-turns', until: 'cannot be checked', value: 'File name for the saved download', window: 'Which tab', optional: 'missing-required', scope: 'start page', submit: 'submit a form or press Pay' };
    for (const [name, text] of Object.entries(hints)) {
      const hint = p.q(`step-hint-${name}`)!;
      expect(hint.getAttribute('aria-label'), name).toContain(text);
      expect(hint.getAttribute('title')).toBeNull();
      fireEvent.focus(hint);
      expect(document.body.querySelector('[data-ws="tooltip"]')?.textContent).toBe(hint.getAttribute('aria-label'));
      fireEvent.blur(hint);
      expect(hint.tabIndex).toBe(0);
    }
    expect(p.q('step-max-turns')!.parentElement!.textContent).toContain('at most · 1 request each');
    cleanup();
    const q = renderPanel(baseState(withFlows([setup([step('click')])])));
    fireEvent.click(q.q('step-edit-toggle')!);
    expect(q.container.querySelectorAll('.ws-hint')).toHaveLength(0);
  });

  it('marks until done as not checked, and offers scope page or site', () => {
    const agent = step('agent', { target: undefined, goal: 'x', count: null });
    const p = renderPanel(baseState(withFlows([setup([agent])], { url: 'https://shop.test/contact' })));
    fireEvent.click(p.q('step-edit-toggle')!);
    expect(p.q('step-agent-until')!.parentElement!.textContent).toContain('succeeds when the model says it is done (not checked)');
    expect(p.q('step-agent-scope-page')!.getAttribute('aria-pressed')).toBe('true');
    expect(p.q('step-agent-scope-text')!.textContent).toBe('stays on this page');
    fireEvent.click(p.q('step-agent-scope-site')!);
    expect(p.sent.at(-1)).toEqual({ kind: 'draft.updateStep', flow: 0, index: 0, patch: { scope: 'site' } });
    cleanup();
    const site = renderPanel(baseState(withFlows([setup([{ ...agent, scope: 'site' }])], { url: 'https://shop.test/contact' })));
    fireEvent.click(site.q('step-edit-toggle')!);
    expect(site.q('step-agent-scope-site')!.getAttribute('aria-pressed')).toBe('true');
    expect(site.q('step-agent-scope-text')!.textContent).toBe('may move within https://shop.test');
    fireEvent.click(site.q('step-agent-scope-page')!);
    expect(site.sent.at(-1)).toEqual({ kind: 'draft.updateStep', flow: 0, index: 0, patch: { scope: 'page' } });
  });

  it('shows the target editor for until appears and disappears only, and keeps the value row for download', () => {
    const agent = step('agent', { target: undefined, goal: 'Send the contact form', count: null });
    const p = renderPanel(baseState(withFlows([setup([agent])])));
    fireEvent.click(p.q('step-edit-toggle')!);
    expect(p.q('step-agent-target')).toBeNull();
    expect(p.q('step-value')).toBeNull();
    for (const until of ['download', 'appears', 'disappears'] as const) {
      fireEvent.click(p.q(`step-agent-until-${until}`)!);
      expect(p.sent.at(-1)).toEqual({ kind: 'draft.updateStep', flow: 0, index: 0, patch: { until } });
    }
    fireEvent.click(p.q('step-agent-until-done')!);
    expect(p.sent.at(-1)).toEqual({ kind: 'draft.updateStep', flow: 0, index: 0, patch: { until: null } });
    cleanup();
    const appears = step('agent', { target: undefined, goal: 'Send the contact form', until: 'appears', count: null });
    const q = renderPanel(baseState(withFlows([setup([appears])])));
    expect(q.q('step-agent-meta')!.textContent).toBe('until appears · 20 turns');
    expect(q.q('step-error')!.textContent).toContain('needs a target for until appears');
    fireEvent.click(q.q('step-edit-toggle')!);
    expect(q.q('step-agent-until')!.parentElement!.textContent).toContain('succeeds when the target appears');
    expect(q.q('step-agent-target-chip')!.textContent).toBe('none yet');
    expect(q.q('step-value')).toBeNull();
    fireEvent.click(q.q('step-agent-target-type')!);
    expect(q.sent.at(-1)).toEqual({ kind: 'target.edit.start', ref: { kind: 'step', flow: 0, index: 0 }, mode: 'type' });
    expect(q.q('step-hint-target')!.getAttribute('aria-label')).toContain('the step succeeds when it appears (or disappears)');
  });

  it('says what until, target, and scope do in their hints', () => {
    const agent = step('agent', { target: undefined, goal: 'x', until: 'disappears', count: null });
    const p = renderPanel(baseState(withFlows([setup([agent])])));
    fireEvent.click(p.q('step-edit-toggle')!);
    const hint = (name: string) => p.q(`step-hint-${name}`)!.getAttribute('aria-label')!;
    expect(hint('until')).toContain('download, appears, and disappears are checked by the runner after every action');
    expect(hint('until')).toContain('cannot be checked');
    expect(hint('target')).toContain('after each action');
    expect(hint('scope')).toContain('page: the agent stays on its start page');
    expect(hint('scope')).toContain('may submit forms');
    expect(hint('scope')).toContain('popups are closed');
    expect(hint('submit')).toContain('pauses for you');
    expect(hint('submit')).toContain('allow goes ahead');
    expect(hint('submit')).toContain('stop ends the step there');
  });

  it('shows an info note while typing a secret variable into the goal, without blocking the save', () => {
    const agent = step('agent', { target: undefined, goal: 'x', count: null });
    const p = renderPanel(baseState(withFlows([setup([agent])], { vars: [{ name: 'password', value: '', secret: true }, { name: 'year', value: '2024' }] })));
    fireEvent.click(p.q('step-edit-toggle')!);
    const goal = p.q('step-goal') as HTMLTextAreaElement;
    expect(p.q('step-goal-secret-note')).toBeNull();
    fireEvent.change(goal, { target: { value: 'Download the report for {year}' } });
    expect(p.q('step-goal-secret-note')).toBeNull();
    fireEvent.change(goal, { target: { value: 'Log in with {password}' } });
    expect(p.q('step-goal-secret-note')!.textContent).toBe('{password} is secret: the model sees only the placeholder and the runner types the value.');
    expect(p.q('step-goal-secret-note')!.className).toBe('ws-meta');
    fireEvent.blur(goal);
    expect(p.sent.at(-1)).toEqual({ kind: 'draft.updateStep', flow: 0, index: 0, patch: { goal: 'Log in with {password}' } });
  });

  it('changes the submit policy with segmented control and displays inline text', () => {
    const agent = step('agent', { target: undefined, goal: 'x', count: null });
    const p = renderPanel(baseState(withFlows([setup([agent])])));
    fireEvent.click(p.q('step-edit-toggle')!);
    expect(p.q('step-agent-submit')).not.toBeNull();
    expect(p.q('step-agent-submit-text')!.textContent).toBe('pauses for you before a submit');
    fireEvent.click(p.q('step-agent-submit-allow')!);
    expect(p.sent.at(-1)).toEqual({ kind: 'draft.updateStep', flow: 0, index: 0, patch: { submit: 'allow' } });
    fireEvent.click(p.q('step-agent-submit-stop')!);
    expect(p.sent.at(-1)).toEqual({ kind: 'draft.updateStep', flow: 0, index: 0, patch: { submit: 'stop' } });
  });

  it('shows the inline error of an agent step with an empty goal', () => {
    const agent = step('agent', { target: undefined, goal: '', count: null });
    const p = renderPanel(baseState(withFlows([setup([agent])])));
    expect(p.q('step-goal-text')!.textContent).toBe('no goal yet');
    expect(p.q('step-error')!.textContent).toContain('needs a goal');
  });

  it('turns a literal fill value into a variable', async () => {
    const p = renderPanel(baseState(withFlows([setup([step('fill', { value: 'Example GmbH', label: 'company' })])])));
    fireEvent.click(p.q('step-edit-toggle')!);
    fireEvent.click(p.q('step-make-variable')!);
    await Promise.resolve();
    await Promise.resolve();
    expect(p.sent.slice(-2)).toEqual([
      { kind: 'draft.updateStep', flow: 0, index: 0, patch: { value: '{company}' } },
      { kind: 'draft.setVar', name: 'company', value: 'Example GmbH' },
    ]);
  });

  it('edits an await-user step: label, until, and a timeout override shown as the guard budget by default', () => {
    const p = renderPanel(baseState(withFlows([setup([step('await-user', { until: 'disappears' })])])));
    expect(p.q('step-until')!.textContent).toContain('until disappears');
    fireEvent.click(p.q('step-edit-toggle')!);
    expect(p.q('step-timeout-budget')!.textContent).toBe('guard budget · 10m');
    const label = p.q('step-label') as HTMLInputElement;
    fireEvent.change(label, { target: { value: 'Log in to the portal' } });
    fireEvent.blur(label);
    expect(p.sent.at(-1)).toEqual({ kind: 'draft.updateStep', flow: 0, index: 0, patch: { label: 'Log in to the portal' } });
    fireEvent.click(p.q('step-until-appears')!);
    expect(p.sent.at(-1)).toEqual({ kind: 'draft.updateStep', flow: 0, index: 0, patch: { until: 'appears' } });
    fireEvent.click(p.q('step-timeout-override')!);
    const timeout = p.q('step-timeout') as HTMLInputElement;
    fireEvent.change(timeout, { target: { value: '90' } });
    fireEvent.blur(timeout);
    expect(p.sent.at(-1)).toEqual({ kind: 'draft.updateStep', flow: 0, index: 0, patch: { timeoutMs: 90_000 } });
    // await-user also exposes the optional toggle
    fireEvent.click(p.q('step-optional')!);
    expect(p.sent.at(-1)).toEqual({ kind: 'draft.updateStep', flow: 0, index: 0, patch: { optional: true } });
  });

  it('shows universal timeout override (hidden on fixed-ms wait) and collapsed timeout badge', () => {
    const p = renderPanel(
      baseState(
        withFlows([
          setup([
            step('click', { timeoutMs: 3000 }),
            step('wait', { target: undefined, value: '1000', count: null }),
            step('await-user', { until: 'disappears', timeoutMs: 120_000 }),
          ]),
        ]),
      ),
    );
    expect(p.qa('step-timeout-badge').map((el) => el.textContent)).toEqual(['3s', '120s']);
    // click step has timeout override input when expanded
    fireEvent.click(p.qa('step-edit-toggle')[0]!);
    expect((p.q('step-timeout') as HTMLInputElement).value).toBe('3');
    fireEvent.click(p.q('step-timeout-clear')!);
    expect(p.sent.at(-1)).toEqual({ kind: 'draft.updateStep', flow: 0, index: 0, patch: { timeoutMs: null } });
    // fixed-ms wait hides timeout override
    fireEvent.click(p.qa('step-edit-toggle')[1]!);
    expect(p.q('step-timeout-budget')).toBeNull();
    expect(p.q('step-timeout')).toBeNull();
    expect(p.q('step-optional')).not.toBeNull();

    // standard step without timeoutMs shows inline default duration `run timeout · 30s`,
    // and clicking Override immediately commits the default 5s override without needing input blur
    const std = renderPanel(baseState(withFlows([setup([step('wait', { until: 'disappears' })])])));
    fireEvent.click(std.q('step-edit-toggle')!);
    expect(std.q('step-timeout-budget')!.textContent).toBe('run timeout · 30s');
    fireEvent.click(std.q('step-timeout-override')!);
    expect(std.sent.at(-1)).toEqual({ kind: 'draft.updateStep', flow: 0, index: 0, patch: { timeoutMs: 5000 } });
  });

  it('renders single-line collapsed summaries for all 5 wait modes and edits modes via wait-for Dropdown', () => {
    const p = renderPanel(
      baseState(
        withFlows([
          setup([
            step('wait', { target: undefined, value: '1000', count: null }),
            step('wait', { until: 'appears' }),
            step('wait', { until: 'disappears' }),
            step('wait', { target: undefined, until: 'networkidle', count: null }),
            step('wait', { target: undefined, until: 'response', value: '/api/search', count: null }),
          ]),
        ]),
      ),
    );
    const summaries = p.qa('step-wait-summary').map((el) => el.textContent);
    expect(summaries[0]).toBe('1000ms');
    expect(summaries[1]).toContain('appears');
    expect(summaries[2]).toContain('disappears');
    expect(summaries[3]).toContain('networkidle');
    expect(summaries[4]).toContain('response');
    expect(summaries[4]).toContain('/api/search');

    // Open delay wait and switch to networkidle via Dropdown
    fireEvent.click(p.qa('step-edit-toggle')[0]!);
    fireEvent.click(p.q('step-wait-mode')!);
    const netOption = Array.from(document.querySelectorAll<HTMLElement>('[data-ws="step-wait-mode-option"]')).find((el) => el.dataset.value === 'networkidle')!;
    fireEvent.click(netOption);
    expect(p.sent.at(-1)).toEqual({ kind: 'draft.updateStep', flow: 0, index: 0, patch: { until: 'networkidle' } });

    // Open response wait and enter invalid regex
    fireEvent.click(p.qa('step-edit-toggle')[4]!);
    const pattern = p.q('step-wait-pattern') as HTMLInputElement;
    fireEvent.change(pattern, { target: { value: '[unclosed' } });
    expect(p.q('step-wait-pattern-error')).not.toBeNull();
    fireEvent.change(pattern, { target: { value: '/api/v2' } });
    expect(p.q('step-wait-pattern-error')).toBeNull();
    fireEvent.blur(pattern);
    expect(p.sent.at(-1)).toEqual({ kind: 'draft.updateStep', flow: 0, index: 4, patch: { value: '/api/v2' } });
  });

  it('renders inline loading-state SuggestionCard anchored after the triggering step with Accept and Dismiss', () => {
    const sug = {
      flow: 0,
      afterStepIndex: 0,
      selectors: [{ strategy: 'css' as const, value: '.search-spinner', stability: 'medium' as const }],
      fingerprint: { tag: 'div', textSample: '', attrs: { class: 'search-spinner' }, ancestors: ['body'], bbox: { x: 0, y: 0, w: 24, h: 24 } },
      durationMs: 320,
    };
    const p = renderPanel({ ...baseState(withFlows([setup([step('click'), step('press', { value: 'Enter' })])])), loadingSuggestion: sug });
    const card = p.q('flow-loading-suggestion')!;
    expect(card).not.toBeNull();
    expect(p.q('flow-loading-duration')!.textContent).toBe('0.3s');
    expect(card.textContent).toContain('.search-spinner');
    expect(card.textContent).toContain('disappeared');
    fireEvent.click(p.q('flow-loading-accept')!);
    expect(p.sent.at(-1)).toEqual({ kind: 'draft.acceptLoadingSuggestion' });
    fireEvent.click(p.q('flow-loading-dismiss')!);
    expect(p.sent.at(-1)).toEqual({ kind: 'draft.dismissLoadingSuggestion' });
  });

  it('replays and removes a step, and replays a flow', () => {
    const p = renderPanel(baseState(withFlows([setup([step('click'), step('click')])])));
    fireEvent.click(p.qa('step-replay')[1]!);
    expect(p.sent.at(-1)).toEqual({ kind: 'draft.replayStep', flow: 0, index: 1 });
    fireEvent.click(p.qa('step-remove')[0]!);
    expect(p.sent.at(-1)).toEqual({ kind: 'draft.removeStep', flow: 0, index: 0 });
    fireEvent.click(p.q('flow-replay')!);
    expect(p.sent.at(-1)).toEqual({ kind: 'draft.replayFlow', index: 0 });
  });

  it('reorders steps by Alt+Up on the focused step', () => {
    const p = renderPanel(baseState(withFlows([setup([step('click'), step('press', { value: 'Enter' })])])));
    fireEvent.click(p.qa('step')[1]!);
    expect(p.store.get().ui.focusedStep).toEqual({ flow: 0, index: 1 });
    expect(handleKey({ key: 'ArrowUp', altKey: true, ctrlKey: false, metaKey: false, shiftKey: false }, null, p.store.get(), p.actions)).toBe(true);
    expect(p.sent.at(-1)).toEqual({ kind: 'draft.moveStep', flow: 0, from: 1, to: 0 });
  });

  it('opens the flow menu: rename, make reactive, duplicate, retries and recover, delete', () => {
    const p = renderPanel(baseState(withFlows([setup(), loginWall])));
    fireEvent.click(p.qa('flow-menu-toggle')[1]!);
    expect(p.q('flow-retries')!.textContent).toBe('2');
    fireEvent.click(p.q('flow-menu-retries')!.querySelector('[aria-label="More retries"]')!);
    expect(p.sent.at(-1)).toEqual({ kind: 'draft.updateFlow', index: 1, patch: { maxRetries: 3 } });
    fireEvent.click(p.q('flow-recover')!);
    expect(p.sent.at(-1)).toEqual({ kind: 'draft.updateFlow', index: 1, patch: { recover: true } });
    fireEvent.click(p.q('flow-menu-reusable')!);
    expect(p.sent.at(-1)).toEqual({ kind: 'draft.updateFlow', index: 1, patch: { trigger: null } });
    fireEvent.click(p.qa('flow-menu-toggle')[0]!);
    expect(p.q('flow-menu-retries')).toBeNull();
    fireEvent.click(p.q('flow-menu-duplicate')!);
    expect(p.sent.at(-1)).toEqual({ kind: 'draft.duplicateFlow', index: 0 });
    fireEvent.click(p.qa('flow-menu-toggle')[0]!);
    fireEvent.click(p.q('flow-menu-reactive')!);
    expect(p.sent.at(-1)).toEqual({ kind: 'draft.pickTrigger', index: 0 });
    expect(p.q('trigger-editor')!.textContent).toContain('before each step, before extraction, and every second while waiting');
    fireEvent.click(p.qa('flow-menu-toggle')[0]!);
    fireEvent.click(p.q('flow-menu-delete')!);
    expect(p.sent.at(-1)).toEqual({ kind: 'draft.removeFlow', index: 0 });
  });

  it('renames a flow inline', () => {
    const p = renderPanel(baseState(withFlows([setup()])));
    fireEvent.click(p.q('flow-menu-toggle')!);
    fireEvent.click(p.q('flow-menu-rename')!);
    const input = p.q('flow-rename') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'consent' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(p.sent.at(-1)).toEqual({ kind: 'draft.updateFlow', index: 0, patch: { name: 'consent' } });
  });

  it('labels the switcher groups, omitting an empty one', () => {
    const p = renderPanel(baseState(withFlows([setup(), loginWall])), { switcher: true });
    const menu = p.q('flow-switcher')!;
    const order = [...menu.querySelectorAll('[data-ws="flow-switcher-group"], [data-ws="flow-switcher-item"]')].map((e) => (e as HTMLElement).dataset.name ?? e.textContent);
    expect(order).toEqual(['reusable', 'setup', 'reactive', 'login-wall']);
    p.unmount();
    const q = renderPanel(baseState(withFlows([setup()])), { switcher: true });
    expect(q.qa('flow-switcher-group').map((g) => g.textContent)).toEqual(['reusable']);
  });

  it('switches the active flow with Alt+F and a digit, and creates one from the switcher', () => {
    const p = renderPanel(baseState(withFlows([setup(), { name: 'search', steps: [step('click')] }, loginWall])));
    const key = (k: string, alt = false) => {
      let ran = false;
      act(() => void (ran = handleKey({ key: k, altKey: alt, ctrlKey: false, metaKey: false, shiftKey: false }, null, p.store.get(), p.actions)));
      return ran;
    };
    expect(key('f', true)).toBe(true);
    expect(p.qa('flow-switcher-item').map((i) => i.dataset.name)).toEqual(['setup', 'search', 'login-wall']);
    expect(p.qa('flow-switcher-group').map((g) => g.textContent)).toEqual(['reusable', 'reactive']);
    expect(key('2')).toBe(true);
    expect(p.sent.at(-1)).toEqual({ kind: 'draft.selectRecordingTarget', target: 1 });
    expect(p.q('flow-switcher')).toBeNull();
    key('f', true);
    expect(key('0')).toBe(true);
    expect(p.sent.at(-1)).toEqual({ kind: 'draft.selectRecordingTarget', target: 'main' });
    key('f', true);
    fireEvent.click(p.q('flow-switcher-new')!);
    expect(p.sent.at(-1)).toEqual({ kind: 'draft.addFlow' });
  });

  it('adds a flow, and activates a flow from its dot', () => {
    const p = renderPanel(baseState(withFlows([setup(), loginWall])));
    fireEvent.click(p.q('flows-add')!);
    expect(p.sent.at(-1)).toEqual({ kind: 'draft.addFlow' });
    fireEvent.click(p.qa('flow-activate')[1]!);
    expect(p.sent.at(-1)).toEqual({ kind: 'draft.selectFlow', index: 1 });
  });

  it('describes targets for the step list', () => {
    expect(targetSummary(step('click'))).toBe('button "Accept all"');
    expect(targetSummary({ kind: 'press', target: undefined })).toBe('focused element');
  });

  it('records a picked form field as a fill with its value, anything else as a click', () => {
    expect(recordAsStep('input', { type: 'text', value: 'mouse' })).toEqual({ kind: 'fill', value: 'mouse' });
    expect(recordAsStep('select', {})).toEqual({ kind: 'fill', value: '' });
    expect(recordAsStep('div', { contenteditable: 'true' })).toEqual({ kind: 'fill', value: '' });
    expect(recordAsStep('button', {})).toEqual({ kind: 'click' });
  });
});
