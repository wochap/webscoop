// @vitest-environment jsdom
import { createRef } from 'react';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Textarea } from '../src/ui/textarea';

afterEach(cleanup);

describe('Reusable <Textarea> component (Section S2)', () => {
  it('allows Enter and Shift+Enter for newlines without calling onSubmit or bubbling to parent', () => {
    const onSubmit = vi.fn();
    const parentKeyDown = vi.fn();
    const view = render(
      <div onKeyDown={parentKeyDown}>
        <Textarea value="line 1" onChange={() => {}} onSubmit={onSubmit} />
      </div>,
    );
    const el = view.container.querySelector('textarea')!;
    const enterEv = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    el.dispatchEvent(enterEv);
    expect(enterEv.defaultPrevented).toBe(false);

    const shiftEnterEv = new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true, cancelable: true });
    el.dispatchEvent(shiftEnterEv);
    expect(shiftEnterEv.defaultPrevented).toBe(false);

    expect(onSubmit).not.toHaveBeenCalled();
    expect(parentKeyDown).not.toHaveBeenCalled();
  });

  it('invokes onSubmit on Ctrl+Enter and Meta+Enter', () => {
    const onSubmit = vi.fn();
    const view = render(<Textarea value="goal" onChange={() => {}} onSubmit={onSubmit} />);
    const el = view.container.querySelector('textarea')!;

    fireEvent.keyDown(el, { key: 'Enter', ctrlKey: true });
    expect(onSubmit).toHaveBeenCalledTimes(1);

    fireEvent.keyDown(el, { key: 'Enter', metaKey: true });
    expect(onSubmit).toHaveBeenCalledTimes(2);
  });

  it('applies error class and forwards ref', () => {
    const ref = createRef<HTMLTextAreaElement>();
    const view = render(<Textarea ref={ref} value="" onChange={() => {}} error />);
    const el = view.container.querySelector('textarea')!;
    expect(el.className).toContain('ws-textarea-error');
    expect(ref.current).toBe(el);
  });
});
