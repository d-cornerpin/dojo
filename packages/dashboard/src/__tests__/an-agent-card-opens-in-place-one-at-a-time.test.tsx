// A click opens an agent's card in place; another card, a second click or Escape closes it.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { AgentDetail } from '@dojo/shared';

vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'));
});
vi.mock('../hooks/useWebSocket', async () => {
  const { fakeUseWebSocket } = await import('./helpers/frames');
  return { useWebSocket: fakeUseWebSocket };
});

import * as api from '../lib/api';
import { ActiveAgentProvider } from '../components/ActiveAgentProvider';
import { AuthProvider } from '../hooks/useAuth';
import { ToastProvider } from '../hooks/useToast';
import { Agents } from '../pages/Agents';

const agent = (id: string, name: string) => ({
  id, name, modelId: 'auto', status: 'idle', parkedCause: null, config: {}, agentType: 'standard', classification: 'ronin',
  createdAt: '', updatedAt: '', model: null, messageCount: 0, uptime: 0, permissions: null, toolsPolicy: null, equippedTechniques: [],
} as unknown as AgentDetail);

const card = (name: string) => screen.getByRole('button', { name });
const isOpen = (name: string) => card(name).getAttribute('aria-expanded') === 'true';

beforeEach(() => {
  vi.mocked(api.getAgents).mockResolvedValue({ ok: true, data: [agent('a1', 'Kite'), agent('a2', 'Heron')] });
  vi.mocked(api.getGroups).mockResolvedValue({ ok: true, data: [] });
  render(<MemoryRouter><AuthProvider><ActiveAgentProvider><ToastProvider><Agents /></ToastProvider></ActiveAgentProvider></AuthProvider></MemoryRouter>);
});

describe('an agent card opens in place', () => {
  it('one at a time, and a second click closes it', async () => {
    fireEvent.click(await screen.findByRole('button', { name: 'Kite' }));
    expect(isOpen('Kite')).toBe(true);
    fireEvent.click(card('Heron'));
    expect([isOpen('Kite'), isOpen('Heron')]).toEqual([false, true]);
    fireEvent.click(card('Heron'));
    expect(isOpen('Heron')).toBe(false);
  });

  it('Escape takes back its question first, then closes it', async () => {
    fireEvent.click(await screen.findByRole('button', { name: 'Kite' }));
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByText('Dismiss Kite?')).toBeNull();
    expect(isOpen('Kite')).toBe(true);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(isOpen('Kite')).toBe(false);
  });
});
