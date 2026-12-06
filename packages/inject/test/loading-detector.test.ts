// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { LoadingDetector, type LoadingDetection } from '../src/loading-detector';

afterEach(() => {
  document.body.innerHTML = '';
});

const tick = () => new Promise<void>((r) => setTimeout(r, 0));

describe('LoadingDetector', () => {
  it('captures a transient spinner on mount and emits when it unmounts within [50ms, 30s]', async () => {
    let clock = 1000;
    const detected: LoadingDetection[] = [];
    const detector = new LoadingDetector({ doc: document, win: window, now: () => clock, onDetected: (d) => detected.push(d) });
    detector.start();

    const spinner = document.createElement('div');
    spinner.className = 'search-spinner';
    spinner.setAttribute('role', 'progressbar');
    document.body.appendChild(spinner);
    await tick();

    clock = 1350;
    spinner.remove();
    await tick();

    expect(detected).toHaveLength(1);
    expect(detected[0]!.durationMs).toBe(350);
    expect(detected[0]!.selectors.length).toBeGreaterThan(0);
    expect(detected[0]!.fingerprint.tag).toBe('div');
    detector.stop();
  });

  it('detects CSS-hidden spinners (display: none) and aria-busy toggles', async () => {
    let clock = 2000;
    const detected: LoadingDetection[] = [];
    const detector = new LoadingDetector({ doc: document, win: window, now: () => clock, onDetected: (d) => detected.push(d) });
    detector.start();

    const panel = document.createElement('section');
    panel.id = 'results-pane';
    document.body.appendChild(panel);
    await tick();

    panel.setAttribute('aria-busy', 'true');
    await tick();

    clock = 2400;
    panel.setAttribute('aria-busy', 'false');
    await tick();

    expect(detected).toHaveLength(1);
    expect(detected[0]!.durationMs).toBe(400);
    expect(detected[0]!.selectors[0]!.value).toBe('results-pane');

    // Now test display: none toggle
    const overlay = document.createElement('div');
    overlay.className = 'loading-overlay';
    document.body.appendChild(overlay);
    await tick();

    clock = 2600;
    overlay.style.display = 'none';
    await tick();

    expect(detected).toHaveLength(2);
    expect(detected[1]!.durationMs).toBe(200);
    detector.stop();
  });

  it('deduplicates simultaneous skeleton elements sharing the same primary selector', async () => {
    let clock = 5000;
    const detected: LoadingDetection[] = [];
    const detector = new LoadingDetector({ doc: document, win: window, now: () => clock, onDetected: (d) => detected.push(d) });
    detector.start();

    const rows = [0, 1, 2].map(() => {
      const el = document.createElement('div');
      el.className = 'skeleton-row';
      document.body.appendChild(el);
      return el;
    });
    await tick();

    clock = 5250;
    rows[0]!.remove();
    rows[1]!.remove();
    await tick();
    // Still one skeleton visible
    expect(detected).toHaveLength(0);

    clock = 5300;
    rows[2]!.remove();
    await tick();
    expect(detected).toHaveLength(1);
    expect(detected[0]!.durationMs).toBe(300);
    detector.stop();
  });

  it('ignores flashes shorter than 50ms and elements longer than 30s', async () => {
    let clock = 1000;
    const detected: LoadingDetection[] = [];
    const detector = new LoadingDetector({ doc: document, win: window, now: () => clock, onDetected: (d) => detected.push(d) });
    detector.start();

    const flash = document.createElement('div');
    flash.className = 'spinner';
    document.body.appendChild(flash);
    await tick();
    clock = 1020;
    flash.remove();
    await tick();
    expect(detected).toHaveLength(0);

    const permanent = document.createElement('div');
    permanent.className = 'loading-banner';
    document.body.appendChild(permanent);
    await tick();
    clock = 40_000;
    permanent.remove();
    await tick();
    expect(detected).toHaveLength(0);
    detector.stop();
  });
});
