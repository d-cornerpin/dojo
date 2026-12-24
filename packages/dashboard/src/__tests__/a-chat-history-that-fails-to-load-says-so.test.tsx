// A chat history that could not be loaded says so and can be asked for again; it is not an empty chat.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ReactElement } from 'react';
import { resetFrames } from './helpers/frames';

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

const AGENT = 'primary';

beforeEach(() => { resetFrames(); vi.clearAllMocks(); });
afterEach(() => { vi.resetAllMocks(); });

describe('a chat history that fails to load', () => {
  it('says so, and Retry loads it', async () => {
    let fail = true;
    vi.mocked(api).getChatHistory.mockImplementation((async () => (fail
      ? { ok: false, error: 'The database is busy' }
      : { ok: true, data: [{ id: 'a1', role: 'assistant', content: 'Here it is.', createdAt: new Date().toISOString(), conversationId: 'c1' }] }
    )) as unknown as typeof api.getChatHistory);
    render(
      <MemoryRouter>
        <AuthProvider><OrbProvider><ActiveAgentProvider>
          <RightDockProvider><TechniqueSessionProvider><Chat /></TechniqueSessionProvider></RightDockProvider>
        </ActiveAgentProvider></OrbProvider></AuthProvider>
      </MemoryRouter>,
    );
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Could not load this chat: The database is busy.'));
    expect(screen.queryByText(/^Chat with /)).toBeNull();

    fail = false;
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(screen.queryByText('Here it is.')).not.toBeNull());
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
