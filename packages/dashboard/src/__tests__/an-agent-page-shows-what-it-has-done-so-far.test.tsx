// The agent page shows what it has done so far: lifetime totals from real history, in a quiet card.
// Nothing pops up when a count grows; it is only there when the owner looks. With no counts, no card.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import type { ReactElement } from 'react';

vi.mock('../lib/api', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('../lib/api');
  const stub: Record<string, unknown> = {};
  for (const key of Object.keys(actual)) {
    stub[key] = typeof actual[key] === 'function' ? vi.fn(async () => ({ ok: true, data: [] })) : actual[key];
  }
  return stub;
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

const tree = () => (
  <MemoryRouter initialEntries={['/agents/a']}>
    <ActiveAgentProvider><Routes><Route path="agents/:id" element={<AgentConfigPanel />} /></Routes></ActiveAgentProvider>
  </MemoryRouter>
);
const renderWithLifetime = async (lifetime?: unknown) => {
  vi.mocked(api).getAgent.mockResolvedValue({
    ok: true,
    data: { id: 'a', name: 'Agent-One', classification: 'apprentice', status: 'idle', modelId: 'auto', lifetime },
  } as never);
  render(tree());
  // Wait for the loaded card stack, not the header: the header names the agent before
  // ConfigBody's own loading state finishes, so it would resolve a beat too early.
  await screen.findByText('Long jobs');
};

describe('what it has done so far', () => {
  it('the card shows the lifetime totals under "So far"', async () => {
    await renderWithLifetime({ answered: 412, tasks: 37, runs: 90 });
    expect(screen.getByText('So far')).toBeTruthy();
    expect(screen.getByText('412 requests answered, 37 tasks finished, 90 scheduled runs done')).toBeTruthy();
  });

  it('a count of one uses the singular word', async () => {
    await renderWithLifetime({ answered: 1, tasks: 1, runs: 0 });
    expect(screen.getByText('1 request answered, 1 task finished, 0 scheduled runs done')).toBeTruthy();
  });

  it('no card renders when all three counts are zero', async () => {
    await renderWithLifetime({ answered: 0, tasks: 0, runs: 0 });
    expect(screen.queryByText('So far')).toBeNull();
  });

  it('no card renders when lifetime is absent', async () => {
    await renderWithLifetime(undefined);
    expect(screen.queryByText('So far')).toBeNull();
  });
});
