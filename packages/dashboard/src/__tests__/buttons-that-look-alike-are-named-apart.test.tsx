// A screen reader hears which account, agent or file a button is for; the visible words are the same as ever.
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { AgentDetail } from '@dojo/shared';

vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  const status = { slots: { agent: {}, user: {} }, accounts: [], maxPerKind: 5, lastActivity: null, todayActivity: { reads: 0, writes: 0 }, officeTools: { status: 'installed', error: null } };
  const files = [{ id: 'f1', filename: 'one.pdf', mimeType: 'application/pdf', size: 1, path: '/tmp/one.pdf', createdAt: '2026-01-01T00:00:00Z' }];
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'), {
    request: vi.fn(async () => ({ ok: true, data: status })),
    getAgentFiles: vi.fn(async () => ({ ok: true, data: { files } })),
  });
});
vi.mock('../hooks/useWebSocket', async () => {
  const { fakeUseWebSocket } = await import('./helpers/frames');
  return { useWebSocket: fakeUseWebSocket };
});
vi.mock('../components/ActiveAgentProvider', () => ({ useActiveAgent: () => ({ agentId: 'a1', agentName: 'Alpha', primaryId: 'main', selectAgent: () => {} }) }));
vi.mock('../components/RightDockProvider', () => ({ useRightDock: () => ({ open: () => {} }) }));

import { GoogleWorkspaceSettings } from '../components/GoogleWorkspaceSettings';
import { MicrosoftWorkspaceSettings } from '../components/MicrosoftWorkspaceSettings';
import { AgentCard } from '../components/AgentCard';
import { Files } from '../pages/Files';
import { ToastProvider } from '../hooks/useToast';

const agent = {
  id: 'a1', name: 'Pantry Helper', modelId: null, status: 'idle', parkedCause: null, config: {}, classification: 'apprentice',
  createdAt: '2026-01-01T00:00:00.000Z', model: null, messageCount: 0, uptime: 0,
} as unknown as AgentDetail;

describe('buttons that look alike', () => {
  it('say whose sign-in, which agent and which file', async () => {
    render(
      <MemoryRouter><ToastProvider>
        <GoogleWorkspaceSettings />
        <MicrosoftWorkspaceSettings />
        <AgentCard agent={agent} models={[]} providerNameById={{}} onModelChanged={async () => {}} open={false} onToggle={() => {}} />
        <Files />
      </ToastProvider></MemoryRouter>,
    );
    for (const whose of ["Agent's Google", "User's Google", "Agent's Microsoft", "User's Microsoft"]) {
      expect((await screen.findByRole('button', { name: `Sign in, ${whose} Accounts` })).textContent).toBe('Sign in');
    }
    expect(screen.getByRole('button', { name: 'Chat with Pantry Helper' }).getAttribute('data-tip')).toBe('Chat');
    expect((await screen.findByRole('button', { name: 'Open one.pdf' })).textContent).toBe('Open');
    expect(screen.getByRole('link', { name: 'Download one.pdf' }).getAttribute('data-tip')).toBe('Download');
  });
});
