// The quick-chat key's window picture belongs in the owner's chat with the main agent,
// even when the browser last showed a helper. Without a `window` parameter the
// remembered helper stays active.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ReactElement } from 'react';
import { resetFrames } from './helpers/frames';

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
import { ACTIVE_AGENT_STORAGE_KEY } from '../lib/active-agent-memory';

const PRIMARY = 'main-id';
const HELPER = 'helper-id';

const open = (at: string) => render(
  <MemoryRouter initialEntries={[at]}>
    <AuthProvider><OrbProvider><ActiveAgentProvider>
      <RightDockProvider><TechniqueSessionProvider><Chat /></TechniqueSessionProvider></RightDockProvider>
    </ActiveAgentProvider></OrbProvider></AuthProvider>
  </MemoryRouter>,
);

beforeEach(() => {
  resetFrames();
  localStorage.setItem(ACTIVE_AGENT_STORAGE_KEY, JSON.stringify({ id: HELPER, name: 'Helper' }));
  const m = vi.mocked(api);
  m.getSetting.mockImplementation((async (key: string) => ({
    ok: true, data: { value: key === 'primary_agent_id' ? PRIMARY : 'Main' },
  })) as unknown as typeof api.getSetting);
  m.getAgent.mockImplementation((async (id: string) => ({
    ok: true, data: { id, name: id, status: 'idle', inFlight: { turn: 0, background: 0 } },
  })) as unknown as typeof api.getAgent);
  m.getChatHistory.mockClear();
  m.windowPicture.mockResolvedValue({ ok: true, blob: new Blob(['x']) } as never);
});

describe('the quick-chat picture opens the main agent\'s chat', () => {
  it('leaves the remembered helper and stages the picture in the main agent\'s chat', async () => {
    open('/?window=42');
    await waitFor(() => expect(api.getChatHistory).toHaveBeenCalledWith(PRIMARY, 200));
    await waitFor(() => expect(screen.queryAllByRole('button', { name: 'Remove window.png' }).length).toBeGreaterThan(0));
    expect(localStorage.getItem(ACTIVE_AGENT_STORAGE_KEY)).toBeNull();
  });

  it('keeps the remembered helper when the page has no window parameter', async () => {
    open('/');
    await waitFor(() => expect(api.getChatHistory).toHaveBeenCalledWith(HELPER, 200));
    expect(api.getChatHistory).not.toHaveBeenCalledWith(PRIMARY, 200);
    expect(localStorage.getItem(ACTIVE_AGENT_STORAGE_KEY)).not.toBeNull();
  });
});
