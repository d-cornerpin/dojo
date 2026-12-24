// A history that failed to load and arrives with the reconnect is no longer reported as failed.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ReactElement } from 'react';
import { resetFrames, setReconnectCount } from './helpers/frames';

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
  return {
    useToast: () => stub.value,
    ToastProvider: ({ children }: { children: ReactElement }) => children,
  };
});

import * as api from '../lib/api';
import { AuthProvider } from '../hooks/useAuth';
import { Chat } from '../pages/Chat';
import { ActiveAgentProvider } from '../components/ActiveAgentProvider';
import { RightDockProvider } from '../components/RightDockProvider';
import { TechniqueSessionProvider } from '../components/TechniqueSessionProvider';
import { OrbProvider } from '../components/orb/OrbProvider';

const shell = (page: ReactElement) => (
  <MemoryRouter>
    <AuthProvider><OrbProvider><ActiveAgentProvider>
      <RightDockProvider><TechniqueSessionProvider>{page}</TechniqueSessionProvider></RightDockProvider>
    </ActiveAgentProvider></OrbProvider></AuthProvider>
  </MemoryRouter>
);

const row = { id: 'm1', role: 'user', content: 'first question here', createdAt: '2026-10-30T10:00:00.000Z', attachments: [], conversationId: 'c1' };

describe('a chat that failed to load', () => {
  it('drops the note once the reconnect brings the messages', async () => {
    resetFrames();
    vi.mocked(api.getAgent).mockResolvedValue({ ok: true, data: { id: 'primary', status: 'idle' } } as never);
    vi.mocked(api.getChatHistory).mockResolvedValue({ ok: false, error: 'The database is busy.' } as never);
    const { rerender } = render(shell(<Chat />));
    await screen.findByText(/Could not load this chat/);
    vi.mocked(api.getChatHistory).mockResolvedValue({ ok: true, data: [row] } as never);
    setReconnectCount(1);
    rerender(shell(<Chat />));
    await waitFor(() => expect(screen.queryByText('first question here')).not.toBeNull());
    expect(screen.queryByText(/Could not load this chat/)).toBeNull();
  });
});
