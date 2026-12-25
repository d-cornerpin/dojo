// The chat makes room for the message box's real height, and follows it only for a reader at the bottom.

import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';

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
import { loadStyles } from './helpers/styles';

const row = (id: string, role: string, content: string) => ({ id, role, content, createdAt: '2026-10-30T10:00:00.000Z', attachments: null, conversationId: null });
const watched = new Map<Element, () => void>();
class FakeResizeObserver {
  constructor(private cb: () => void) {}
  observe(el: Element) { watched.set(el, this.cb); }
  disconnect() {}
  unobserve() {}
}

describe('a message box that grows', () => {
  it('tells the stage its height and keeps a reader at the bottom there, but moves no other', async () => {
    vi.stubGlobal('ResizeObserver', FakeResizeObserver);
    loadStyles();
    vi.mocked(api.getAgent).mockResolvedValue({ ok: true, data: { id: 'primary', status: 'idle' } } as never);
    vi.mocked(api.getChatHistory).mockResolvedValue({ ok: true, data: [row('a1', 'assistant', 'the answer')] } as never);
    const view = render(chatPage);
    await screen.findByText('the answer');
    await act(() => new Promise((r) => setTimeout(r, 100)));
    const scroller = view.container.querySelector('.dojo3-chat-scroll') as HTMLElement;
    const box = view.container.querySelector('.composer') as HTMLElement;
    let top = 0;
    let height = 2000;
    Object.defineProperty(scroller, 'scrollHeight', { configurable: true, get: () => height });
    Object.defineProperty(scroller, 'clientHeight', { configurable: true, value: 500 });
    Object.defineProperty(scroller, 'scrollTop', { configurable: true, get: () => top, set: (v: number) => { top = Math.min(v, height - 500); } });
    const grow = (boxHeight: number) => {
      height += 100;
      Object.defineProperty(box, 'offsetHeight', { configurable: true, value: boxHeight });
      act(() => watched.get(box)!());
    };

    grow(225);
    expect(box.parentElement!.style.getPropertyValue('--composer-h')).toBe('225px');
    expect(scroller.scrollTop).toBe(1600);

    scroller.scrollTop = 300;
    fireEvent.scroll(scroller);
    grow(250);
    expect(scroller.scrollTop).toBe(300);
  });
});
