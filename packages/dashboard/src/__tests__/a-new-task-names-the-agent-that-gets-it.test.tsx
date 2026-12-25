// A new task nobody was picked for goes to the main agent, so the New task window shows the main agent's name.

import { it, expect, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { AgentDetail } from '@dojo/shared';

vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'), {
    getSetting: vi.fn(async (key: string) => ({ ok: true, data: { value: key === 'primary_agent_id' ? 'main' : 'Desk' } })),
  });
});
vi.mock('../hooks/useWebSocket', async () => {
  const { fakeUseWebSocket } = await import('./helpers/frames');
  return { useWebSocket: fakeUseWebSocket };
});

import { ActiveAgentProvider } from '../components/ActiveAgentProvider';
import { CreateTaskModal } from '../components/NewTask';

const agents = [
  { id: 'a1', name: 'Helper', status: 'idle', agentType: 'standard' },
  { id: 'main', name: 'Desk', status: 'idle', agentType: 'standard' },
] as unknown as AgentDetail[];

it('Assign to shows the main agent by name and offers no Unassigned', async () => {
  render(
    <MemoryRouter><ActiveAgentProvider>
      <CreateTaskModal agents={agents} projects={[]} onClose={() => {}} onCreate={() => {}} />
    </ActiveAgentProvider></MemoryRouter>,
  );
  const select = screen.getByRole('combobox', { name: 'Assign to' }) as HTMLSelectElement;
  await waitFor(() => expect(select.value).toBe('main'));
  expect(Array.from(select.options, (o) => o.textContent)).toEqual(['Helper', 'Desk']);
});
