// A live message that the server marks as a working note is drawn as one at once, not as a reply that a reload
// would later take away.

import { it, expect, vi, afterEach } from 'vitest';
import { render, screen, act, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ReactElement } from 'react';
import { emitFrame } from './helpers/frames';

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
afterEach(() => { vi.resetAllMocks(); });

it('a working note that arrives live is drawn folded, as a note', async () => {
  vi.mocked(api).getChatHistory.mockResolvedValue({ ok: true, data: [] });
  vi.mocked(api).getAgent.mockResolvedValue({
    ok: true, data: { id: AGENT, name: 'Agent', status: 'idle', inFlight: { turn: 0, background: 0 } },
  } as unknown as Awaited<ReturnType<typeof api.getAgent>>);
  render(chat());
  await waitFor(() => expect(vi.mocked(api).getAgent).toHaveBeenCalled());
  await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
  const message = (id: string, content: string, displayKind: string) => ({
    agentId: AGENT, message: { id, role: 'assistant', content, displayKind, createdAt: new Date().toISOString(), conversationId: 'c1' },
  });
  act(() => {
    emitFrame('chat:message', message('n1', 'checking the ledger first', 'working-note'));
    emitFrame('chat:message', message('a1', 'the total is 40', 'agent-text'));
  });
  await waitFor(() => expect(screen.queryByText('the total is 40')).not.toBeNull());
  expect(screen.getByText('checking the ledger first').closest('button')?.getAttribute('aria-expanded')).toBe('false');
});
