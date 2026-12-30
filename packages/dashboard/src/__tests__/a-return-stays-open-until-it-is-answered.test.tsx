import { act, fireEvent, screen, waitFor, type RenderResult } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { ReactElement } from 'react';

vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'));
});
// As the real one, a new connection draws everything that reads it again.
const socket = vi.hoisted(() => {
  const draws = new Set<() => void>();
  let count = 0;
  return { watch: (draw: () => void) => { draws.add(draw); return () => { draws.delete(draw); }; }, count: () => count,
    reconnect: () => { count++; draws.forEach((draw) => draw()); } };
});
vi.mock('../hooks/useWebSocket', async () => {
  const { fakeUseWebSocket } = await import('./helpers/frames');
  const { useSyncExternalStore } = await import('react');
  return { useWebSocket: () => ({ ...fakeUseWebSocket(), reconnectCount: useSyncExternalStore(socket.watch, socket.count) }), WebSocketProvider: ({ children }: { children: ReactElement }) => children };
});
vi.mock('../hooks/useToast', async () => {
  const { fakeToast } = await import('./helpers/frames');
  const stub = fakeToast();
  return { useToast: () => stub.value, ToastProvider: ({ children }: { children: ReactElement }) => children };
});

import * as api from '../lib/api';
import { box, brought, comeHome, go, later, sign, summary, welcome } from './helpers/welcome';
import { emitFrame } from './helpers/frames';

const fare = brought('fare', 7, 'The fare dropped');
const plan = { ok: true, data: { status: 'open', state: { kind: 'canvas', title: 'Plan', html: '<p>Plan</p>' } } };
const canvas = () => vi.mocked(api.getCanvas).mockResolvedValue(plan as never);
const after = (ms: number, answer: object) => () => new Promise((r) => { setTimeout(() => r(answer), ms); }) as never;
const onPhone = () => vi.spyOn(window, 'matchMedia').mockImplementation((media) => ({ matches: media.includes('max-width: 768px'), media, addEventListener: () => {}, removeEventListener: () => {} }) as never);
const greeted = () => vi.mocked(api.markGreeted).mock.calls;

let page: RenderResult;
afterEach(() => {
  page.unmount();
  localStorage.clear();
  vi.restoreAllMocks();
  vi.mocked(api.getCanvas).mockResolvedValue({ ok: true, data: null } as never);
  vi.mocked(api.getAgent).mockResolvedValue({ ok: true, data: [] } as never);
});

it('stands beside an open canvas on a desktop, on a load and on a return', async () => {
  canvas();
  page = await comeHome(fare);
  await waitFor(() => expect(welcome()).toBeTruthy());
  const chat = await screen.findByRole('button', { name: 'Chat' });
  await act(async () => { fireEvent.click(chat); });
  summary(brought('train', 8, 'The train is late'));
  later(10);
  await sign();
  await waitFor(() => expect(welcome()?.textContent).toContain('The train is late'));
  await waitFor(() => expect(greeted()).toEqual([[7], [8]]));
});

it('waits on a phone until the canvas is closed', async () => {
  canvas();
  onPhone();
  page = await comeHome(fare);
  await screen.findByRole('button', { name: 'Chat' });   // the canvas stands over the chat
  await sign();
  expect(welcome()).toBeNull();
  expect(greeted()).toEqual([]);
  expect(api.markActivitySeen).not.toHaveBeenCalled();
  await act(async () => { emitFrame('dock:collapse', { agentId: 'primary' }); });
  await waitFor(() => expect(welcome()).toBeTruthy());
  await waitFor(() => expect(greeted()).toEqual([[7]]));
});

it.each([
  ['sends something', async () => { fireEvent.change(box(), { target: { value: 'Hello' } }); await act(async () => { fireEvent.keyDown(box(), { key: 'Enter' }); }); }],
  ['opens Activity', async () => { await go('/activity'); await go('/'); }],
])('is spent on a phone when he first %s', async (_, turn) => {
  canvas();
  onPhone();
  page = await comeHome(fare);
  await turn();
  await act(async () => { emitFrame('dock:collapse', { agentId: 'primary' }); });
  expect(welcome()).toBeNull();
  expect(greeted()).toEqual([]);
});

it('asks for the canvas before it comes', async () => {
  let answer = (_: unknown) => {};
  vi.mocked(api.getCanvas).mockReturnValue(new Promise((r) => { answer = r; }) as never);
  page = await comeHome(fare);
  expect(welcome()).toBeNull();
  await act(async () => { answer({ ok: true, data: null }); });
  await waitFor(() => expect(welcome()).toBeTruthy());
});

it('comes when the canvas could not be read', async () => {
  vi.mocked(api.getCanvas).mockResolvedValue({ ok: false, error: 'broken' } as never);
  page = await comeHome(fare);
  expect(welcome()).toBeTruthy();
});

it('waits for the canvas once more when the connection is back', async () => {
  onPhone();
  vi.mocked(api.getCanvas).mockResolvedValue({ ok: false, error: 'no network' } as never);
  page = await comeHome();
  vi.mocked(api.getActivitySummary).mockResolvedValue({ ok: false, error: 'no network' } as never);
  later(10);
  await sign();
  vi.mocked(api.getActivitySummary).mockImplementation(after(5, { ok: true, data: { unread: 1, welcome: [fare], through: 7 } }));
  vi.mocked(api.getCanvas).mockImplementation(after(15, plan));
  await act(async () => { socket.reconnect(); });
  await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
  expect(welcome()).toBeNull();
  expect(greeted()).toEqual([]);
});

it('comes at the main agent when the helper whose chat was open has ended', async () => {
  vi.mocked(api.getAgent).mockImplementation(async (id) => (id === 'helper' ? { ok: false, status: 404, error: 'gone' } : { ok: true, data: [] }) as never);
  localStorage.setItem('dojo_active_agent', JSON.stringify({ id: 'helper', name: 'Helper' }));
  page = await comeHome(fare);
  expect(welcome()).toBeTruthy();
  expect(greeted()).toEqual([[7]]);
});

it('is asked again when the Dojo did not answer', async () => {
  page = await comeHome();
  vi.mocked(api.getActivitySummary).mockResolvedValue({ ok: false, error: 'no network' } as never);
  later(10);
  await sign();
  expect(welcome()).toBeNull();
  summary(fare);
  await act(async () => { socket.reconnect(); });
  await waitFor(() => expect(welcome()).toBeTruthy());
  await waitFor(() => expect(greeted()).toEqual([[7]]));
});
