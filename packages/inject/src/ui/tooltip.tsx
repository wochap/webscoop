import {
  cloneElement,
  isValidElement,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type FocusEvent,
  type MouseEvent,
  type ReactElement,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { useOptionalDrawerHost } from './context';

export interface TooltipProps {
  content: ReactNode | string | null | undefined;
  kbd?: string;
  tone?: 'default' | 'danger';
  mono?: boolean;
  delay?: number;
  children: ReactElement;
}

const VIEWPORT_MARGIN = 8;
const GAP = 7;

export function Tooltip({ content, kbd, tone = 'default', mono = false, delay = 250, children }: TooltipProps) {
  const host = useOptionalDrawerHost();
  const id = useId();
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ left: number; top: number; side: 'top' | 'bottom'; arrowLeft: number } | null>(null);
  const triggerRef = useRef<HTMLElement | null>(null);
  const bubbleRef = useRef<HTMLDivElement | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const hide = useCallback(() => {
    clearTimer();
    setOpen(false);
    setPos(null);
  }, [clearTimer]);

  const showDelayed = useCallback(() => {
    clearTimer();
    if (delay <= 0) {
      setOpen(true);
      return;
    }
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      setOpen(true);
    }, delay);
  }, [clearTimer, delay]);

  const showImmediate = useCallback(() => {
    clearTimer();
    setOpen(true);
  }, [clearTimer]);

  useEffect(() => () => clearTimer(), [clearTimer]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') hide();
    };
    const onScroll = () => hide();
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('scroll', onScroll, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, [open, hide]);

  useLayoutEffect(() => {
    if (!open || !triggerRef.current || !bubbleRef.current) return;
    const tr = triggerRef.current.getBoundingClientRect();
    const br = bubbleRef.current.getBoundingClientRect();
    const vw = window.innerWidth || 1024;
    const bw = br.width || 120;
    const bh = br.height || 26;

    let side: 'top' | 'bottom' = 'top';
    let top = tr.top - bh - GAP;
    if (top < VIEWPORT_MARGIN) {
      side = 'bottom';
      top = tr.bottom + GAP;
    }
    const center = tr.left + tr.width / 2;
    const rawLeft = center - bw / 2;
    const maxLeft = Math.max(VIEWPORT_MARGIN, vw - bw - VIEWPORT_MARGIN);
    const left = Math.min(Math.max(VIEWPORT_MARGIN, rawLeft), maxLeft);
    const arrowLeft = Math.min(Math.max(10, center - left), Math.max(10, bw - 10));

    setPos({ left, top, side, arrowLeft });
  }, [open, content, kbd, tone, mono]);

  if (content === null || content === undefined || content === '') {
    return children;
  }

  const childProps = (isValidElement(children) ? children.props : {}) as Record<string, unknown>;
  const isDisabled = Boolean(childProps.disabled);

  const onMouseEnter = (e: MouseEvent) => {
    (childProps.onMouseEnter as ((ev: MouseEvent) => void) | undefined)?.(e);
    showDelayed();
  };
  const onMouseLeave = (e: MouseEvent) => {
    (childProps.onMouseLeave as ((ev: MouseEvent) => void) | undefined)?.(e);
    hide();
  };
  const onFocus = (e: FocusEvent) => {
    (childProps.onFocus as ((ev: FocusEvent) => void) | undefined)?.(e);
    showImmediate();
  };
  const onBlur = (e: FocusEvent) => {
    (childProps.onBlur as ((ev: FocusEvent) => void) | undefined)?.(e);
    hide();
  };

  const trigger = isDisabled ? (
    <span
      ref={(node) => {
        triggerRef.current = node;
      }}
      className="ws-tooltip-anchor"
      onMouseEnter={showDelayed}
      onMouseLeave={hide}
      aria-describedby={open ? id : undefined}
    >
      {children}
    </span>
  ) : (
    cloneElement(children as ReactElement<Record<string, unknown>>, {
      ref: (node: HTMLElement | null) => {
        triggerRef.current = node;
        const origRef = childProps.ref;
        if (typeof origRef === 'function') (origRef as (n: HTMLElement | null) => void)(node);
        else if (origRef && typeof origRef === 'object' && 'current' in origRef) (origRef as { current: HTMLElement | null }).current = node;
      },
      onMouseEnter,
      onMouseLeave,
      onFocus,
      onBlur,
      'aria-describedby': open ? id : childProps['aria-describedby'],
    })
  );

  const portalTarget = host ?? (typeof document !== 'undefined' ? document.body : null);
  const bubble = open && portalTarget
    ? createPortal(
        <div
          ref={bubbleRef}
          id={id}
          role="tooltip"
          data-ws="tooltip"
          data-side={pos?.side ?? 'top'}
          data-tone={tone}
          className={`ws-tooltip${tone === 'danger' ? ' ws-tooltip-danger' : ''}${mono ? ' ws-tooltip-mono' : ''}`}
          style={{
            left: pos ? `${pos.left}px` : '-9999px',
            top: pos ? `${pos.top}px` : '-9999px',
            visibility: pos ? 'visible' : 'hidden',
          }}
        >
          <span className="ws-tooltip-text">{content}</span>
          {kbd && <kbd className="ws-tooltip-kbd">{kbd}</kbd>}
          <span
            className="ws-tooltip-arrow"
            style={{ left: pos ? `${pos.arrowLeft}px` : '50%' }}
            aria-hidden="true"
          />
        </div>,
        portalTarget,
      )
    : null;

  return (
    <>
      {trigger}
      {bubble}
    </>
  );
}
