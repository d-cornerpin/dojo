// Older messages that could not be loaded are named, with a way to ask again.
import { describe, it, expect, vi } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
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

const shell = (page: ReactElement) => (
  <MemoryRouter>
    <AuthProvider><OrbProvider><ActiveAgentProvider>
      <RightDockProvider><TechniqueSessionProvider>{page}</TechniqueSessionProvider></RightDockProvider>
    </ActiveAgentProvider></OrbProvider></AuthProvider>
  </MemoryRouter>
);

const row = (id: string, content: string) => ({ id, role: 'assistant', content, createdAt: '2026-10-30T10:00:00.000Z', attachments: null, conversationId: null });

describe('scrolling back', () => {
  it('says the older page failed, and Retry brings it', async () => {
    resetFrames();
    let asked = 0;
    vi.mocked(api.getAgent).mockResolvedValue({ ok: true, data: { id: 'primary', status: 'idle' } } as never);
    vi.mocked(api.getChatHistory).mockImplementation((async (_id: string, _l?: number, before?: string) => {
      if (!before) return { ok: true, data: Array.from({ length: 50 }, (_, i) => row(`n${i}`, `newest row ${i}`)) };
      asked += 1;
      return asked === 1 ? { ok: false, error: 'The database is busy.' } : { ok: true, data: [row('o1', 'an older row')] };
    }) as never);
    const view = render(shell(<Chat />));
    await waitFor(() => expect(screen.queryByText('newest row 49')).not.toBeNull());
    const scroller = view.container.querySelector('.dojo3-chat-scroll') as HTMLElement;
    Object.defineProperty(scroller, 'scrollTop', { configurable: true, writable: true, value: 0 });
    // The listener is attached an effect after the rows show: scroll again until the page asks.
    await waitFor(() => { fireEvent.scroll(scroller); expect(asked).toBe(1); });
    await screen.findByText(/Could not load older messages/);
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await screen.findByText('an older row');
    expect(screen.queryByText(/Could not load older messages/)).toBeNull();
  });
});
