// His reply ended while the connection was down and the agent is busy with other work when the page is back:
// the dots and Stop go, unless the running turn answers a person or a message of his still waits. A page just
// opened shows the same.

import { it, expect, vi, afterEach } from 'vitest';
import { render, screen, act, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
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
import { AuthProvider } from '../hooks/useAuth';
import { Chat } from '../pages/Chat';
import { ActiveAgentProvider } from '../components/ActiveAgentProvider';
import { RightDockProvider } from '../components/RightDockProvider';
import { TechniqueSessionProvider } from '../components/TechniqueSessionProvider';
import { OrbProvider } from '../components/orb/OrbProvider';

const AGENT = 'primary';
const chat = () => (
  <MemoryRouter>
    <AuthProvider><OrbProvider><ActiveAgentProvider>
      <RightDockProvider><TechniqueSessionProvider><Chat /></TechniqueSessionProvider></RightDockProvider>
    </ActiveAgentProvider></OrbProvider></AuthProvider>
  </MemoryRouter>
);
const stop = () => screen.queryByRole('button', { name: 'Stop' });

afterEach(() => { vi.resetAllMocks(); resetFrames(); });

const answer = (data: object) => ({
  ok: true, data: { id: AGENT, name: 'Agent', inFlight: { turn: 0, background: 0 }, ...data },
} as unknown as Awaited<ReturnType<typeof api.getAgent>>);

// The page heard the start of his turn and lost the connection before its end.
it.each([
  { turnForPerson: false, ownerWaiting: false, stays: false },
  { turnForPerson: false, ownerWaiting: true, stays: true },
  { turnForPerson: true, ownerWaiting: false, stays: true },
  { turnForPerson: true, ownerWaiting: true, stays: true },
])('working after a reconnect, turn for a person: $turnForPerson, message waiting: $ownerWaiting', async ({ stays, ...awaited }) => {
  vi.mocked(api).getChatHistory.mockResolvedValue({ ok: true, data: [] });
  vi.mocked(api).getAgent.mockResolvedValue(answer({ status: 'idle' }));
  const { rerender } = render(chat());
  await waitFor(() => expect(vi.mocked(api).getAgent).toHaveBeenCalled());
  await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
  act(() => { emitFrame('agent:status', { agentId: AGENT, status: 'working', turnKind: 'user', userFacing: true }); });
  await waitFor(() => expect(stop()).not.toBeNull());

  vi.mocked(api).getAgent.mockResolvedValue(answer({ status: 'working', awaited }));
  const asked = vi.mocked(api).getChatHistory.mock.calls.length;
  setReconnectCount(1);
  rerender(chat());
  await waitFor(() => expect(vi.mocked(api).getChatHistory.mock.calls.length).toBeGreaterThan(asked));
  await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
  expect(stop() !== null).toBe(stays);
});

// A page that has heard no frame at all has only the answer to go by.
it.each([
  { turnForPerson: false, ownerWaiting: false, shown: false },
  { turnForPerson: false, ownerWaiting: true, shown: true },
  { turnForPerson: true, ownerWaiting: false, shown: true },
])('working when the page opens, turn for a person: $turnForPerson, message waiting: $ownerWaiting', async ({ shown, ...awaited }) => {
  vi.mocked(api).getChatHistory.mockResolvedValue({ ok: true, data: [] });
  vi.mocked(api).getAgent.mockResolvedValue(answer({ status: 'working', awaited }));
  render(chat());
  await waitFor(() => expect(vi.mocked(api).getChatHistory).toHaveBeenCalled());
  await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
  expect(stop() !== null).toBe(shown);
});
