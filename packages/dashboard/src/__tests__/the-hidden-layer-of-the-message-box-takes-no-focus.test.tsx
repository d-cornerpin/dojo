// The message box and the drop zone share one place; the one that is not showing is out of the Tab order.

import { describe, it, expect, vi, beforeAll, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
vi.mock('../hooks/useWebSocket', async () => {
  const { fakeUseWebSocket } = await import('./helpers/frames');
  return { useWebSocket: fakeUseWebSocket };
});
vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'));
});

import { ToastProvider } from '../hooks/useToast';
import { Dojo3Composer } from '../components/Dojo3Composer';
import { loadStyles } from './helpers/styles';

const shows = (el: Element) => getComputedStyle(el.closest('.composer__layer')!).visibility;

// happy-dom keeps a computed style once asked, so each state is read in a page of its own.
function open(clicks: number) {
  render(<ToastProvider><div className="dojo3-stage"><Dojo3Composer agentId={`agent-${clicks}`} onSend={() => {}} /></div></ToastProvider>);
  for (let i = 0; i < clicks; i++) fireEvent.click(document.getElementById('attachBtn')!);
  return [shows(screen.getByRole('textbox', { hidden: true })), shows(screen.getByText('Drop files here or click to browse'))];
}

describe('the two layers of the message box', () => {
  beforeAll(loadStyles);
  afterEach(cleanup);

  it('hides the drop zone while the box is showing', () => {
    expect(open(0)).toEqual(['visible', 'hidden']);
  });

  it('hides the box while the drop zone is showing', () => {
    expect(open(1)).toEqual(['hidden', 'visible']);
  });

  it('gives the box its caret back when it returns', () => {
    open(0);
    const box = screen.getByRole('textbox');
    box.focus();
    fireEvent.click(document.getElementById('attachBtn')!);
    box.blur(); // the browser does this to a hidden box
    fireEvent.click(document.getElementById('attachBtn')!);
    expect(document.activeElement).toBe(box);
  });
});
