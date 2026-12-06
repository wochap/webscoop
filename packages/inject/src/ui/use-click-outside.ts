import { useEffect, useRef, type RefObject } from 'react';

/**
 * Close a floating menu or popover when the user clicks outside `refs`
 * (inside the panel's closed ShadowRoot or on the host page) or presses Escape.
 */
export function useClickOutside(
  open: boolean,
  refs: readonly RefObject<HTMLElement | null>[],
  onClose: () => void,
  { escape = true }: { escape?: boolean } = {},
): void {
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const refsRef = useRef(refs);
  refsRef.current = refs;

  useEffect(() => {
    if (!open) return;
    const anchor = refsRef.current.map((r) => r.current).find((el): el is HTMLElement => el !== null);
    if (!anchor) return;
    const doc = anchor.ownerDocument;
    const root = anchor.getRootNode() as Document | ShadowRoot;
    const host = root instanceof ShadowRoot ? root.host : null;
    const win = doc.defaultView ?? window;
    const targets: EventTarget[] = root === doc ? [win] : [root, win];

    const inside = (e: Event) => {
      const path = typeof e.composedPath === 'function' ? e.composedPath() : [];
      const target = e.target instanceof Node ? e.target : null;
      return refsRef.current.some((r) => {
        const el = r.current;
        if (!el) return false;
        return path.includes(el) || (target !== null && el.contains(target));
      });
    };

    const onDown = (e: Event) => {
      // A closed shadow root hides its nodes from the path seen by window listeners;
      // events from inside the panel are judged by the shadow root listener instead.
      if (e.currentTarget !== root && host && typeof e.composedPath === 'function' && e.composedPath().includes(host)) return;
      if (!inside(e)) closeRef.current();
    };

    const onKey = (e: Event) => {
      if ((e as KeyboardEvent).key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        closeRef.current();
      }
    };

    for (const t of targets) {
      t.addEventListener('pointerdown', onDown, true);
      t.addEventListener('mousedown', onDown, true);
      if (escape) t.addEventListener('keydown', onKey, true);
    }
    return () => {
      for (const t of targets) {
        t.removeEventListener('pointerdown', onDown, true);
        t.removeEventListener('mousedown', onDown, true);
        if (escape) t.removeEventListener('keydown', onKey, true);
      }
    };
  }, [open, escape]);
}
