// Read aloud, "Add account", "Reconnect" and the stop icon each say which account or agent they belong to.
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { AgentDetail } from '@dojo/shared';

vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  const account = { id: 'acc-1', kind: 'user', position: 1, email: 'mine@example.test', connected: false, services: {}, watchEmail: false, sendEmail: false, lastVerified: null };
  const status = { slots: { agent: {}, user: {} }, accounts: [account], maxPerKind: 5, lastActivity: null, todayActivity: { reads: 0, writes: 0 }, officeTools: { status: 'installed', error: null } };
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'), {
    request: vi.fn(async () => ({ ok: true, data: status })),
  });
});
vi.mock('../hooks/useWebSocket', async () => {
  const { fakeUseWebSocket } = await import('./helpers/frames');
  return { useWebSocket: fakeUseWebSocket, WebSocketProvider: ({ children }: { children: unknown }) => children };
});

import { GoogleWorkspaceSettings } from '../components/GoogleWorkspaceSettings';
import { MicrosoftWorkspaceSettings } from '../components/MicrosoftWorkspaceSettings';
import { AgentCard } from '../components/AgentCard';
import { AuthProvider } from '../hooks/useAuth';
import { ActiveAgentProvider } from '../components/ActiveAgentProvider';
import { ToastProvider } from '../hooks/useToast';

const agent = {
  id: 'a1', name: 'Pantry Helper', modelId: null, status: 'working', parkedCause: null, config: {},
  agentType: 'standard', classification: 'apprentice', createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-02T00:00:00.000Z', model: null, messageCount: 3, uptime: 0, permissions: null,
  toolsPolicy: null, equippedTechniques: [],
} as unknown as AgentDetail;

describe.each([['Google', GoogleWorkspaceSettings], ['Microsoft', MicrosoftWorkspaceSettings]] as const)('the %s cards', (name, Card) => {
  it('name the account to reconnect and the card to add to', async () => {
    render(<Card />);
    expect((await screen.findAllByRole('button', { name: 'Reconnect mine@example.test' })).length).toBeGreaterThan(0);
    expect(screen.getAllByRole('button', { name: `Add account, User's ${name} Accounts` }).length).toBeGreaterThan(0);
  });
});

describe('a working agent card', () => {
  it('names the agent its stop icon stops', () => {
    render(
      <ToastProvider><MemoryRouter><AuthProvider><ActiveAgentProvider>
        <AgentCard agent={agent} models={[]} providerNameById={{}} onModelChanged={() => {}} open={false} onToggle={() => undefined} />
      </ActiveAgentProvider></AuthProvider></MemoryRouter></ToastProvider>,
    );
    expect(screen.getByRole('button', { name: 'Stop Pantry Helper' })).toBeTruthy();
  });
});
