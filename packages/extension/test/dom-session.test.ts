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
    const innerHtml = (await session.execute({
      method: 'read',
      scope,
      boundOrigin: ORIGIN,
      domRefId: bodyRefs[0]!.domRefId,
      mode: 'html',
    })) as string;
    expect(innerHtml).toContain('Public Summary');
    expect(innerHtml).not.toMatch(/^<body\b/);
    expect(innerHtml).not.toContain('dm-sidebar');
    expect(innerHtml).not.toContain('Private DM');
    expect(innerHtml).not.toContain('API-KEY-12345');

    const outerHtml = (await session.execute({
      method: 'read',
      scope,
      boundOrigin: ORIGIN,
      domRefId: bodyRefs[0]!.domRefId,
      mode: 'outer',
    })) as string;
    expect(outerHtml).toMatch(/^<body\b/);
    expect(outerHtml).toContain('Public Summary');
    expect(outerHtml).not.toContain('dm-sidebar');
    expect(outerHtml).not.toContain('Private DM');
    expect(outerHtml).not.toContain('API-KEY-12345');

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
  });

  it('scrolls a targeted element to its bottom when domRefId is passed', async () => {
    const { doc, session } = createDom(`<!doctype html>
      <html>
        <body>
          <div id="feed"><p>Item 1</p></div>
        </body>
      </html>`);
    const feed = doc.getElementById('feed')!;
    Object.defineProperty(feed, 'scrollHeight', { value: 900, configurable: true });
    Object.defineProperty(feed, 'clientHeight', { value: 200, configurable: true });
    feed.scrollTop = 0;

    const refs = (await session.execute({
      method: 'resolve',
      scope: { kind: 'all' },
      boundOrigin: ORIGIN,
      candidate: { strategy: 'css', value: '#feed', stability: 'stable' },
    })) as ExtensionResolvedRef[];

    await session.execute({
      method: 'scroll',
      boundOrigin: ORIGIN,
      direction: 'bottom',
      domRefId: refs[0]!.domRefId,
    });
    expect(feed.scrollTop).toBe(900);
  });

  it('mounts zero visuals when visual: false and exactly one flash/ripple when visual: true', async () => {
    const { dom, doc, session } = createDom(`<!doctype html>
      <html>
        <body>
          <button id="act">Action</button>
          <input id="field" type="text" />
        </body>
      </html>`);
    const scope = { kind: 'all' as const };

    // Intercept closed shadow root attachment in JSDOM so we can inspect mounted visual elements.
    let capturedShadow: ShadowRoot | null = null;
    const origAttachShadow = dom.window.HTMLElement.prototype.attachShadow;
    dom.window.HTMLElement.prototype.attachShadow = function (init: ShadowRootInit) {
      const root = origAttachShadow.call(this, init);
      if (this.tagName.toLowerCase() === 'webscoop-visuals') {
        capturedShadow = root;
      }
      return root;
    };

    const mockRect = () =>
      ({ left: 10, top: 20, width: 80, height: 30, right: 90, bottom: 50, x: 10, y: 20, toJSON: () => ({}) }) as DOMRect;
    doc.getElementById('act')!.getBoundingClientRect = mockRect;
    doc.getElementById('field')!.getBoundingClientRect = mockRect;

    const btnRef = ((await session.execute({
      method: 'resolve',
      scope,
      boundOrigin: ORIGIN,
      candidate: { strategy: 'css', value: '#act', stability: 'stable' },
    })) as ExtensionResolvedRef[])[0]!.domRefId;
    const fieldRef = ((await session.execute({
      method: 'resolve',
      scope,
      boundOrigin: ORIGIN,
      candidate: { strategy: 'css', value: '#field', stability: 'stable' },
    })) as ExtensionResolvedRef[])[0]!.domRefId;

    // With visual: false (--no-visual), nothing is mounted.
    await session.execute({ method: 'click', scope, boundOrigin: ORIGIN, domRefId: btnRef, visual: false });
    await session.execute({ method: 'fill', scope, boundOrigin: ORIGIN, domRefId: fieldRef, value: 'hi', visual: false });
    expect(doc.querySelector('webscoop-visuals')).toBeNull();
    expect(capturedShadow).toBeNull();

    // With visual: true on click, mounts closed-shadow-root <webscoop-visuals> with 1 flash and 1 ripple.
    await session.execute({ method: 'click', scope, boundOrigin: ORIGIN, domRefId: btnRef, visual: true, label: '#act' });
    const host = doc.querySelector('webscoop-visuals');
    expect(host).not.toBeNull();
    expect(host!.shadowRoot).toBeNull();
    expect(capturedShadow).not.toBeNull();
    expect(capturedShadow!.querySelectorAll('.ws-visuals-flash')).toHaveLength(1);
    expect(capturedShadow!.querySelectorAll('.ws-visuals-ripple')).toHaveLength(1);

    // With visual: true on fill, adds 1 flash and no extra ripple.
    await session.execute({ method: 'fill', scope, boundOrigin: ORIGIN, domRefId: fieldRef, value: 'ok', visual: true });
    expect(capturedShadow!.querySelectorAll('.ws-visuals-flash')).toHaveLength(2);
    expect(capturedShadow!.querySelectorAll('.ws-visuals-ripple')).toHaveLength(1);
  });

  it('enforces whitelist and blacklist scope on untargeted press (Enter)', async () => {
    const { doc, session } = createDom(`<!doctype html>
      <html>
        <body>
          <form id="outside-form">
            <input id="outside-input" type="text" />
          </form>
          <section id="allowed">
            <form id="inside-form">
              <input id="inside-input" type="text" />
            </form>
          </section>
          <aside class="blocked">
            <form id="blocked-form">
              <input id="blocked-input" type="text" />
            </form>
          </aside>
        </body>
      </html>`);

    const wireForm = (formId: string, inputId: string) => {
      let keydowns = 0;
      let submits = 0;
      const input = doc.getElementById(inputId) as HTMLInputElement;
      const form = doc.getElementById(formId) as HTMLFormElement;
      input.addEventListener('keydown', () => {
        keydowns += 1;
      });
      form.requestSubmit = () => {
        submits += 1;
      };
      return {
        input,
        get keydowns() {
          return keydowns;
        },
        get submits() {
          return submits;
        },
      };
    };

    const outside = wireForm('outside-form', 'outside-input');
    const inside = wireForm('inside-form', 'inside-input');
    const blocked = wireForm('blocked-form', 'blocked-input');

    const whitelist = { kind: 'whitelist' as const, selectors: ['#allowed'] };
    const blacklist = { kind: 'blacklist' as const, selectors: ['.blocked'] };

    // Focus outside whitelist -> rejects with ScopeError, no keydown or submit.
    outside.input.focus();
    await expect(
      session.execute({ method: 'press', scope: whitelist, boundOrigin: ORIGIN, key: 'Enter' }),
    ).rejects.toThrow(ScopeError);
    expect(outside.keydowns).toBe(0);
    expect(outside.submits).toBe(0);

    // Focus inside blacklist -> rejects with ScopeError, no keydown or submit.
    blocked.input.focus();
    await expect(
      session.execute({ method: 'press', scope: blacklist, boundOrigin: ORIGIN, key: 'Enter' }),
    ).rejects.toThrow(ScopeError);
    expect(blocked.keydowns).toBe(0);
    expect(blocked.submits).toBe(0);

    // Focus inside whitelist -> succeeds and fires keydown + submit.
    inside.input.focus();
    await session.execute({ method: 'press', scope: whitelist, boundOrigin: ORIGIN, key: 'Enter' });
    expect(inside.keydowns).toBe(1);
    expect(inside.submits).toBe(1);
  });

  it('wait --text searches past 4000 chars, respects scope, and rejects on timeout; wait --url rejects on timeout', async () => {
    const padding = 'lorem ipsum '.repeat(450); // > 5000 chars
    const { session } = createDom(`<!doctype html>
      <html>
        <body>
          <main id="content">
            <p>${padding}</p>
            <p>FAR_DOWN_MARKER_999</p>
          </main>
          <aside class="secret"><p>BLACKLISTED_TEXT_777</p></aside>
        </body>
      </html>`);

    // Finds text past 4000 characters in scope.
    const found = await session.execute({
      method: 'wait',
      scope: { kind: 'whitelist', selectors: ['#content'] },
      boundOrigin: ORIGIN,
      text: 'FAR_DOWN_MARKER_999',
      timeoutMs: 250,
    });
    expect(found).toMatchObject({ status: 200 });

    // Ignores blacklisted text and rejects on timeout.
    await expect(
      session.execute({
        method: 'wait',
        scope: { kind: 'blacklist', selectors: ['.secret'] },
        boundOrigin: ORIGIN,
        text: 'BLACKLISTED_TEXT_777',
        timeoutMs: 120,
      }),
    ).rejects.toThrow(/timed out/i);

    // Rejects on timeout when text outside whitelist never appears in scope.
    await expect(
      session.execute({
        method: 'wait',
        scope: { kind: 'whitelist', selectors: ['#content'] },
        boundOrigin: ORIGIN,
        text: 'BLACKLISTED_TEXT_777',
        timeoutMs: 120,
      }),
    ).rejects.toThrow(/timed out/i);

    // Rejects on timeout when URL never matches.
    await expect(
      session.execute({
        method: 'wait',
        scope: { kind: 'all' },
        boundOrigin: ORIGIN,
        url: '/never-arrives',
        timeoutMs: 120,
      }),
    ).rejects.toThrow(/timed out/i);
  });

  it('evaluates isEnabled and matches RPCs', async () => {
    const { session } = createDom(`<!doctype html>
      <html><body>
        <button id="ok" class="sku">Blue</button>
        <button id="sold" class="sku sold-out" disabled>Red</button>
        <button id="aria" class="sku" aria-disabled="true">Green</button>
      </body></html>`);
    const scope = { kind: 'all' as const };
    const [ok] = (await session.execute({
      method: 'resolve',
      scope,
      boundOrigin: ORIGIN,
      candidate: { strategy: 'css', value: '#ok', stability: 'stable' },
    })) as ExtensionResolvedRef[];
    const [sold] = (await session.execute({
      method: 'resolve',
      scope,
      boundOrigin: ORIGIN,
      candidate: { strategy: 'css', value: '#sold', stability: 'stable' },
    })) as ExtensionResolvedRef[];
    const [aria] = (await session.execute({
      method: 'resolve',
      scope,
      boundOrigin: ORIGIN,
      candidate: { strategy: 'css', value: '#aria', stability: 'stable' },
    })) as ExtensionResolvedRef[];

    expect(await session.execute({ method: 'isEnabled', scope, boundOrigin: ORIGIN, domRefId: ok!.domRefId })).toBe(true);
    expect(await session.execute({ method: 'isEnabled', scope, boundOrigin: ORIGIN, domRefId: sold!.domRefId })).toBe(false);
    expect(await session.execute({ method: 'isEnabled', scope, boundOrigin: ORIGIN, domRefId: aria!.domRefId })).toBe(false);
    expect(await session.execute({ method: 'matches', scope, boundOrigin: ORIGIN, domRefId: sold!.domRefId, selector: '.sold-out' })).toBe(true);
    expect(await session.execute({ method: 'matches', scope, boundOrigin: ORIGIN, domRefId: ok!.domRefId, selector: '.sold-out' })).toBe(false);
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
