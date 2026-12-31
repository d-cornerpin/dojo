// The idle that ends a turn can be lost while the connection is down. After the reconnect an agent that
// answers "idle" is no longer waited on: its later background work shows no Stop control.

import { it, expect, vi, afterEach } from 'vitest';
import { render, screen, act, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ReactElement } from 'react';
import { emitFrame, setReconnectCount } from './helpers/frames';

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

afterEach(() => { vi.resetAllMocks(); });

it('a background turn after a reconnect shows no Stop for a reply that already ended', async () => {
  vi.mocked(api).getChatHistory.mockResolvedValue({ ok: true, data: [] });
  vi.mocked(api).getAgent.mockResolvedValue({
    ok: true, data: { id: AGENT, name: 'Agent', status: 'idle', inFlight: { turn: 0, background: 0 } },
  } as unknown as Awaited<ReturnType<typeof api.getAgent>>);
  const { rerender } = render(chat());
  await waitFor(() => expect(vi.mocked(api).getAgent).toHaveBeenCalled());
  await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
  act(() => { emitFrame('agent:status', { agentId: AGENT, status: 'working', userFacing: true }); });
  await waitFor(() => expect(stop()).not.toBeNull());

  setReconnectCount(1);
  rerender(chat());
  await waitFor(() => expect(stop()).toBeNull());

  act(() => { emitFrame('agent:status', { agentId: AGENT, status: 'working', turnKind: 'a2a', userFacing: false }); });
  expect(stop()).toBeNull();
});
