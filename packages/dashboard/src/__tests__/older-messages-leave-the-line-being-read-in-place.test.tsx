// Older messages go in above what is read: the line stays where it is, and a jump to latest never pulls a reader back.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent, act } from '@testing-library/react';

vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'));
});
vi.mock('../hooks/useWebSocket', async () => {
  const { fakeUseWebSocket } = await import('./helpers/frames');
  return { useWebSocket: fakeUseWebSocket };
});

vi.mock('../hooks/useToast', async () => {
  const stub = (await import('./helpers/frames')).fakeToast();
  return { useToast: () => stub.value };
});

import * as api from '../lib/api';
import { chatPage } from './helpers/chat-shell';
import { resetFrames } from './helpers/frames';

const row = (id: string, role: string, content: string) => ({ id, role, content, createdAt: '2026-10-30T10:00:00.000Z', attachments: null, conversationId: null });
const newest = Array.from({ length: 50 }, (_, i) => row(`n${i}`, 'assistant', `newest row ${i}`));

/** A chat whose every answer is 100 px high, in a window of 500 px. */
async function chatWith(older: () => Promise<unknown>) {
  vi.mocked(api.getAgent).mockResolvedValue({ ok: true, data: { id: 'primary', status: 'idle' } } as never);
  vi.mocked(api.getChatHistory).mockImplementation((async (_id: string, _l?: number, before?: string) =>
    (before ? older() : { ok: true, data: newest })) as never);
  const view = render(chatPage);
  await screen.findByText('newest row 49');
  const scroller = view.container.querySelector('.dojo3-chat-scroll') as HTMLElement;
  let top = 0;
  Object.defineProperty(scroller, 'scrollHeight', { configurable: true, get: () => 100 * scroller.querySelectorAll('.bubble-assistant').length });
  Object.defineProperty(scroller, 'clientHeight', { configurable: true, value: 500 });
  Object.defineProperty(scroller, 'scrollTop', { configurable: true, get: () => top, set: (v: number) => { top = Math.min(v, scroller.scrollHeight - 500); } });
  // The load lands at the bottom two frames after its rows show.
  await act(() => new Promise((r) => setTimeout(r, 100)));
  const scrollTo = (v: number) => { scroller.scrollTop = v; fireEvent.scroll(scroller); };
  return { scroller, scrollTo };
}

describe('the reading place', () => {
  beforeEach(() => resetFrames());

  it('holds when older messages load, counting what was scrolled meanwhile', async () => {
    let answer!: (v: unknown) => void;
    const { scroller, scrollTo } = await chatWith(() => new Promise((r) => { answer = r; }));
    await waitFor(() => { scrollTo(60); expect(answer).toBeDefined(); });
    scrollTo(30);
    await act(async () => { answer({ ok: true, data: Array.from({ length: 10 }, (_, i) => row(`o${i}`, 'assistant', `older row ${i}`)) }); });
    await screen.findByText('older row 0');
    expect(scroller.scrollTop).toBe(1030);
  });

  it('stays with a reader who scrolls up right after a jump to latest', async () => {
    const { scroller, scrollTo } = await chatWith(async () => ({ ok: true, data: [] }));
    scrollTo(1000);
    fireEvent.click(await screen.findByRole('button', { name: 'Jump to latest messages' }));
    expect(scroller.scrollTop).toBe(4500);
    scrollTo(2000);
    await act(() => new Promise((r) => setTimeout(r, 400)));
    expect(scroller.scrollTop).toBe(2000);
    expect(screen.queryByRole('button', { name: 'Jump to latest messages' })).not.toBeNull();
  });
});
