import { describe, expect, it } from 'vitest';
import { emptyDraft, RecorderController, RecorderEmitter, type InteractiveSession } from '../src';
import { FakeBrowser, h } from '../src/testing';
import { CATALOG, MemoryStorage } from './recorder-helpers';

function makeController() {
  const browser = new FakeBrowser({ [CATALOG]: { title: 'Catalog', dom: h('html', {}, [h('body', {}, [h('p', {}, ['hi'])])]) } });
  return browser.open('p').then((session) => {
    const emitter = new RecorderEmitter();
    const errors: string[] = [];
    const navigations: string[] = [];
    emitter.on('recorder.error', (e) => errors.push(e.message));
    emitter.on('recorder.navigated', (e) => navigations.push(e.url));
    const controller = new RecorderController({
      session,
      storage: new MemoryStorage(),
      bundle: '/* recorder */',
      draft: emptyDraft({ name: 'shop', url: CATALOG, vars: [] }),
      emitter,
    });
    return { browser, session, emitter, controller, errors, navigations };
  });
}

describe('RecorderController injection diagnostics and navigation deduplication', () => {
  it('stays quiet on fake sessions where evaluate returns undefined', async () => {
    const { controller, errors } = await makeController();
    await controller.start();
    expect(errors).toEqual([]);
    controller.dispose();
  });

  it('forwards onInjectionError callbacks to recorder.error', async () => {
    const { session, controller, errors } = await makeController();
    let emitErr: ((msg: string) => void) | null = null;
    (session as InteractiveSession).onInjectionError = (cb) => {
      emitErr = cb;
      return () => {
        emitErr = null;
      };
    };

    await controller.start();
    emitErr!('EvalError: blocked');
    expect(errors).toEqual(['recorder injection failed: EvalError: blocked']);
    controller.dispose();
  });

  it('reports unsupported URL scheme when sidebar does not become ready after goto', async () => {
    const { session, controller, errors } = await makeController();
    session.evaluate = async () => ({
      protocol: 'chrome-error:',
      href: 'chrome-error://chromewebdata/',
      hasRoot: true,
      hasPageGlobal: false,
      bootError: null,
    });

    await controller.start();
    expect(errors).toEqual(['sidebar cannot open on chrome-error://chromewebdata/ (unsupported URL scheme "chrome-error:")']);
    expect(session.isClosed()).toBe(false);
    controller.dispose();
  });

  it('reports __webscoopBootError from the post-goto probe and keeps the session open', async () => {
    const { session, controller, errors } = await makeController();
    session.evaluate = async () => ({
      protocol: 'https:',
      href: 'https://example.com/',
      hasRoot: false,
      hasPageGlobal: false,
      bootError: 'document has no root element',
    });

    await controller.start();
    expect(errors).toEqual(['sidebar failed to start on https://example.com/: document has no root element']);
    expect(session.isClosed()).toBe(false);
    controller.dispose();
  });

  it('reports session.bootError page messages to recorder.error', async () => {
    const { session, controller, errors } = await makeController();
    await controller.start();
    const reply = await session.callHost({ kind: 'session.bootError', message: 'boom', url: CATALOG });
    expect(reply).toEqual({ kind: 'session.error', message: 'boom' });
    expect(errors).toEqual([`sidebar failed to start on ${CATALOG}: boom`]);
    controller.dispose();
  });

  it('deduplicates repeated same-URL navigation events', async () => {
    const { session, controller, navigations } = await makeController();
    const listeners: ((url: string) => void)[] = [];
    const origOnNav = session.onNavigated.bind(session);
    session.onNavigated = (cb) => {
      listeners.push(cb);
      return origOnNav(cb);
    };

    await controller.start();
    navigations.length = 0;

    for (const url of [CATALOG, CATALOG, `${CATALOG}&page=2`, `${CATALOG}&page=2`]) {
      for (const cb of listeners) cb(url);
    }

    expect(navigations).toEqual([`${CATALOG}&page=2`]);
    controller.dispose();
  });
});
