// @vitest-environment jsdom
import { cleanup, fireEvent } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { RunProgress, TestResults } from '@webscoop/core/page';
import { baseState, renderPanel } from './panel';

afterEach(cleanup);

const sampleResults: TestResults = {
  tables: [
    {
      name: 'results',
      rows: [{ region: 'NA', revenue: '$100' }],
      rowCount: 1,
      dropped: { count: 0, fields: [] },
      fields: [{ name: 'region', status: 'ok' }, { name: 'revenue', status: 'ok' }],
    },
  ],
  captures: [],
  durationMs: 1200,
  warnings: [],
};

describe('Unified bottom drawer (Sections P1–P4)', () => {
  it('P1: opens immediately with Extracting… and shimmer skeleton on Quick extract loading', () => {
    const view = renderPanel(baseState(), { drawerOpen: true, testLoading: true, runProgress: null });
    const drawer = view.container.querySelector('#ws-drawer')!;
    expect(drawer.textContent).toContain('Extracting…');
    expect(drawer.textContent).toContain('Quick extract · current page');
    expect(drawer.querySelector('[data-ws="results-loading"]')).not.toBeNull();
    fireEvent.click(drawer.querySelector('[data-ws="results-close"]')!);
    expect(view.store.get().ui.drawerOpen).toBe(false);
  });

  it('P2: streams Full test run navigate/flow/agent turns, Thinking…, and dispatches run.stop', () => {
    const progress: RunProgress = {
      id: '1',
      kind: 'full',
      status: 'running',
      startedAt: Date.now() - 1000,
      stepIndex: 2,
      stepTotal: 3,
      entries: [
        { kind: 'navigate', url: 'https://portal.test/reports', status: 'ok', durationMs: 300 },
        { kind: 'flow-step', flow: 'setup', index: 0, stepKind: 'click', summary: 'click #nav', status: 'ok', durationMs: 120 },
        { kind: 'page', page: 2, paginationKind: 'scroll', rows: 14, status: 'ok', durationMs: 420 },
        {
          kind: 'agent-step',
          flow: 'setup',
          index: 1,
          goal: 'Filter monthly report',
          maxTurns: 10,
          active: true,
          status: 'running',
          turns: [{ turn: 1, action: 'click', target: 'button#monthly', reason: 'Open monthly', result: 'ok', submit: 'asked' }],
        },
      ],
    };
    const view = renderPanel(baseState(), { drawerOpen: true, testLoading: true, runProgress: progress });
    const drawer = view.container.querySelector('#ws-drawer')!;
    expect(drawer.textContent).toContain('Running');
    expect(drawer.textContent).toContain('Step 2/3 · Turn 1/10');
    expect(drawer.querySelector('[data-ws="results-log-entry-navigate"]')).not.toBeNull();
    expect(drawer.querySelector('[data-ws="results-log-entry-page"]')).not.toBeNull();
    expect(drawer.querySelector('[data-ws="results-log-entry-page"]')!.textContent).toContain('page 2 · scroll · 14 rows');
    expect(drawer.querySelector('[data-ws="results-log-entry-flow"]')).not.toBeNull();
    expect(drawer.querySelector('[data-ws="results-log-entry-agent"]')).not.toBeNull();
    expect(drawer.querySelector('[data-ws="results-log-thinking"]')).not.toBeNull();
    expect(drawer.textContent).toContain('asked · allowed');

    fireEvent.click(drawer.querySelector('[data-ws="results-stop"]')!);
    expect(view.sent).toContainEqual({ kind: 'run.stop' });
  });

  it('P2b: highlights an in-flight flow step with pulsing running pill and live duration, then flips in place on failure', () => {
    const runningProgress: RunProgress = {
      id: '1b',
      kind: 'full',
      status: 'running',
      startedAt: Date.now() - 8400,
      stepIndex: 3,
      entries: [
        { kind: 'navigate', url: 'https://tienda.example.test/item/MLB-491820', status: 'ok', durationMs: 4700 },
        { kind: 'flow-step', flow: 'setup', index: 0, stepKind: 'click', summary: 'click .promo-close', status: 'skipped', durationMs: 2000 },
        {
          kind: 'flow-step',
          flow: 'setup',
          index: 1,
          stepKind: 'click',
          summary: 'click //div[@id="nav-specification"]/button',
          status: 'running',
          startedAt: Date.now() - 1400,
        },
      ],
    };
    const view = renderPanel(baseState(), { drawerOpen: true, testLoading: true, runProgress: runningProgress });
    const flowRows = view.container.querySelectorAll('[data-ws="results-log-entry-flow"]');
    expect(flowRows).toHaveLength(2);
    expect(flowRows[0]!.classList.contains('ws-log-row-running')).toBe(false);
    expect(flowRows[0]!.querySelector('[data-ws="results-log-pill-skipped"]')?.classList.contains('ws-log-pill-muted')).toBe(true);
    expect(flowRows[0]!.querySelector('.ws-log-dur')!.textContent).toBe('2.0s');

    const activeRow = flowRows[1]!;
    expect(activeRow.classList.contains('ws-log-row-running')).toBe(true);
    expect(activeRow.querySelector('[data-ws="results-log-pill-running"] .ws-pulse')).not.toBeNull();
    expect(activeRow.querySelector('.ws-log-dur')!.textContent).toMatch(/^\d+\.\ds$/);

    const failedProgress: RunProgress = {
      ...runningProgress,
      status: 'failed',
      durationMs: 11700,
      error: 'click timed out after 5.0s',
      entries: [
        runningProgress.entries[0]!,
        runningProgress.entries[1]!,
        {
          kind: 'flow-step',
          flow: 'setup',
          index: 1,
          stepKind: 'click',
          summary: 'click //div[@id="nav-specification"]/button',
          status: 'failed',
          durationMs: 5000,
          error: 'click timed out after 5.0s',
        },
      ],
    };
    const failedView = renderPanel(baseState(), { drawerOpen: true, testLoading: false, runProgress: failedProgress });
    const failedRow = failedView.container.querySelectorAll('[data-ws="results-log-entry-flow"]')[1]!;
    expect(failedRow.classList.contains('ws-log-row-running')).toBe(false);
    expect(failedRow.querySelector('[data-ws="results-log-pill-failed"]')?.classList.contains('ws-log-pill-danger')).toBe(true);
    expect(failedRow.querySelector('.ws-log-dur')!.textContent).toBe('5.0s');
    expect(failedView.container.querySelector('[data-ws="results-log-banner-failed"]')!.textContent).toContain('click timed out after 5.0s');
  });

  it('P3: renders agent replay Done, Stopped, and Failed outcome banners', () => {
    const baseAgent: RunProgress = {
      id: '2',
      kind: 'agent',
      status: 'done',
      startedAt: 1000,
      durationMs: 2400,
      summary: 'Completed in 1 turn.',
      entries: [
        {
          kind: 'agent-step',
          flow: 'setup',
          index: 0,
          goal: 'Reach results',
          maxTurns: 10,
          active: false,
          status: 'ok',
          turns: [{ turn: 1, action: 'done', reason: 'Visible', result: 'done' }],
        },
      ],
    };
    const doneView = renderPanel(baseState(), { drawerOpen: true, runProgress: baseAgent });
    expect(doneView.container.querySelector('[data-ws="results-log-banner-done"]')?.textContent).toContain('Completed in 1 turn.');
    cleanup();

    const stoppedView = renderPanel(baseState(), {
      drawerOpen: true,
      runProgress: { ...baseAgent, status: 'stopped', summary: 'Stopped by user at Turn 2/10' },
    });
    expect(stoppedView.container.querySelector('[data-ws="results-log-banner-stopped"]')?.textContent).toContain('Stopped by user at Turn 2/10');
    cleanup();

    const failedView = renderPanel(baseState(), {
      drawerOpen: true,
      runProgress: { ...baseAgent, status: 'failed', error: 'click timed out' },
    });
    expect(failedView.container.querySelector('[data-ws="results-log-banner-failed"]')?.textContent).toContain('click timed out');
  });

  it('P4: shows Log tab alongside result tables after Full test run and toggles Table/JSON', () => {
    const completedProgress: RunProgress = {
      id: '3',
      kind: 'full',
      status: 'done',
      startedAt: 1000,
      durationMs: 1200,
      entries: [{ kind: 'navigate', url: 'https://portal.test', status: 'ok', durationMs: 200 }],
    };
    const view = renderPanel({ ...baseState(), test: sampleResults, runProgress: completedProgress }, { drawerOpen: true, runProgress: completedProgress });
    const drawer = view.container.querySelector('#ws-drawer')!;
    expect(drawer.querySelector('[data-ws="results-table"]')).not.toBeNull();
    const logTab = drawer.querySelector('[data-ws="results-tab-log"]')!;
    expect(logTab.textContent).toContain('Log · 1');

    fireEvent.click(logTab);
    expect(drawer.querySelector('[data-ws="results-live-log"]')).not.toBeNull();
    expect(drawer.querySelector('[data-ws="results-view-json"]')).toBeNull();

    fireEvent.click(drawer.querySelector('[data-ws="results-tab"][data-table="results"]')!);
    fireEvent.click(drawer.querySelector('[data-ws="results-view-json"]')!);
    expect(drawer.querySelector('[data-ws="results-json"]')?.textContent).toContain('"region": "NA"');
  });
});
