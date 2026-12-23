// The owner's ruling: the switch card is the first card of the Dojo tab, and it carries the
// switch, its words and the cost line only. The list of what the agent brought him is the chat's.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ReactElement } from 'react';
import { resetFrames } from './helpers/frames';

// The card reads one door, and every other path fails: this file is about where the card is.
const { request } = vi.hoisted(() => ({
  request: vi.fn(async (path: string) => (
    path === '/system/raised'
      ? { ok: true, data: { on: false, looks: { count: 0, inputTokens: 0, outputTokens: 0, costUsd: 0 } } }
      : { ok: false, error: 'offline' }
  )),
}));

vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  const stub = apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'), { request });
  stub.getRaised = () => request('/system/raised');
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

import { Settings } from '../pages/Settings';
import { AuthProvider } from '../hooks/useAuth';
import { ActiveAgentProvider } from '../components/ActiveAgentProvider';
import { RightDockProvider } from '../components/RightDockProvider';
import { TechniqueSessionProvider } from '../components/TechniqueSessionProvider';
import { OrbProvider } from '../components/orb/OrbProvider';

/** The shell `App.tsx` puts every page inside, the same nesting as the smoke floor. */
const at = (url: string) => render(
  <MemoryRouter initialEntries={[url]}>
    <AuthProvider>
      <OrbProvider>
        <ActiveAgentProvider>
          <RightDockProvider>
            <TechniqueSessionProvider>
              <Settings />
            </TechniqueSessionProvider>
          </RightDockProvider>
        </ActiveAgentProvider>
      </OrbProvider>
    </AuthProvider>
  </MemoryRouter>,
);

const TITLE = 'Your agent acts on its own';

beforeEach(() => { resetFrames(); });
afterEach(() => { vi.clearAllMocks(); });

describe('the switch card on the Dojo tab', () => {
  it('is the first card of the Dojo tab', async () => {
    const { container } = at('/settings?tab=platform');
    await screen.findByText(TITLE);
    const titles = Array.from(container.querySelectorAll('.card .t-title'));
    expect(titles[0].textContent).toBe(TITLE);
  });

  it('is not on the Channels tab', async () => {
    at('/settings?tab=channels');
    await screen.findByRole('tab', { name: 'Channels' });
    expect(screen.queryByText(TITLE)).toBeNull();
  });

  it('does not say it reaches the owner where it judges best', async () => {
    const { container } = at('/settings?tab=platform');
    await screen.findByText(TITLE);
    expect(container.textContent).not.toContain('judges best');
  });

  it('carries no list of what the agent brought, and keeps the cost line', async () => {
    const { container } = at('/settings?tab=platform');
    await screen.findByText(TITLE);
    expect(screen.queryByText('What your agent brought you')).toBeNull();
    expect(container.textContent).toContain('Last 7 days: 0 looks and follow-ups');
  });
});
