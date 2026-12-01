import type { SerializedNode } from '@webscoop/core';
import { FakeBrowser } from '@webscoop/core/testing';
import { describe, expect, it } from 'vitest';
import { ExitCode, main } from '../src';
import { ExtensionRegistry } from '../src/daemon/extension-registry';
import {
  linkPair,
  type ClientLink,
  type DaemonMessage,
  type ExtensionRpcOp,
  type TabActionRequest,
} from '../src/daemon/protocol';
import { DaemonServer } from '../src/daemon/server';
import { handleTabAction } from '../src/daemon/tab-handler';
import { Scheduler } from '../src/daemon/scheduler';
import { sharedDaemon, testIo } from './helpers';

const SAMPLE_TREE: SerializedNode = {
  type: 'element',
  tag: 'html',
  attrs: {},
  children: [
    {
      type: 'element',
      tag: 'body',
      attrs: {},
      children: [
        {
          type: 'element',
          tag: 'button',
          attrs: { id: 'go' },
          domRefId: 'ref-1',
          children: [{ type: 'text', text: 'Submit' }],
        },
        {
          type: 'element',
          tag: 'input',
          attrs: { id: 'q', type: 'text', value: 'hello' },
          domRefId: 'ref-2',
          children: [],
        },
      ],
    },
  ],
};

function attachRpcResponder(extLink: ClientLink, handler?: (op: ExtensionRpcOp) => unknown): ExtensionRpcOp[] {
  const seen: ExtensionRpcOp[] = [];
  extLink.onMessage((msg) => {
    if (msg.type !== 'ext.rpc.call') return;
    seen.push(msg.op);
    try {
      if (handler) {
        const res = handler(msg.op);
        extLink.send({ type: 'ext.rpc.result', requestId: msg.requestId, ok: true, result: res });
        return;
      }
      switch (msg.op.method) {
        case 'snapshot':
          extLink.send({ type: 'ext.rpc.result', requestId: msg.requestId, ok: true, result: SAMPLE_TREE });
          break;
        case 'resolveDomRef':
          extLink.send({
            type: 'ext.rpc.result',
            requestId: msg.requestId,
            ok: true,
            result: { domRefId: msg.op.domRefId, description: msg.op.domRefId },
          });
          break;
        case 'resolve':
          extLink.send({
            type: 'ext.rpc.result',
            requestId: msg.requestId,
            ok: true,
            result: [{ domRefId: 'ref-1', description: msg.op.candidate.value }],
          });
          break;
        case 'read':
          extLink.send({
            type: 'ext.rpc.result',
            requestId: msg.requestId,
            ok: true,
            result: msg.op.mode === 'outer' ? '<button id="go">Submit</button>' : 'Submit',
          });
          break;
        case 'geometry':
          extLink.send({ type: 'ext.rpc.result', requestId: msg.requestId, ok: true, result: { x: 10, y: 20, w: 80, h: 30 } });
          break;
        case 'pageInfo':
        case 'goto':
        case 'back':
        case 'wait':
          extLink.send({
            type: 'ext.rpc.result',
            requestId: msg.requestId,
            ok: true,
            result: { url: 'https://portal.example.test/orders', title: 'Orders', status: 200 },
          });
          break;
        case 'eval':
          extLink.send({ type: 'ext.rpc.result', requestId: msg.requestId, ok: true, result: 42 });
          break;
        default:
          extLink.send({ type: 'ext.rpc.result', requestId: msg.requestId, ok: true, result: null });
          break;
      }
    } catch (err: unknown) {
      extLink.send({
        type: 'ext.rpc.result',
        requestId: msg.requestId,
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });
  return seen;
}

async function shareTab(
  extLink: ClientLink,
  overrides: Partial<{
    browserTabId: number;
    browser: 'firefox' | 'chrome';
    url: string;
    title: string;
    mode: 'read-only' | 'interactive';
    scope: { kind: 'all' } | { kind: 'whitelist'; selectors: string[] } | { kind: 'blacklist'; selectors: string[] };
  }> = {},
): Promise<{ publicTabId: string; token: string }> {
  const url = overrides.url ?? 'https://portal.example.test/orders';
  const origin = new URL(url).origin;
  const reply = new Promise<Extract<DaemonMessage, { type: 'ext.shared' }>>((resolve) => {
    extLink.onMessage((m) => {
      if (m.type === 'ext.shared') resolve(m);
    });
  });
  extLink.send({
    type: 'ext.share',
    requestId: 'share-1',
    browserTabId: overrides.browserTabId ?? 7,
    browser: overrides.browser ?? 'firefox',
    origin,
    url,
    title: overrides.title ?? 'Orders',
    mode: overrides.mode ?? 'read-only',
    scope: overrides.scope ?? { kind: 'all' },
  });
  const shared = await reply;
  return { publicTabId: shared.publicTabId, token: shared.token };
}

describe('ExtensionRegistry capability token lifecycle', () => {
  it('expires unclaimed token after Claim TTL and notifies extension', async () => {
    const [extLink, serverLink] = linkPair();
    const expiredEvents: DaemonMessage[] = [];
    extLink.onMessage((m) => {
      if (m.type === 'ext.session.expired') expiredEvents.push(m);
    });
    const registry = new ExtensionRegistry({ claimTtlMs: 40 });
    serverLink.onMessage((m) => {
      if (m.type.startsWith('ext.')) registry.handleMessage(serverLink, m as never);
    });

    const { publicTabId, token } = await shareTab(extLink);
    expect(publicTabId).toBe('ext_1');
    expect(token).toMatch(/^ws_[0-9a-f]{24}$/);
    expect(registry.resolveTarget(token).kind).toBe('attached');

    await new Promise((r) => setTimeout(r, 70));
    expect(expiredEvents).toHaveLength(1);
    expect(expiredEvents[0]).toMatchObject({ type: 'ext.session.expired', publicTabId: 'ext_1', reason: 'claim-expired' });
    expect(registry.resolveTarget(token)).toMatchObject({ kind: 'revoked' });
    registry.stopAll();
  });

  it('transitions unclaimed -> active on first valid command and survives past Claim TTL', async () => {
    const [extLink, serverLink] = linkPair();
    const updates: DaemonMessage[] = [];
    extLink.onMessage((m) => {
      if (m.type === 'ext.session.updated') updates.push(m);
    });
    attachRpcResponder(extLink);

    const registry = new ExtensionRegistry({ claimTtlMs: 50 });
    const scheduler = new Scheduler();
    serverLink.onMessage((m) => {
      if (m.type.startsWith('ext.')) registry.handleMessage(serverLink, m as never);
    });

    const { token } = await shareTab(extLink);
    const res = await handleTabAction(scheduler, testIo({}), { type: 'tab.outline', tabId: token }, registry);
    expect(res.type).toBe('tab.outline');
    expect(updates.some((u) => u.type === 'ext.session.updated' && u.state === 'active')).toBe(true);

    await new Promise((r) => setTimeout(r, 80));
    expect(registry.resolveTarget(token).kind).toBe('attached');
    registry.stopAll();
    await scheduler.stop(true);
  });

  it('rotates token invalidating old token immediately and starting a fresh unclaimed window', async () => {
    const [extLink, serverLink] = linkPair();
    const registry = new ExtensionRegistry({ claimTtlMs: 60_000 });
    serverLink.onMessage((m) => {
      if (m.type.startsWith('ext.')) registry.handleMessage(serverLink, m as never);
    });

    const { publicTabId, token: oldToken } = await shareTab(extLink);
    const rotated = new Promise<Extract<DaemonMessage, { type: 'ext.session.updated' }>>((resolve) => {
      extLink.onMessage((m) => {
        if (m.type === 'ext.session.updated' && m.requestId === 'rot-1') resolve(m);
      });
    });
    extLink.send({ type: 'ext.rotate', requestId: 'rot-1', publicTabId });
    const update = await rotated;
    expect(update.state).toBe('unclaimed');
    expect(update.token).toMatch(/^ws_[0-9a-f]{24}$/);
    expect(update.token).not.toBe(oldToken);

    expect(registry.resolveTarget(oldToken).kind).toBe('revoked');
    expect(registry.resolveTarget(update.token!).kind).toBe('attached');
    registry.stopAll();
  });

  it('keeps DaemonServer alive while an extension tab is attached and exits once disconnected', async () => {
    let exited = false;
    const server = new DaemonServer({
      base: testIo({}),
      version: '1.0.0',
      programPath: '/bin/webscoop',
      log: { write: () => {} },
      onExit: () => {
        exited = true;
      },
      startupGraceMs: 40,
    });
    const [extLink, serverLink] = linkPair();
    server.accept(serverLink);

    const { token } = await shareTab(extLink);
    await new Promise((r) => setTimeout(r, 70));
    expect(exited).toBe(false);

    // Disconnecting via tab.close revokes the token and lets the daemon exit.
    const [cliLink, cliServerLink] = linkPair();
    server.accept(cliServerLink);
    const closedReply = new Promise<DaemonMessage>((resolve) => {
      cliLink.onMessage((m) => {
        if (m.type === 'tab.closed') resolve(m);
      });
    });
    cliLink.send({ type: 'tab.close', tabId: token });
    expect(await closedReply).toEqual({ type: 'tab.closed', closed: ['ext_1'] });
    expect(exited).toBe(true);
  });
});

describe('tab-handler capability enforcement on extension tabs', () => {
  it('rejects public ext_1 id without token and enforces read-only vs interactive + scope + eval + origin', async () => {
    const [extLink, serverLink] = linkPair();
    const seen = attachRpcResponder(extLink);
    const registry = new ExtensionRegistry();
    const scheduler = new Scheduler();
    serverLink.onMessage((m) => {
      if (m.type.startsWith('ext.')) registry.handleMessage(serverLink, m as never);
    });

    const { publicTabId, token } = await shareTab(extLink, {
      mode: 'read-only',
      scope: { kind: 'blacklist', selectors: ['[data-secret]'] },
    });

    // Public ID is rejected everywhere.
    const pubErr = await handleTabAction(scheduler, testIo({}), { type: 'tab.outline', tabId: publicTabId }, registry);
    expect(pubErr).toMatchObject({ type: 'tab.error', message: expect.stringContaining('requires its capability token') });

    // Read-only allows outline/get/html/wait, blocks click/eval/goto.
    const outline = await handleTabAction(scheduler, testIo({}), { type: 'tab.outline', tabId: token }, registry);
    expect(outline.type).toBe('tab.outline');

    const clickRo = await handleTabAction(scheduler, testIo({}), { type: 'tab.click', tabId: token, target: 'e1' }, registry);
    expect(clickRo).toMatchObject({ type: 'tab.error', message: expect.stringContaining('read-only') });
    expect(seen.some((op) => op.method === 'click')).toBe(false);

    const evalRo = await handleTabAction(scheduler, testIo({}), { type: 'tab.eval', tabId: token, expression: '1+1' }, registry);
    expect(evalRo).toMatchObject({ type: 'tab.error', message: expect.stringContaining('read-only') });

    // Live switch to interactive (still blacklisted): click works, eval & goto still blocked!
    const updated1 = new Promise<void>((resolve) => {
      extLink.onMessage((m) => {
        if (m.type === 'ext.session.updated' && m.requestId === 'u1') resolve();
      });
    });
    extLink.send({ type: 'ext.update', requestId: 'u1', publicTabId, mode: 'interactive' });
    await updated1;

    const clickRw = await handleTabAction(scheduler, testIo({}), { type: 'tab.click', tabId: token, target: 'e1', visual: false }, registry);
    expect(clickRw.type).toBe('tab.page');
    expect(seen.some((op) => op.method === 'click')).toBe(true);

    const evalScoped = await handleTabAction(scheduler, testIo({}), { type: 'tab.eval', tabId: token, expression: '1+1' }, registry);
    expect(evalScoped).toMatchObject({ type: 'tab.error', message: expect.stringContaining('DOM scope filter') });

    // Switch scope to 'all': eval and same-origin goto allowed; cross-origin goto rejected!
    const updated2 = new Promise<void>((resolve) => {
      extLink.onMessage((m) => {
        if (m.type === 'ext.session.updated' && m.requestId === 'u2') resolve();
      });
    });
    extLink.send({ type: 'ext.update', requestId: 'u2', publicTabId, scope: { kind: 'all' } });
    await updated2;

    const evalAllowed = await handleTabAction(scheduler, testIo({}), { type: 'tab.eval', tabId: token, expression: '1+1' }, registry);
    expect(evalAllowed).toMatchObject({ type: 'tab.eval', result: 42 });

    const gotoCross = await handleTabAction(
      scheduler,
      testIo({}),
      { type: 'tab.goto', tabId: token, url: 'https://evil.other.test/' },
      registry,
    );
    expect(gotoCross).toMatchObject({ type: 'tab.error', message: expect.stringContaining('bound origin') });

    const gotoSame = await handleTabAction(
      scheduler,
      testIo({}),
      { type: 'tab.goto', tabId: token, url: 'https://portal.example.test/orders?page=2' },
      registry,
    );
    expect(gotoSame.type).toBe('tab.page');

    // Cross-origin navigation reported by extension revokes the token immediately.
    extLink.send({
      type: 'ext.update',
      requestId: 'u3',
      publicTabId,
      url: 'https://checkout.other.test/pay',
    });
    await new Promise((r) => setTimeout(r, 20));
    const afterNav = await handleTabAction(scheduler, testIo({}), { type: 'tab.outline', tabId: token }, registry);
    expect(afterNav).toMatchObject({ type: 'tab.error', message: expect.stringContaining('bound origin') });

    registry.stopAll();
    await scheduler.stop(true);
  });

  it('tab.close --all ignores attached extension tabs and closes only Playwright tabs', async () => {
    const [extLink, serverLink] = linkPair();
    const registry = new ExtensionRegistry();
    const scheduler = new Scheduler();
    serverLink.onMessage((m) => {
      if (m.type.startsWith('ext.')) registry.handleMessage(serverLink, m as never);
    });

    const { token } = await shareTab(extLink);
    const fakeBrowser = new FakeBrowser({ 'https://a.test/': SAMPLE_TREE });
    const session = (await fakeBrowser.open('/tmp/p')) as never;
    const slot = scheduler.getOrCreateSlot('/tmp/p', 'default');
    scheduler.registerInteractiveTab(slot, session, { url: 'https://a.test/', title: 'A' });

    const closeAll: TabActionRequest = { type: 'tab.close', all: true };
    const res = await handleTabAction(scheduler, testIo({}), closeAll, registry);
    expect(res).toEqual({ type: 'tab.closed', closed: ['tab_1'] });
    expect(registry.resolveTarget(token).kind).toBe('attached');

    registry.stopAll();
    await scheduler.stop(true);
  });
});

describe('CLI tabs and daemon status formatters for attached extension tabs', () => {
  it('displays locked extension tab metadata without ever leaking the ws_ token', async () => {
    const daemon = sharedDaemon();
    const ioSetup = testIo({ daemon });
    ioSetup.daemon!.spawn();
    const server = daemon.server!;

    const [extLink, serverLink] = linkPair();
    server.accept(serverLink);
    const { token } = await shareTab(extLink, {
      browser: 'firefox',
      mode: 'read-only',
      scope: { kind: 'whitelist', selectors: ['#orders-table'] },
      url: 'https://portal.example.test/orders',
      title: 'Orders',
    });

    // webscoop tabs --json
    const ioJson = testIo({ daemon });
    expect(await main(['tabs', '--json'], ioJson)).toBe(ExitCode.Ok);
    expect(ioJson.out()).not.toContain(token);
    const tabs = JSON.parse(ioJson.out());
    expect(tabs).toEqual([
      expect.objectContaining({
        tabId: 'ext_1',
        requiresToken: true,
        browser: 'firefox',
        mode: 'read-only',
        scope: { kind: 'whitelist', selectors: ['#orders-table'] },
        url: 'https://portal.example.test/orders',
        title: 'Orders',
      }),
    ]);

    // webscoop tabs (plain text)
    const ioText = testIo({ daemon });
    expect(await main(['tabs'], ioText)).toBe(ExitCode.Ok);
    expect(ioText.out()).toContain('ext_1');
    expect(ioText.out()).toContain('token required');
    expect(ioText.out()).toContain('firefox');
    expect(ioText.out()).toContain('read-only');
    expect(ioText.out()).toContain('whitelist (#orders-table)');
    expect(ioText.out()).not.toContain(token);

    // webscoop daemon status --json & plain text
    const ioStatusJson = testIo({ daemon });
    expect(await main(['daemon', 'status', '--json'], ioStatusJson)).toBe(ExitCode.Ok);
    expect(ioStatusJson.out()).not.toContain(token);
    const status = JSON.parse(ioStatusJson.out());
    expect(status.extensionTabs).toHaveLength(1);
    expect(status.extensionTabs[0]).toMatchObject({ tabId: 'ext_1', requiresToken: true, browser: 'firefox' });

    const ioStatusText = testIo({ daemon });
    expect(await main(['daemon', 'status'], ioStatusText)).toBe(ExitCode.Ok);
    expect(ioStatusText.out()).toContain('extension tabs:');
    expect(ioStatusText.out()).toContain('ext_1');
    expect(ioStatusText.out()).not.toContain(token);

    await server.stop(true);
  });

  it('forwards visual: false on --no-visual and hints caller token on stale refs', async () => {
    const daemon = sharedDaemon();
    const ioSetup = testIo({ daemon });
    ioSetup.daemon!.spawn();
    const server = daemon.server!;

    const [extLink, serverLink] = linkPair();
    server.accept(serverLink);
    const seen = attachRpcResponder(extLink);
    const { token } = await shareTab(extLink, {
      browser: 'firefox',
      mode: 'interactive',
      scope: { kind: 'all' },
      url: 'https://portal.example.test/orders',
      title: 'Orders',
    });

    // Stale ref before outline hints the caller's capability token, not ext_1.
    const ioStale = testIo({ daemon });
    expect(await main(['tab', 'click', token, 'e1'], ioStale)).toBe(ExitCode.Error);
    expect(ioStale.err()).toContain(`webscoop tab outline ${token}`);
    expect(ioStale.err()).not.toContain('webscoop tab outline ext_1');

    // --no-visual passes visual: false on click and fill RPCs.
    const ioClick = testIo({ daemon });
    expect(await main(['tab', 'click', token, 'css=#go', '--no-visual'], ioClick)).toBe(ExitCode.Ok);
    const ioFill = testIo({ daemon });
    expect(await main(['tab', 'fill', token, 'css=#q', 'abc', '--no-visual'], ioFill)).toBe(ExitCode.Ok);

    const clickRpc = seen.find((op) => op.method === 'click');
    const fillRpc = seen.find((op) => op.method === 'fill');
    expect(clickRpc).toMatchObject({ method: 'click', visual: false, label: 'css=#go' });
    expect(fillRpc).toMatchObject({ method: 'fill', visual: false, label: 'css=#q' });

    await server.stop(true);
  });
});
