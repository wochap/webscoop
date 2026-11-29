import { EventEmitter } from 'node:events';
import type { Frame, Page } from 'playwright';
import { describe, expect, it, vi } from 'vitest';
import { CDP_BINDING_NAME, ISOLATED_WORLD_NAME, IsolatedWorldBridge, type CdpSessionLike, type ContextLike } from '../src/isolated-world';

interface MockCall {
  method: string;
  params?: Record<string, unknown>;
}

function createHarness() {
  const pageEmitter = new EventEmitter();
  const mainFrame = {} as Frame;
  let closed = false;
  const page = {
    mainFrame: () => mainFrame,
    isClosed: () => closed,
    on: (ev: string, fn: (...args: unknown[]) => void) => pageEmitter.on(ev, fn),
    off: (ev: string, fn: (...args: unknown[]) => void) => pageEmitter.off(ev, fn),
  } as unknown as Page;

  let currentContextId = 10;
  let currentLoaderId = 'loader-1';
  let failNextCreateError: Error | null = null;
  let worldAlive = true;
  let evaluateDelayMs = 0;
  const calls: MockCall[] = [];
  const evaluated: { contextId: number; expression: string }[] = [];
  const bindingListeners = new Set<(payload: unknown) => void>();
  let cdpSessionsCreated = 0;

  const makeCdp = (): CdpSessionLike => {
    cdpSessionsCreated++;
    return {
      async send(method: string, params?: Record<string, unknown>): Promise<unknown> {
        calls.push({ method, params });
        if (method === 'Page.getFrameTree') {
          return { frameTree: { frame: { id: 'frame-1', loaderId: currentLoaderId } } };
        }
        if (method === 'Page.createIsolatedWorld') {
          if (failNextCreateError) {
            const err = failNextCreateError;
            failNextCreateError = null;
            throw err;
          }
          return { executionContextId: currentContextId };
        }
        if (method === 'Runtime.addBinding') {
          return {};
        }
        if (method === 'Runtime.evaluate') {
          if (evaluateDelayMs > 0) await new Promise((r) => setTimeout(r, evaluateDelayMs));
          const expression = String(params?.expression ?? '');
          const contextId = Number(params?.contextId);
          evaluated.push({ contextId, expression });
          if (expression === 'Boolean(globalThis.__webscoopInstallBinding)') {
            return { result: { value: worldAlive } };
          }
          if (expression === 'THROW_ME') {
            return {
              result: { type: 'object' },
              exceptionDetails: { text: 'Uncaught', exception: { description: 'Error: boom' } },
            };
          }
          if (expression === 'RETURN_OBJ') {
            return { result: { value: { ok: true, count: 42 } } };
          }
          return { result: { value: undefined } };
        }
        return {};
      },
      on(event: string, listener: (payload: unknown) => void) {
        if (event === 'Runtime.bindingCalled') bindingListeners.add(listener);
      },
      off(event: string, listener: (payload: unknown) => void) {
        if (event === 'Runtime.bindingCalled') bindingListeners.delete(listener);
      },
      async detach() {},
    };
  };

  const context: ContextLike = {
    async newCDPSession() {
      return makeCdp();
    },
  };

  return {
    page,
    pageEmitter,
    mainFrame,
    context,
    calls,
    evaluated,
    setContextId: (id: number) => {
      currentContextId = id;
    },
    setLoaderId: (id: string) => {
      currentLoaderId = id;
    },
    setWorldAlive: (alive: boolean) => {
      worldAlive = alive;
    },
    failNextCreateOnce: (message = 'Target closed') => {
      failNextCreateError = new Error(message);
    },
    setEvaluateDelay: (ms: number) => {
      evaluateDelayMs = ms;
    },
    closePage: () => {
      closed = true;
      pageEmitter.emit('close');
    },
    emitBindingCall: (payload: { name: string; seq: number; payload: unknown }, contextId = currentContextId) => {
      for (const listener of bindingListeners) {
        listener({ name: CDP_BINDING_NAME, payload: JSON.stringify(payload), executionContextId: contextId });
      }
    },
    cdpSessionsCreated: () => cdpSessionsCreated,
  };
}

describe('IsolatedWorldBridge', () => {
  it('never calls Runtime.enable and scopes bindings strictly to the isolated world executionContextId', async () => {
    const h = createHarness();
    const bridge = new IsolatedWorldBridge(h.context, h.page);

    await bridge.expose('__webscoopHost', async () => 'ok');
    await bridge.inject('/* bundle */');

    expect(h.calls.some((c) => c.method === 'Runtime.enable')).toBe(false);
    expect(h.calls.some((c) => c.method === 'Page.createIsolatedWorld' && c.params?.worldName === ISOLATED_WORLD_NAME && c.params?.grantUniveralAccess === true)).toBe(true);
    const addBindings = h.calls.filter((c) => c.method === 'Runtime.addBinding');
    expect(addBindings).toHaveLength(1);
    expect(addBindings[0]!.params).toEqual({ name: CDP_BINDING_NAME, executionContextId: 10 });
  });

  it('resolves and rejects binding round-trips in the caller executionContextId', async () => {
    const h = createHarness();
    const bridge = new IsolatedWorldBridge(h.context, h.page);
    const handler = vi.fn(async (msg: unknown) => {
      if ((msg as { fail?: boolean }).fail) throw new Error('bad request');
      return { ack: true, echo: msg };
    });

    await bridge.expose('__webscoopHost', handler);
    h.evaluated.length = 0;

    h.emitBindingCall({ name: '__webscoopHost', seq: 1, payload: { hello: 1 } }, 10);
    await vi.waitFor(() => expect(h.evaluated.some((e) => e.expression.includes('__webscoopResolveBinding?.(1, true,'))).toBe(true));
    expect(h.evaluated.find((e) => e.expression.includes('(1, true,'))?.expression).toContain('{"ack":true,"echo":{"hello":1}}');

    h.emitBindingCall({ name: '__webscoopHost', seq: 2, payload: { fail: true } }, 10);
    await vi.waitFor(() => expect(h.evaluated.some((e) => e.expression.includes('__webscoopResolveBinding?.(2, false,'))).toBe(true));
    expect(h.evaluated.find((e) => e.expression.includes('(2, false,'))?.expression).toContain('"bad request"');
  });

  it('throws on Runtime.evaluate exceptionDetails and returns JSON values by value', async () => {
    const h = createHarness();
    const bridge = new IsolatedWorldBridge(h.context, h.page);

    await expect(bridge.evaluate('RETURN_OBJ')).resolves.toEqual({ ok: true, count: 42 });
    await expect(bridge.evaluate('THROW_ME')).rejects.toThrow('Error: boom');
  });

  it('deduplicates identical scripts and coalesces concurrent initialization passes', async () => {
    const h = createHarness();
    h.setEvaluateDelay(10);
    const bridge = new IsolatedWorldBridge(h.context, h.page);

    await Promise.all([
      bridge.inject('/* bundle */'),
      bridge.inject('/* bundle */'),
      bridge.evaluate('RETURN_OBJ'),
    ]);

    const bundleRuns = h.evaluated.filter((e) => e.expression === '/* bundle */');
    expect(bundleRuns).toHaveLength(1);
    expect(bridge.injectedScripts()).toEqual(['/* bundle */']);
  });

  it('re-injects once when navigation produces a new executionContextId across framenavigated + domcontentloaded', async () => {
    const h = createHarness();
    const bridge = new IsolatedWorldBridge(h.context, h.page);

    await bridge.expose('__webscoopHost', async () => null);
    await bridge.inject('/* bundle */');
    expect(h.evaluated.filter((e) => e.expression === '/* bundle */')).toHaveLength(1);

    h.setContextId(20);
    h.pageEmitter.emit('framenavigated', h.mainFrame);
    h.pageEmitter.emit('domcontentloaded');

    await vi.waitFor(() => expect(h.evaluated.filter((e) => e.contextId === 20 && e.expression === '/* bundle */')).toHaveLength(1));
    // Ensure it did not double-evaluate on the second event for the same contextId.
    await new Promise((r) => setTimeout(r, 20));
    expect(h.evaluated.filter((e) => e.contextId === 20 && e.expression === '/* bundle */')).toHaveLength(1);
  });

  it('recovers from a detached CDP session on cross-origin swap', async () => {
    const h = createHarness();
    const bridge = new IsolatedWorldBridge(h.context, h.page);

    await bridge.inject('/* bundle */');
    expect(h.cdpSessionsCreated()).toBe(1);

    h.setContextId(30);
    h.failNextCreateOnce();
    await bridge.evaluate('RETURN_OBJ');

    expect(h.cdpSessionsCreated()).toBe(2);
    expect(h.evaluated.filter((e) => e.contextId === 30 && e.expression === '/* bundle */')).toHaveLength(1);
  });

  it('re-injects when cross-process navigation changes loaderId with the same executionContextId', async () => {
    const h = createHarness();
    const bridge = new IsolatedWorldBridge(h.context, h.page);

    h.setContextId(3);
    h.setLoaderId('loader-blank');
    await bridge.expose('__webscoopHost', async () => null);
    await bridge.inject('/* bundle */');
    expect(h.evaluated.filter((e) => e.expression === '/* bundle */')).toHaveLength(1);

    // Cross-process navigation resets V8 contextId counter back to 3, but loaderId changes.
    h.setContextId(3);
    h.setLoaderId('loader-google');
    h.pageEmitter.emit('framenavigated', h.mainFrame);

    await vi.waitFor(() => expect(h.evaluated.filter((e) => e.expression === '/* bundle */')).toHaveLength(2));
    const addBindings = h.calls.filter((c) => c.method === 'Runtime.addBinding');
    expect(addBindings).toHaveLength(2);
  });

  it('re-injects when the isolated world global is wiped under the same loaderId and contextId', async () => {
    const h = createHarness();
    const bridge = new IsolatedWorldBridge(h.context, h.page);

    await bridge.expose('__webscoopHost', async () => null);
    await bridge.inject('/* bundle */');
    expect(h.evaluated.filter((e) => e.expression === '/* bundle */')).toHaveLength(1);

    // Simulate in-place world reset without changing loaderId or contextId.
    h.setWorldAlive(false);
    h.pageEmitter.emit('domcontentloaded');

    await vi.waitFor(() => expect(h.evaluated.filter((e) => e.expression === '/* bundle */')).toHaveLength(2));
  });

  it('retries context-destroyed errors without tearing down the CDP session', async () => {
    const h = createHarness();
    const bridge = new IsolatedWorldBridge(h.context, h.page);

    await bridge.inject('/* bundle */');
    expect(h.cdpSessionsCreated()).toBe(1);

    h.setLoaderId('loader-2');
    h.failNextCreateOnce('Execution context was destroyed');
    await bridge.evaluate('RETURN_OBJ');

    expect(h.cdpSessionsCreated()).toBe(1);
    expect(h.evaluated.filter((e) => e.expression === '/* bundle */')).toHaveLength(2);
  });

  it('does not double-evaluate when inject() is called after a navigation', async () => {
    const h = createHarness();
    const bridge = new IsolatedWorldBridge(h.context, h.page);

    h.setLoaderId('loader-1');
    await bridge.inject('/* bundle */');
    expect(h.evaluated.filter((e) => e.expression === '/* bundle */')).toHaveLength(1);

    h.setLoaderId('loader-2');
    await bridge.inject('/* bundle */');
    expect(h.evaluated.filter((e) => e.expression === '/* bundle */')).toHaveLength(2);
  });

  it('reports non-transient injection errors via onError and ignores transient navigation errors', async () => {
    const h = createHarness();
    const bridge = new IsolatedWorldBridge(h.context, h.page);
    const errors: string[] = [];
    bridge.onError((err) => errors.push(err.message));

    await bridge.inject('THROW_ME');
    expect(errors).toEqual(['Error: boom']);
    expect(bridge.lastInjectionError()?.message).toBe('Error: boom');

    // Transient mid-navigation error should not trigger onError.
    h.setLoaderId('loader-transient');
    h.failNextCreateOnce('Execution context was destroyed');
    h.pageEmitter.emit('framenavigated', h.mainFrame);
    await new Promise((r) => setTimeout(r, 20));
    expect(errors.every((m) => !m.includes('Execution context was destroyed'))).toBe(true);
  });
});
