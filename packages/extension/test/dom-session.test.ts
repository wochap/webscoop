import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';
import { buildOutline, estimateTokens } from '@webscoop/core';
import type { ExtensionResolvedRef, SerializedElement } from '@webscoop/core/page';
import { ContentDomSession, OriginError, ScopeError } from '../src/dom-session';

const ORIGIN = 'https://portal.example.test';
const URL_STR = `${ORIGIN}/orders`;

function createDom(html: string) {
  const dom = new JSDOM(html, { url: URL_STR });
  return {
    dom,
    doc: dom.window.document,
    session: new ContentDomSession(
      dom.window.document,
      () => dom.window.location.origin,
      () => dom.window.location.href,
    ),
  };
}

describe('ContentDomSession scope pruning and DOM execution', () => {
  it('whitelist hides outside DOM from snapshot/outline and blocks outside clicks & html', async () => {
    const { doc, session } = createDom(`<!doctype html>
      <html>
        <head><title>Orders</title></head>
        <body>
          <header id="account-bar">
            <span>Secret Balance $9999</span>
            <a href="/logout" id="logout-link">Sign Out</a>
          </header>
          <main>
            <table id="orders-table">
              <tr><td>Order #1042</td><td><button id="view-btn">View</button></td></tr>
            </table>
          </main>
        </body>
      </html>`);

    const scope = { kind: 'whitelist' as const, selectors: ['#orders-table'] };
    const tree = (await session.execute({
      method: 'snapshot',
      scope,
      boundOrigin: ORIGIN,
    })) as SerializedElement;

    const outline = buildOutline(tree, 8000, estimateTokens);
    expect(outline.text).toContain('Order #1042');
    expect(outline.text).toContain('View');
    expect(outline.text).not.toContain('Secret Balance');
    expect(outline.text).not.toContain('Sign Out');

    // Out-of-scope selector fails with ScopeError.
    await expect(
      session.execute({
        method: 'resolve',
        scope,
        boundOrigin: ORIGIN,
        candidate: { strategy: 'css', value: 'header#account-bar a', stability: 'stable' },
      }),
    ).rejects.toThrow(ScopeError);

    // In-scope button resolves and clicks cleanly.
    let clicked = false;
    doc.getElementById('view-btn')!.addEventListener('click', () => {
      clicked = true;
    });
    const refs = (await session.execute({
      method: 'resolve',
      scope,
      boundOrigin: ORIGIN,
      candidate: { strategy: 'css', value: '#view-btn', stability: 'stable' },
    })) as ExtensionResolvedRef[];
    expect(refs).toHaveLength(1);

    await session.execute({
      method: 'click',
      scope,
      boundOrigin: ORIGIN,
      domRefId: refs[0]!.domRefId,
    });
    expect(clicked).toBe(true);
  });

  it('blacklist prunes descendants from snapshot/outline, strips them from outer HTML, and blocks clicks', async () => {
    const { session } = createDom(`<!doctype html>
      <html>
        <body>
          <div id="app">
            <h1>Dashboard</h1>
            <aside class="dm-sidebar"><p>Private DM</p><button id="dm-btn">Reply</button></aside>
            <section>
              <span data-secret="true">API-KEY-12345</span>
              <p>Public Summary</p>
            </section>
          </div>
        </body>
      </html>`);

    const scope = { kind: 'blacklist' as const, selectors: ['aside.dm-sidebar', '[data-secret]'] };
    const tree = (await session.execute({
      method: 'snapshot',
      scope,
      boundOrigin: ORIGIN,
    })) as SerializedElement;

    const outline = buildOutline(tree, 8000, estimateTokens);
    expect(outline.text).toContain('Dashboard');
    expect(outline.text).toContain('Public Summary');
    expect(outline.text).not.toContain('Private DM');
    expect(outline.text).not.toContain('API-KEY-12345');

    // html on body strips blacklisted descendants.
    const bodyRefs = (await session.execute({
      method: 'resolve',
      scope,
      boundOrigin: ORIGIN,
      candidate: { strategy: 'css', value: 'body', stability: 'stable' },
    })) as ExtensionResolvedRef[];
    const html = (await session.execute({
      method: 'read',
      scope,
      boundOrigin: ORIGIN,
      domRefId: bodyRefs[0]!.domRefId,
      mode: 'html',
    })) as string;
    expect(html).toContain('Public Summary');
    expect(html).not.toContain('dm-sidebar');
    expect(html).not.toContain('Private DM');
    expect(html).not.toContain('API-KEY-12345');

    // Clicking inside blacklisted subtree is rejected.
    await expect(
      session.execute({
        method: 'resolve',
        scope,
        boundOrigin: ORIGIN,
        candidate: { strategy: 'css', value: '#dm-btn', stability: 'stable' },
      }),
    ).rejects.toThrow(ScopeError);
  });

  it('supports fill (text, checkbox, select), press, value read, and <webscoop-visuals>', async () => {
    const { doc, session } = createDom(`<!doctype html>
      <html>
        <body>
          <input id="name" type="text" value="" />
          <input id="agree" type="checkbox" />
          <select id="tier">
            <option value="free">Free</option>
            <option value="pro">Pro</option>
          </select>
        </body>
      </html>`);
    const scope = { kind: 'all' as const };

    const resolveCss = async (value: string) => {
      const refs = (await session.execute({
        method: 'resolve',
        scope,
        boundOrigin: ORIGIN,
        candidate: { strategy: 'css', value, stability: 'stable' },
      })) as ExtensionResolvedRef[];
      return refs[0]!.domRefId;
    };

    const nameRef = await resolveCss('#name');
    const agreeRef = await resolveCss('#agree');
    const tierRef = await resolveCss('#tier');

    let keyPressed = '';
    doc.getElementById('name')!.addEventListener('keydown', (e) => {
      keyPressed = e.key;
    });

    await session.execute({ method: 'fill', scope, boundOrigin: ORIGIN, domRefId: nameRef, value: 'Alice' });
    await session.execute({ method: 'fill', scope, boundOrigin: ORIGIN, domRefId: agreeRef, value: 'true' });
    await session.execute({ method: 'fill', scope, boundOrigin: ORIGIN, domRefId: tierRef, value: 'Pro' });
    await session.execute({ method: 'press', scope, boundOrigin: ORIGIN, domRefId: nameRef, key: 'Enter' });

    expect(
      await session.execute({ method: 'read', scope, boundOrigin: ORIGIN, domRefId: nameRef, mode: 'value' }),
    ).toBe('Alice');
    expect((doc.getElementById('agree') as HTMLInputElement).checked).toBe(true);
    expect((doc.getElementById('tier') as HTMLSelectElement).value).toBe('pro');
    expect(keyPressed).toBe('Enter');

    // Visual ripple mounts closed-shadow-root <webscoop-visuals> without breaking snapshots.
    await session.execute({ method: 'visual.ripple', boundOrigin: ORIGIN, x: 50, y: 50 });
    const host = doc.querySelector('webscoop-visuals');
    expect(host).not.toBeNull();
    expect(host!.shadowRoot).toBeNull(); // closed shadow root!
  });

  it('rejects any RPC with ORIGIN_CHANGED when document origin mismatches boundOrigin', async () => {
    const { session } = createDom('<html><body><p>Hello</p></body></html>');
    await expect(
      session.execute({
        method: 'snapshot',
        scope: { kind: 'all' },
        boundOrigin: 'https://other.example.test',
      }),
    ).rejects.toThrow(OriginError);
  });
});
