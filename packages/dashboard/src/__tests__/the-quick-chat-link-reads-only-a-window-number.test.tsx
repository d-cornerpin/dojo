// The quick-chat link opens the chat with `?window=<id>`. Only a whole number above
// zero asks the server for a picture, and only `window` leaves the address.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, waitFor } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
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
  stub.clearToken = vi.fn(() => undefined);
  return stub;
});
vi.mock('../hooks/useWebSocket', async () => {
  const { fakeUseWebSocket } = await import('./helpers/frames');
  return { useWebSocket: fakeUseWebSocket, WebSocketProvider: ({ children }: { children: ReactElement }) => children };
});

import * as api from '../lib/api';
import { AuthProvider } from '../hooks/useAuth';
import { ToastProvider } from '../hooks/useToast';
import { Chat } from '../pages/Chat';
import { ActiveAgentProvider } from '../components/ActiveAgentProvider';
import { RightDockProvider } from '../components/RightDockProvider';
import { TechniqueSessionProvider } from '../components/TechniqueSessionProvider';
import { OrbProvider } from '../components/orb/OrbProvider';

let search = '';
const Probe = () => { search = useLocation().search; return null; };

const open = (query: string) => render(
  <MemoryRouter initialEntries={[`/chat${query}`]}>
    <ToastProvider><AuthProvider><OrbProvider><ActiveAgentProvider>
      <RightDockProvider><TechniqueSessionProvider><Probe /><Chat /></TechniqueSessionProvider></RightDockProvider>
    </ActiveAgentProvider></OrbProvider></AuthProvider></ToastProvider>
  </MemoryRouter>,
);

beforeEach(() => {
  resetFrames();
  vi.mocked(api).windowPicture.mockReset();
  vi.mocked(api).windowPicture.mockResolvedValue({ ok: true, blob: new Blob(['x']) } as never);
});

describe('the quick-chat link reads only a window number', () => {
  it('ignores an empty window value and keeps the other parameters', async () => {
    open('?window=&agent=x');
    await waitFor(() => expect(search).toBe('?agent=x'));
    expect(api.windowPicture).not.toHaveBeenCalled();
  });

  it('fetches the picture of window 42 once', async () => {
    open('?window=42');
    await waitFor(() => expect(api.windowPicture).toHaveBeenCalledWith(42));
    expect(api.windowPicture).toHaveBeenCalledTimes(1);
  });
});
