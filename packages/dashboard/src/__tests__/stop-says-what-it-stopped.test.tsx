// After the owner presses Stop, the chat says what was stopped: the server's own sentence, shown as one quiet info
// line, and the working state ends.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ReactElement } from 'react';
import { emitFrame, resetFrames } from './helpers/frames';

vi.mock('../lib/api', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('../lib/api');
  const stub: Record<string, unknown> = {};
  for (const key of Object.keys(actual)) {
    stub[key] = typeof actual[key] === 'function'
      ? vi.fn(async () => ({ ok: true, data: [] }))
      : actual[key];
  }
  stub.getToken = vi.fn(() => null);
  stub.getReach = vi.fn(async () => ({ ok: true, data: { channels: [], integrations: [] } }));
  stub.clearToken = vi.fn(() => undefined);
  return stub;
});
vi.mock('../hooks/useWebSocket', async () => {
  const { fakeUseWebSocket } = await import('./helpers/frames');
  return { useWebSocket: fakeUseWebSocket, WebSocketProvider: ({ children }: { children: ReactElement }) => children };
});
// The stop's refusal shows in a toast; this records its text so a case can read it.
// The value keeps the full toast shape (`toasts` etc.) so the stage's own
// notifications render; only the text routes to the recorded array.
const toasts = vi.hoisted(() => ({ info: [] as string[], error: [] as string[] }));
vi.mock('../hooks/useToast', () => {
  const value = {
    toasts: [] as Array<{ level: string; message: string }>,
    addToast: () => {},
    addActionToast: () => {},
    removeToast: () => {},
    removeToastByKey: () => {},
    info: (m: string) => { toasts.info.push(m); },
    success: () => {},
    warning: () => {},
    error: (m: string) => { toasts.error.push(m); },
  };
  return {
    useToast: () => value,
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

/** The agent the ActiveAgentProvider defaults to with no selection and no list. */
const AGENT = 'primary';

/** App.tsx's own nesting, as `every-major-page-mounts.test.tsx` spells it. */
const shell = (page: ReactElement) => (
  <MemoryRouter>
    <AuthProvider><OrbProvider><ActiveAgentProvider>
      <RightDockProvider><TechniqueSessionProvider>{page}</TechniqueSessionProvider></RightDockProvider>
    </ActiveAgentProvider></OrbProvider></AuthProvider>
  </MemoryRouter>
);

/** Arrive idle, then drive the in-flight turn live so the Stop control is up. */
async function arrive() {
  vi.mocked(api).getAgent.mockResolvedValue({
    ok: true, data: { id: AGENT, name: 'Courier', status: 'idle', inFlight: { turn: 0, background: 0 } },
  } as unknown as Awaited<ReturnType<typeof api.getAgent>>);
  render(shell(<Chat />));
  // The composer mounts with the stage; the arrival read resolves a tick later.
  await waitFor(() => expect(api.getAgent).toHaveBeenCalled());
  act(() => {
    emitFrame('agent:status', { agentId: AGENT, status: 'working', userFacing: true });
  });
}

const stopInsteadOfSend = () => screen.queryByRole('button', { name: 'Stop' });
const send = () => screen.queryByRole('button', { name: 'Send message' });

beforeEach(() => {
  resetFrames();
  toasts.error.length = 0;
  toasts.info.length = 0;
});
afterEach(() => { vi.resetAllMocks(); });

describe('stop says what it stopped', () => {
  it('an accepted stop shows the sentence the server gave, as an info line, and ends the working state', async () => {
    vi.mocked(api).stopAgent.mockResolvedValue({ ok: true, data: { said: 'Stopped. 2 requests ended.' } } as never);
    await arrive();
    fireEvent.click(await screen.findByRole('button', { name: 'Stop' }));

    await waitFor(() => expect(toasts.info).toContain('Stopped. 2 requests ended.'));
    expect(stopInsteadOfSend(), 'the stop went through but the control stayed').toBeNull();
    expect(send(), 'an accepted stop left send closed').not.toBeNull();
  });
});
