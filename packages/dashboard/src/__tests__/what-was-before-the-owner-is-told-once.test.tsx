import { act, fireEvent, render, screen, type RenderResult } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi, type MockInstance } from 'vitest';
import type { ReactElement } from 'react';
import { emitFrame, resetFrames } from './helpers/frames';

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

const row = (id: string, content: string) => ({ id, agentId: 'primary', role: 'assistant', content, createdAt: new Date().toISOString(), conversationId: 'c1' });
const arrives = (id: string, content: string) => act(async () => { emitFrame('chat:message', { agentId: 'primary', message: row(id, content) }); });
const sign = () => fireEvent.keyDown(window, { key: 'Shift' });
const told = () => vi.mocked(api.markActivitySeen).mock.calls.map(([what]) => what);
let page: RenderResult;
const lastBubble = () => [...document.querySelectorAll('[data-said]')].at(-1) ?? null;
let onTop = lastBubble;
let shown: MockInstance;

// The test browser lays nothing out: every element is a screen high, and the last bubble lies on top.
beforeEach(async () => {
  resetFrames();
  vi.clearAllMocks();
  onTop = lastBubble;
  shown = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 400, 600));
  document.elementFromPoint = () => onTop();
  vi.mocked(api.markActivitySeen).mockResolvedValue({ ok: true, data: null });
  vi.mocked(api.getChatHistory).mockResolvedValue({ ok: true, data: [row('old', 'Said before'), row('newest', 'Said last')] } as never);
  page = render(chatPage);
  await screen.findByText('Said last');
  await act(async () => {});   // the welcome has its answer
});
afterEach(() => { page.unmount(); vi.restoreAllMocks(); });

it('tells only the newest message of an opened chat, at a sign of him, and again after a change in Activity', async () => {
  expect(told()).toEqual([]);
  sign(); sign();
  expect(told()).toEqual([{ onScreen: ['newest'], live: false }]);
  await act(async () => { emitFrame('activity:changed', {}); });
  sign();
  expect(told()).toHaveLength(2);
});

it('tells a message that came while he was there once, and only when nothing lies over it', async () => {
  await arrives('fresh', 'Just in');
  await arrives('fresh', 'Just in');
  onTop = () => document.body;
  sign();
  expect(told()).toEqual([]);
  onTop = lastBubble;
  sign(); sign();
  expect(told()).toEqual([{ onScreen: ['fresh'], live: true }]);
});

it.each([
  ['under a page', () => { onTop = () => document.body; }, () => { onTop = lastBubble; }],
  ['on a hidden page', () => shown.mockReturnValue('hidden'), () => shown.mockReturnValue('visible')],
])('takes what came %s for no more than the newest of an opened chat', async (_, leave, back) => {
  leave();
  await arrives('fresh', 'Just in');
  sign();
  expect(told()).toEqual([]);
  back();
  sign();
  expect(told()).toEqual([{ onScreen: ['fresh'], live: false }]);
});

it('takes ten minutes without a sign for an absence: his first sign tells nothing, and what waited is no longer live', async () => {
  const later = (minutes: number) => { const now = Date.now(); vi.spyOn(Date, 'now').mockReturnValue(now + minutes * 60_000); };
  later(4);
  await arrives('read', 'Read quietly');
  later(4);
  sign();
  expect(told()).toEqual([{ onScreen: ['read'], live: true }]);
  await arrives('night', 'Said in the night');
  later(15);
  sign();
  expect(told()).toHaveLength(1);
  sign();
  expect(told(), 'the welcome is asked first').toHaveLength(1);
  await act(async () => { await vi.mocked(api.getActivitySummary).mock.results.at(-1)!.value; });   // the welcome has its answer
  sign();
  expect(told()[1]).toEqual({ onScreen: ['night'], live: false });
});

it('takes a pointer that did not move for no sign', () => {
  fireEvent(window, new MouseEvent('pointermove'));
  expect(told()).toEqual([]);
});
