import type { ContentScriptRequest, ContentScriptResponse } from '@webscoop/core/page';
import { ContentDomSession, OriginError, ScopeError } from './dom-session';
import { getWebExt } from './webext';

const GLOBAL_FLAG = '__webscoopContentLoaded';

if (!(globalThis as Record<string, unknown>)[GLOBAL_FLAG]) {
  (globalThis as Record<string, unknown>)[GLOBAL_FLAG] = true;
  const ext = getWebExt();
  const session = new ContentDomSession(document);

  ext?.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    const req = message as Partial<ContentScriptRequest> | null;
    if (!req || req.type !== 'ws.content.rpc' || !req.op) return;

    void session
      .execute(req.op)
      .then((result) => {
        sendResponse({ ok: true, result } satisfies ContentScriptResponse);
      })
      .catch((err: unknown) => {
        const code = err instanceof OriginError || err instanceof ScopeError ? err.code : undefined;
        sendResponse({
          ok: false,
          error: err instanceof Error ? err.message : String(err),
          ...(code ? { code } : {}),
        } satisfies ContentScriptResponse);
      });
    return true;
  });
}
