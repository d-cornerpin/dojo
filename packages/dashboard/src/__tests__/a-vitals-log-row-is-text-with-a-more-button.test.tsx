// A Vitals log line is plain text that can be selected; only its "more" mark is a button.
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ReactElement } from 'react';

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
import { Health } from '../pages/Health';
import { AuthProvider } from '../hooks/useAuth';
import { ActiveAgentProvider } from '../components/ActiveAgentProvider';
import { RightDockProvider } from '../components/RightDockProvider';
import { TechniqueSessionProvider } from '../components/TechniqueSessionProvider';
import { OrbProvider } from '../components/orb/OrbProvider';

/** Same nesting App.tsx puts every page in; see `every-major-page-mounts.test.tsx`. */
const shell = (page: ReactElement) => (
  <MemoryRouter>
    <AuthProvider>
      <OrbProvider>
        <ActiveAgentProvider>
          <RightDockProvider>
            <TechniqueSessionProvider>
              {page}
            </TechniqueSessionProvider>
          </RightDockProvider>
        </ActiveAgentProvider>
      </OrbProvider>
    </AuthProvider>
  </MemoryRouter>
);

const ROW = { timestamp: '2026-01-01T00:00:00.000Z', level: 'error', component: 'beta', message: 'beta line', meta: { code: 7 } };
const off = { enabled: false };

describe('a vitals log row', () => {
  it('keeps the message out of any button and opens its details from "more"', async () => {
    const answer = (data: unknown) => (async () => ({ ok: true, data })) as never;
    vi.mocked(api).getLogs.mockImplementation(answer([ROW]));
    vi.mocked(api).getHealth.mockImplementation(answer({ uptime: 1, db: 'ok', agents: 1, memory: { used: 1, total: 2 } }));
    vi.mocked(api).getResources.mockImplementation(answer({ memory: { used: 1, total: 2, percentage: 1 }, cpu: { usage: 1 }, ollama: null, ollamaLock: null }));
    vi.mocked(api).getWatchdogStatus.mockImplementation(answer({ running: true, lastHeartbeat: null, lastAlert: null }));
    vi.mocked(api).getIMBridgeStatus.mockImplementation(answer({ enabled: false, connected: false }));
    vi.mocked(api).getWatcherStatus.mockImplementation(answer({ gmail: off, outlook: off, teams: off }));
    render(shell(<Health />));

    const message = await screen.findByText('beta line');
    expect(message.closest('button')).toBeNull();
    const more = screen.getByRole('button', { name: 'more' });
    expect(more.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(more);
    expect(more.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText(/"code": 7/)).toBeTruthy();
  });
});
