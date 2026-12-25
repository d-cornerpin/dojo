// Under an agent's instructions box, one line says which agents read what is written there.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import type { ReactElement } from 'react';

vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'));
});
vi.mock('../hooks/useToast', async () => {
  const { fakeToast } = await import('./helpers/frames');
  const stub = fakeToast();
  return { useToast: () => stub.value, ToastProvider: ({ children }: { children: ReactElement }) => children };
});
vi.mock('../hooks/useWebSocket', async () => {
  const { fakeUseWebSocket } = await import('./helpers/frames');
  return { useWebSocket: fakeUseWebSocket, WebSocketProvider: ({ children }: { children: unknown }) => children };
});

import * as api from '../lib/api';
import { AgentConfigPanel } from '../pages/AgentConfigPanel';
import { ActiveAgentProvider } from '../components/ActiveAgentProvider';

const open = async (id: string, classification: string) => {
  vi.mocked(api).getAgent.mockImplementation((async () => ({
    ok: true, data: { id, name: 'Some-Agent', classification, status: 'idle', modelId: 'auto', inFlight: { turn: 0, background: 0 } },
  })) as unknown as typeof api.getAgent);
  vi.mocked(api).getSetting.mockImplementation((async (key: string) => ({ ok: true, data: { key, value: key === 'primary_agent_id' ? 'main' : 'Main-Agent' } })) as unknown as typeof api.getSetting);
  vi.mocked(api).getAgentSystemPrompt.mockResolvedValue({ ok: true, data: { content: '## Rules\nBe brief.' } });
  render(
    <MemoryRouter initialEntries={[`/agents/${id}`]}>
      <ActiveAgentProvider><Routes><Route path="agents/:id" element={<AgentConfigPanel />} /></Routes></ActiveAgentProvider>
    </MemoryRouter>,
  );
  fireEvent.click(await screen.findByText('System prompt'));
  await screen.findByLabelText('System prompt');
};

afterEach(() => { vi.resetAllMocks(); });

describe('the instructions box says who reads it', () => {
  it('main agent: helpers follow its Rules part too, built-in agents do not', async () => {
    await open('main', 'sensei');
    expect(await screen.findByText('Only your main agent reads this, except the Rules section, which helpers follow too. Built-in agents do not.')).toBeTruthy();
  });

  it('built-in agent: its own text only', async () => {
    await open('trainer', 'sensei');
    expect(await screen.findByText('Only this agent reads this. Your main agent’s Rules do not reach it.')).toBeTruthy();
  });

  it('helper: its own text, plus the main agent’s Rules', async () => {
    await open('helper', 'apprentice');
    expect(await screen.findByText('Only this agent reads this. It also follows the Rules section of your main agent’s instructions.')).toBeTruthy();
  });
});
