// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Store, type Actions } from '../src/store';
import { RecorderProvider } from '../src/ui/context';
import { Tooltip } from '../src/ui/tooltip';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function wrap(ui: React.ReactElement, drawerHost: Element | null = null) {
  const store = new Store();
  const actions: Actions = {
    send: async () => {},
    startPicking: () => {},
    cancelPicking: () => {},
    startBrowsing: () => {},
    stopBrowsing: () => {},
    selectPath: () => {},
    setUi: () => {},
    toast: () => {},
    dismissToast: () => {},
  };
  return render(
    <RecorderProvider store={store} actions={actions} drawerHost={drawerHost}>
      {ui}
    </RecorderProvider>,
  );
}

describe('Portal <Tooltip> component (Sections R1–R2)', () => {
  it('opens on hover after delay and closes immediately on mouseleave', () => {
    vi.useFakeTimers();
    const portalHost = document.createElement('div');
    document.body.appendChild(portalHost);
    const view = wrap(
      <Tooltip content="Pick element" kbd="P" delay={200}>
        <button type="button">Pick</button>
      </Tooltip>,
      portalHost,
    );
    const btn = view.container.querySelector('button')!;
    expect(btn.getAttribute('title')).toBeNull();

    fireEvent.mouseEnter(btn);
    expect(portalHost.querySelector('[data-ws="tooltip"]')).toBeNull();

    act(() => {
      vi.advanceTimersByTime(200);
    });
    const tip = portalHost.querySelector('[data-ws="tooltip"]')!;
    expect(tip).not.toBeNull();
    expect(tip.textContent).toContain('Pick element');
    expect(tip.textContent).toContain('P');

    fireEvent.mouseLeave(btn);
    expect(portalHost.querySelector('[data-ws="tooltip"]')).toBeNull();
    portalHost.remove();
  });

  it('opens immediately on focus, flips below when near top, and clamps horizontally by 8px', () => {
    const portalHost = document.createElement('div');
    document.body.appendChild(portalHost);
    Object.defineProperty(window, 'innerWidth', { value: 400, configurable: true });
    const view = wrap(
      <Tooltip content="Clamped tooltip" tone="danger" mono>
        <button type="button">Trigger</button>
      </Tooltip>,
      portalHost,
    );
    const btn = view.container.querySelector('button')!;
    btn.getBoundingClientRect = () => ({ left: 2, top: 2, right: 42, bottom: 22, width: 40, height: 20, x: 2, y: 2, toJSON: () => {} });

    fireEvent.focus(btn);
    const tip = portalHost.querySelector('[data-ws="tooltip"]') as HTMLElement;
    expect(tip).not.toBeNull();
    expect(tip.dataset.side).toBe('bottom');
    expect(tip.dataset.tone).toBe('danger');
    expect(tip.className).toContain('ws-tooltip-mono');
    expect(Number.parseFloat(tip.style.left)).toBeGreaterThanOrEqual(8);

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(portalHost.querySelector('[data-ws="tooltip"]')).toBeNull();
    portalHost.remove();
  });

  it('closes on scroll and blurs cleanly', () => {
    const view = wrap(
      <Tooltip content="Help text">
        <button type="button">?</button>
      </Tooltip>,
    );
    const btn = view.container.querySelector('button')!;
    fireEvent.focus(btn);
    expect(document.body.querySelector('[data-ws="tooltip"]')).not.toBeNull();

    fireEvent.scroll(window);
    expect(document.body.querySelector('[data-ws="tooltip"]')).toBeNull();

    fireEvent.focus(btn);
    expect(document.body.querySelector('[data-ws="tooltip"]')).not.toBeNull();
    fireEvent.blur(btn);
    expect(document.body.querySelector('[data-ws="tooltip"]')).toBeNull();
  });
});
