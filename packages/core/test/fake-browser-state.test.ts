import { describe, expect, it } from 'vitest';
import { FakeBrowser } from '../src/testing/fake-browser';
import { h } from '../src/testing/dom';

const css = (value: string) => ({ strategy: 'css' as const, value, stability: 'stable' as const });

describe('FakeSession isEnabled and matches', () => {
  it('checks disabled attribute, aria-disabled, disabled fieldset, and CSS matches', async () => {
    const dom = h(
      'html',
      {},
      h(
        'body',
        {},
        h('button', { id: 'ok', class: 'sku active' }, 'Blue'),
        h('button', { id: 'sold', class: 'sku sold-out', disabled: '' }, 'Red'),
        h('button', { id: 'aria-off', class: 'sku', 'aria-disabled': 'true' }, 'Green'),
        h(
          'fieldset',
          { disabled: '' },
          h('legend', {}, h('button', { id: 'in-legend' }, 'Legend')),
          h('button', { id: 'in-fs' }, 'Inside'),
        ),
      ),
    );
    const browser = new FakeBrowser({ 'https://example.com/': { dom } });
    const session = await browser.open('/profile');
    await session.goto('https://example.com/', { timeoutMs: 1000 });

    const [ok] = await session.resolve(css('#ok'));
    const [sold] = await session.resolve(css('#sold'));
    const [ariaOff] = await session.resolve(css('#aria-off'));
    const [inLegend] = await session.resolve(css('#in-legend'));
    const [inFs] = await session.resolve(css('#in-fs'));

    expect(await session.isEnabled(ok!)).toBe(true);
    expect(await session.isEnabled(sold!)).toBe(false);
    expect(await session.isEnabled(ariaOff!)).toBe(false);
    expect(await session.isEnabled(inLegend!)).toBe(true);
    expect(await session.isEnabled(inFs!)).toBe(false);

    expect(await session.matches(ok!, '.sku.active')).toBe(true);
    expect(await session.matches(ok!, '.sold-out')).toBe(false);
    expect(await session.matches(sold!, 'button.sold-out[disabled]')).toBe(true);

    await session.close();
  });
});
