// While an agent's hand-over of the Mac stands, the message that asked for it and the live view hold its buttons, and no other message does.
import { beforeEach, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactElement } from 'react';

vi.mock('@novnc/novnc/core/rfb.js', async () => ({ default: (await import('./helpers/fake-rfb')).FakeRfb }));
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
import { FakeRfb } from './helpers/fake-rfb';
import { emitFrame, resetFrames } from './helpers/frames';

const said = (id: string, content: string) => ({ id, role: 'assistant', content, createdAt: new Date().toISOString(), modelId: null, source: null, origin: null, conversationId: 'owner', displayKind: null, attachments: null });
const handover = (id: string, agentName = 'Desk') => ({ id, agentName, seen: true, asks: { questions: ['Airport'], channel: 'dashboard' }, mac: { live: true } });
let yours: object[];
const change = (now: object[]) => { yours = now; emitFrame('activity:changed'); };
const returns = () => screen.queryAllByRole('button', { name: /^Return to/ });
const under = (words: string) => within(screen.getByText(words).closest<HTMLElement>('[data-said]')!);
async function show(...now: object[]) {
  yours = now;
  render(chatPage);
  await screen.findByText('Please fill in Airport.');
}

beforeEach(() => {
  FakeRfb.reset();
  resetFrames();
  vi.mocked(api.getAgent).mockResolvedValue({ ok: true, data: { id: 'primary', status: 'idle' } } as never);
  vi.mocked(api.getChatHistory).mockImplementation((async (_id: string, _n?: number, before?: string) =>
    ({ ok: true, data: before ? [] : [said('m1', 'City is set.'), said('m2', 'Please fill in Airport.')] })) as never);
  vi.mocked(api.getActivity).mockImplementation((async () => ({ ok: true, data: { items: yours } })) as never);
  vi.mocked(api.returnMac).mockReset().mockImplementation(async (id) => { change(yours.filter((i) => (i as { id: string }).id !== id)); return { ok: true, data: null }; });
});

it('the message that asked holds both buttons until he gives the Mac back there', async () => {
  await show(handover('m2'));
  fireEvent.click(await under('Please fill in Airport.').findByRole('button', { name: 'Return to agent' }));
  await waitFor(() => expect(returns()).toEqual([]));
  expect(screen.queryByRole('button', { name: 'Open the Mac' })).toBeNull();
  expect(vi.mocked(api.returnMac).mock.calls).toEqual([['m2']]);
});

it('the live view holds it beside Take control, and both places lose it together', async () => {
  await show(handover('m2'));
  fireEvent.click(await screen.findByRole('button', { name: 'Open the Mac' }));
  await waitFor(() => expect(FakeRfb.instances).toHaveLength(1));
  expect(returns()).toHaveLength(1);
  await act(async () => FakeRfb.last.fire('connect'));
  const take = screen.getByRole('button', { name: 'Take control' });
  fireEvent.click(take);
  expect(FakeRfb.last.viewOnly).toBe(false);
  fireEvent.click(within(take.parentElement!).getByRole('button', { name: 'Return to agent' }));
  expect(FakeRfb.last.viewOnly).toBe(true);
  await waitFor(() => expect(returns()).toEqual([]));
  expect(vi.mocked(api.returnMac).mock.calls).toEqual([['m2']]);
  expect(FakeRfb.last.disconnected).toBe(false);
});

it('it goes when the hand-over ended elsewhere', async () => {
  await show(handover('m2'));
  await waitFor(() => expect(returns()).toHaveLength(1));
  await act(async () => change([]));
  await waitFor(() => expect(returns()).toEqual([]));
  expect(api.returnMac).not.toHaveBeenCalled();
});

it('a hand-over that ends elsewhere ends his control in the live view; control he took with none open stays', async () => {
  await show(handover('m2'));
  fireEvent.click(await screen.findByRole('button', { name: 'Open the Mac' }));
  await waitFor(() => expect(FakeRfb.instances).toHaveLength(1));
  await act(async () => FakeRfb.last.fire('connect'));
  fireEvent.click(screen.getByRole('button', { name: 'Take control' }));
  await act(async () => change([]));
  await waitFor(() => expect(FakeRfb.last.viewOnly).toBe(true));
  fireEvent.click(screen.getByRole('button', { name: 'Take control' }));
  await act(async () => change([]));
  expect(FakeRfb.last.viewOnly).toBe(false);
});

it("another agent's hand-over shows nothing in this chat; with two, the live view names the agents", async () => {
  await show(handover('elsewhere', 'Helper'));
  await waitFor(() => expect(api.getActivity).toHaveBeenCalled());
  expect(returns()).toEqual([]);
  await act(async () => change([handover('m2'), handover('elsewhere', 'Helper')]));
  fireEvent.click(await screen.findByRole('button', { name: 'Open the Mac' }));
  await waitFor(() => expect(FakeRfb.instances).toHaveLength(1));
  await act(async () => FakeRfb.last.fire('connect'));
  fireEvent.click(screen.getByRole('button', { name: 'Return to Helper' }));
  expect(vi.mocked(api.returnMac).mock.calls).toEqual([['elsewhere']]);
  await waitFor(() => expect(returns().map((b) => b.textContent)).toEqual(['Return to agent', 'Return to agent']));
});
