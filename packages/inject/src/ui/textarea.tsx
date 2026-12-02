import {
  forwardRef,
  useCallback,
  useLayoutEffect,
  useRef,
  type KeyboardEvent,
  type TextareaHTMLAttributes,
} from 'react';

export interface TextareaProps extends Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, 'onChange' | 'onSubmit'> {
  value: string;
  onChange: (value: string) => void;
  onSubmit?: () => void;
  error?: string | boolean;
  maxHeight?: number;
}

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaProps>(function Textarea(
  { value, onChange, onSubmit, error, maxHeight = 112, rows = 2, className, onKeyDown, ...rest },
  forwardedRef,
) {
  const innerRef = useRef<HTMLTextAreaElement | null>(null);

  const setRef = useCallback(
    (node: HTMLTextAreaElement | null) => {
      innerRef.current = node;
      if (typeof forwardedRef === 'function') forwardedRef(node);
      else if (forwardedRef) forwardedRef.current = node;
    },
    [forwardedRef],
  );

  useLayoutEffect(() => {
    const el = innerRef.current;
    if (!el) return;
    el.style.height = 'auto';
    const next = Math.min(el.scrollHeight, maxHeight);
    if (next > 0) el.style.height = `${next}px`;
    el.style.overflowY = el.scrollHeight > maxHeight ? 'auto' : 'hidden';
  }, [value, maxHeight]);

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      e.stopPropagation();
      onSubmit?.();
      return;
    }
    if (e.key === 'Enter') {
      // Allow native newline insertion while preventing ancestor form/row handlers from closing the editor.
      e.stopPropagation();
    }
    onKeyDown?.(e);
  };

  return (
    <textarea
      ref={setRef}
      rows={rows}
      value={value}
      className={`ws-textarea${error ? ' ws-textarea-error' : ''}${className ? ` ${className}` : ''}`}
      onChange={(e) => onChange(e.target.value)}
      onKeyDown={handleKeyDown}
      {...rest}
    />
  );
});
