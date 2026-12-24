// An agent the platform has parked (the spending limit, or no model that fits) never says Ready: the dot on its
// picture says Paused, and its opened card says why, in the server's own words.

import { describe, it, expect, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ReactElement } from 'react';
import type { AgentDetail } from '@dojo/shared';

vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'), {
    getSetting: vi.fn(async () => ({ ok: true, data: { key: 'setting', value: '' } })),
  });
});
vi.mock('../hooks/useWebSocket', async () => {
  const { fakeUseWebSocket } = await import('./helpers/frames');
  return { useWebSocket: fakeUseWebSocket, WebSocketProvider: ({ children }: { children: ReactElement }) => children };
});
vi.mock('../hooks/useToast', async () => {
  const { fakeToast } = await import('./helpers/frames');
  const stub = fakeToast();
  return { useToast: () => stub.value, ToastProvider: ({ children }: { children: ReactElement }) => children };
});

import * as api from '../lib/api';
import { Agents } from '../pages/Agents';
import { emitFrame, resetFrames } from './helpers/frames';
import { AgentCard } from '../components/AgentCard';
import { ActiveAgentProvider } from '../components/ActiveAgentProvider';
import { AuthProvider } from '../hooks/useAuth';

const WORDS = 'Today\'s spending limit is reached ($2.00 of $1.00), so this agent\'s turn was not run. Your message is kept.';

const agent = (status: string, parkedCause: string | null): AgentDetail => ({
  id: 'a1', name: 'Dock Desk', modelId: 'auto', status, parkedCause, config: {}, agentType: 'standard', classification: 'ronin',
  createdAt: '', updatedAt: '', model: null, messageCount: 0, uptime: 0, permissions: null, toolsPolicy: null, equippedTechniques: [],
} as unknown as AgentDetail);

const show = (a: AgentDetail) => render(
  <MemoryRouter><AuthProvider><ActiveAgentProvider>
    <AgentCard agent={a} models={[]} providerNameById={{}} onModelChanged={() => undefined} open onToggle={() => undefined} />
  </ActiveAgentProvider></AuthProvider></MemoryRouter>,
);

const dot = (says: string) => screen.queryByRole('img', { name: says });

describe('a parked agent', () => {
  it('is Paused, not Ready, and its opened card says the true cause', () => {
    show(agent('paused', WORDS));
    expect(dot('Paused')).toBeTruthy();
    expect(dot('Ready')).toBeNull();
    expect(screen.getByText(WORDS)).toBeTruthy();
  });

  it('CONTROLS: a ready agent is Ready; a pause without a known cause says Paused and invents none', () => {
    const { unmount } = show(agent('idle', null));
    expect(dot('Ready')).toBeTruthy();
    expect(screen.queryByText('Paused')).toBeNull();
    unmount();
    show(agent('paused', null));
    expect(dot('Ready')).toBeNull();
    expect(screen.getByText('Paused')).toBeTruthy();
  });

  it('is followed live on the Agents page: a frame brings the cause, a later one takes it away', async () => {
    resetFrames();
    vi.mocked(api.getAgents).mockResolvedValue({ ok: true, data: [agent('idle', null)] });
    render(<MemoryRouter><AuthProvider><ActiveAgentProvider><Agents /></ActiveAgentProvider></AuthProvider></MemoryRouter>);
    fireEvent.click(await screen.findByRole('button', { name: 'Dock Desk' }));
    expect(dot('Ready')).toBeTruthy();

    act(() => emitFrame('agent:status', { agentId: 'a1', status: 'paused', parkedCause: WORDS }));
    expect(await screen.findByText(WORDS)).toBeTruthy();
    expect(dot('Paused')).toBeTruthy();

    act(() => emitFrame('agent:status', { agentId: 'a1', status: 'idle' }));
    await waitFor(() => expect(dot('Ready')).toBeTruthy());
    expect(screen.queryByText(WORDS)).toBeNull();
  });
});
