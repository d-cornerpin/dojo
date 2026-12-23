// The Chat button on an agent's page: it leaves the page for that agent's chat, in the agent's
// colour, and an ended agent, which takes no messages, has none.

import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';

vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'));
});
vi.mock('../hooks/useWebSocket', async () => {
  const { fakeUseWebSocket } = await import('./helpers/frames');
  return { useWebSocket: fakeUseWebSocket, WebSocketProvider: ({ children }: { children: unknown }) => children };
});

import * as api from '../lib/api';
import { AgentConfigPanel } from '../pages/AgentConfigPanel';
import { ActiveAgentProvider, useActiveAgent } from '../components/ActiveAgentProvider';
import { ToastProvider } from '../hooks/useToast';

const Chat = () => {
  const { agentName, activeHue } = useActiveAgent();
  return <p>Chat with {agentName} in colour {activeHue}</p>;
};

const open = async (status: string) => {
  const agent = { id: 'a', name: 'Scribe', classification: 'apprentice', status, modelId: 'auto', config: { orbHue: 350 } };
  vi.mocked(api.getAgent).mockResolvedValue({ ok: true, data: agent } as never);
  vi.mocked(api.getSetting).mockImplementation(async (key: string) => ({ ok: true, data: { value: key === 'primary_agent_id' ? 'main' : 'Main' } }));
  render(
    <ToastProvider>
      <MemoryRouter initialEntries={['/agents/a']}>
        <ActiveAgentProvider>
          <Routes>
            <Route path="/agents/:id" element={<AgentConfigPanel />} />
            <Route path="/" element={<Chat />} />
          </Routes>
        </ActiveAgentProvider>
      </MemoryRouter>
    </ToastProvider>,
  );
  await screen.findByRole('button', { name: 'Export conversation' });
};

afterEach(() => { vi.resetAllMocks(); });

describe('the Chat button on an agent\'s page', () => {
  it('opens that agent\'s chat in its colour', async () => {
    await open('idle');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Chat' })); });
    expect(screen.getByText('Chat with Scribe in colour 350')).toBeTruthy();
  });

  it('is not offered for an ended agent', async () => {
    await open('terminated');
    expect(screen.queryByRole('button', { name: 'Chat' })).toBeNull();
  });
});
