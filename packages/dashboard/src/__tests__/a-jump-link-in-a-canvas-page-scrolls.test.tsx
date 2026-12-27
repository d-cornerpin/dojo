// A `#place` link in a page on the canvas scrolls to the place and does not load another page into the frame.
import { describe, it, expect, vi } from 'vitest';
import { render } from '@testing-library/react';

vi.mock('../hooks/useWebSocket', () => ({ useWebSocket: () => ({ subscribe: () => () => {} }) }));
vi.mock('../components/ActiveAgentProvider', () => ({ useActiveAgent: () => ({ agentId: 'a' }) }));
vi.mock('../components/RightDockProvider', () => ({ useRightDock: () => ({ close: () => {} }) }));

import { CanvasView } from '../components/CanvasView';

describe('a jump link on the canvas', () => {
  it('scrolls to its target', () => {
    const view = render(<CanvasView dock={{ kind: 'canvas', html: '<a href="#costs">Costs</a><h2 id="costs">Costs</h2>' }} />);
    const page = view.container.querySelector('iframe')!.getAttribute('srcdoc')!;
    view.unmount();
    // The frame's own run of the page: its markup, then its scripts.
    document.body.innerHTML = page;
    for (const script of document.body.querySelectorAll('script')) new Function(script.textContent!)();
    const scrolled = vi.fn();
    document.getElementById('costs')!.scrollIntoView = scrolled;
    const click = new MouseEvent('click', { bubbles: true, cancelable: true });
    document.querySelector('a')!.dispatchEvent(click);
    expect(click.defaultPrevented).toBe(true);
    expect(scrolled).toHaveBeenCalled();
  });
});
