// An opened agent's card shows what can be done with it without a hover: talk to it, or open its page.

import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import type { AgentDetail } from '@dojo/shared';

vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'));
});
vi.mock('../hooks/useWebSocket', async () => {
  const { fakeUseWebSocket } = await import('./helpers/frames');
  return { useWebSocket: fakeUseWebSocket, WebSocketProvider: ({ children }: { children: unknown }) => children };
});

import * as api from '../lib/api';
import { AgentCard } from '../components/AgentCard';
import { AuthProvider } from '../hooks/useAuth';
import { ActiveAgentProvider } from '../components/ActiveAgentProvider';
import { ToastProvider } from '../hooks/useToast';

const agent = {
  id: 'a1', name: 'Pantry Helper', modelId: null, status: 'idle', parkedCause: null, config: {},
  agentType: 'standard', classification: 'apprentice', createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-02T00:00:00.000Z', model: null, messageCount: 3, uptime: 0, permissions: null,
  toolsPolicy: null, equippedTechniques: [],
} as unknown as AgentDetail;

const show = () => render(
  <ToastProvider>
    <MemoryRouter initialEntries={['/agents']}>
      <AuthProvider>
        <ActiveAgentProvider>
          <Routes>
            <Route path="/agents" element={<AgentCard agent={agent} models={[]} providerNameById={{}} onModelChanged={() => {}} open onToggle={() => undefined} />} />
            <Route path="/agents/:id" element={<p>The page of one agent</p>} />
            <Route path="/" element={<p>The chat</p>} />
          </Routes>
        </ActiveAgentProvider>
      </AuthProvider>
    </MemoryRouter>
  </ToastProvider>,
);

describe('an agent card', () => {
  it('opens the agent\'s page from its Settings button', () => {
    show();
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    expect(screen.getByText('The page of one agent')).toBeTruthy();
  });

  it('opens the chat with the agent from its Chat button', async () => {
    vi.mocked(api.getSetting).mockImplementation(async (key: string) => ({ ok: true, data: { value: key === 'primary_agent_id' ? 'main' : 'Main' } }));
    show();
    // Only once the main agent is known does the provider keep the address and the choice in step.
    await waitFor(() => expect(api.getSetting).toHaveBeenCalledWith('primary_agent_id'));
    await act(async () => {});
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Chat' })); });
    expect(screen.getByText('The chat')).toBeTruthy();
  });
});
