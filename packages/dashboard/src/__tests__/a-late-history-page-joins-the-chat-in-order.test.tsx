// A page of history can arrive after live frames, a retraction, an agent switch or a lost connection. The chat
// shows the saved rows in the server's order, then what came since; nothing is lost, doubled or brought back.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act, waitFor } from '@testing-library/react';
import type { ReactElement } from 'react';
import { emitFrame, resetFrames, setReconnectCount } from './helpers/frames';

vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'));
});
vi.mock('../hooks/useWebSocket', async () => {
  const { fakeUseWebSocket } = await import('./helpers/frames');
  return { useWebSocket: fakeUseWebSocket, WebSocketProvider: ({ children }: { children: ReactElement }) => children };
});
vi.mock('../hooks/useToast', async () => {
  const { fakeToast } = await import('./helpers/frames');
  const stub = fakeToast();
  return { useToast: () => stub.value, ToastProvider: ({ children }: { children: ReactElement }) => children };
});

import * as api from '../lib/api';
import { chatPage } from './helpers/chat-shell';

const PRIMARY = 'primary';
const SECOND = 'agent-two';
const row = (id: string, content: string, createdAt = '2026-10-30 10:00:00') =>
  ({ id, role: 'user', content, createdAt, attachments: [], conversationId: 'c1' });
const live = (agentId: string, id: string, content: string) =>
  emitFrame('chat:message', { agentId, message: { ...row(id, content, '2026-10-30T10:00:00.000Z'), agentId } });

/** Every newest-page request waits until the test answers it; older pages are empty. */
const waiting: Array<{ agentId: string; answer: (rows: unknown[]) => Promise<void> }> = [];
const asked = async (n: number) => { await waitFor(() => expect(waiting.length).toBe(n)); return waiting[n - 1]; };
const shownInOrder = (...texts: string[]) => {
  const page = document.querySelector('.dojo3-chat-scroll')?.textContent ?? '';
  const at = texts.map((t) => page.indexOf(t));
  expect(at.every((i) => i >= 0), `all shown: ${at.join()}`).toBe(true);
  expect(at).toEqual([...at].sort((a, b) => a - b));
  for (const t of texts) expect(page.split(t).length - 1, `${t} once`).toBe(1);
};

beforeEach(() => {
  resetFrames();
  waiting.length = 0;
  vi.mocked(api).getAgent.mockImplementation((async (id: string) => ({
    ok: true, data: { id, name: id, status: 'idle', inFlight: { turn: 0, background: 0 } },
  })) as never);
  vi.mocked(api).getChatHistory.mockImplementation(((agentId: string, _l?: number, before?: string) => (before
    ? Promise.resolve({ ok: true, data: [] })
    : new Promise((resolve) => {
      waiting.push({ agentId, answer: (rows) => act(async () => { resolve({ ok: true, data: rows }); await new Promise((r) => setTimeout(r, 20)); }) });
    }))) as never);
});
afterEach(() => { vi.resetAllMocks(); });

describe('a history page that comes late', () => {
  it('keeps what arrived while it was read, and does not bring back a retracted message', async () => {
    render(chatPage);
    const first = await asked(1);
    act(() => {
      live(PRIMARY, 'gone', 'a line taken back');
      emitFrame('chat:retract', { agentId: PRIMARY, messageId: 'gone' });
      live(PRIMARY, 'new', 'came while loading');
    });
    await first.answer([row('old', 'an old line'), row('gone', 'a line taken back')]);
    shownInOrder('an old line', 'came while loading');
    expect(screen.queryByText('a line taken back')).toBeNull();
  });

  it('shows an answer that was taken back once and then saved under the same id', async () => {
    render(chatPage);
    await (await asked(1)).answer([row('a', 'line one')]);
    act(() => { emitFrame('chat:retract', { agentId: PRIMARY, messageId: 'r' }); });
    setReconnectCount(1);
    act(() => { live(PRIMARY, 'b', 'line two'); });
    await (await asked(2)).answer([row('a', 'line one'), row('b', 'line two'), row('r', 'the second try')]);
    shownInOrder('line one', 'line two', 'the second try');
  });

  it('shows a message sent again under its id once, with its new words', async () => {
    render(chatPage);
    await (await asked(1)).answer([row('a', 'line one')]);
    act(() => { live(PRIMARY, 'spoken', 'paint the shed'); live(PRIMARY, 'b', 'line two'); });
    act(() => { live(PRIMARY, 'spoken', 'paint the shed and then the fence'); });
    shownInOrder('line one', 'paint the shed', 'and then the fence', 'line two');
  });

  it('stays out of the chat of another agent', async () => {
    render(chatPage);
    const first = await asked(1);
    act(() => { screen.getByText('switch-agent').click(); });
    const second = await asked(2);
    expect(second.agentId).toBe(SECOND);
    act(() => { live(SECOND, 's2', 'the second agent speaks'); });
    await second.answer([row('s1', 'the second agent before')]);
    await first.answer([row('p1', 'the first agent late')]);
    shownInOrder('the second agent before', 'the second agent speaks');
    expect(screen.queryByText('the first agent late')).toBeNull();
  });

  it('after a lost connection puts the missed lines between the shown ones and the newest, and drops what is gone', async () => {
    const view = render(chatPage);
    await (await asked(1)).answer([row('a', 'line one')]);
    act(() => { live(PRIMARY, 'b', 'line two'); live(PRIMARY, 'x', 'taken back in the gap'); });
    setReconnectCount(1);
    act(() => { live(PRIMARY, 'b2', 'line three'); }); // draws the page again, now with the new count
    const again = await asked(2);
    act(() => { live(PRIMARY, 'd', 'line five'); });
    await again.answer([row('b', 'line two'), row('b2', 'line three'), row('c', 'line four')]);
    shownInOrder('line one', 'line two', 'line three', 'line four', 'line five');
    expect(screen.queryByText('taken back in the gap')).toBeNull();
  });
});
