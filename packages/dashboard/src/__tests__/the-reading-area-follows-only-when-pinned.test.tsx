import { expect, it, vi } from 'vitest';
import { render } from '@testing-library/react';
import { useRef } from 'react';
import { useFollowGrowth } from '../hooks/useFollowGrowth';

it('follows a resizable reading area only while pinned', () => {
  let notify!: () => void;
  const follow = vi.fn();
  const observe = vi.fn();
  let pinned = false;
  vi.stubGlobal('ResizeObserver', class {
    constructor(cb: () => void) { notify = cb; }
    observe = observe;
    disconnect() {}
  });
  function Chat() {
    const ref = useRef<HTMLDivElement>(null);
    useFollowGrowth(ref, true, () => pinned, follow, 'stable');
    return <main className="dojo3-chat-scroll"><div ref={ref} /></main>;
  }
  const { container } = render(<Chat />);
  expect(observe).toHaveBeenCalledWith(container.querySelector('main'));
  notify();
  expect(follow).not.toHaveBeenCalled();
  pinned = true;
  notify();
  expect(follow).toHaveBeenCalledOnce();
});
