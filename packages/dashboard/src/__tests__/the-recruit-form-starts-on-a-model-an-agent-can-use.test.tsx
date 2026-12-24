// The Recruit Agent form starts on the first model an agent can use, never on one the picker greys out.

import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ReactElement } from 'react';

vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'), {
    getSetting: vi.fn(async () => ({ ok: true, data: { key: 'setting', value: '' } })),
    getModels: vi.fn(async () => ({
      ok: true,
      data: [
        { id: 'small', name: 'a-small', providerId: 'p', isEnabled: true, notForAgents: 'too small' },
        { id: 'fit', name: 'b-fit', providerId: 'p', isEnabled: true },
      ],
    })),
  });
});
vi.mock('../hooks/useWebSocket', async () => {
  const { fakeUseWebSocket } = await import('./helpers/frames');
  return { useWebSocket: fakeUseWebSocket, WebSocketProvider: ({ children }: { children: ReactElement }) => children };
});

import * as api from '../lib/api';
import { Agents } from '../pages/Agents';
import { ActiveAgentProvider } from '../components/ActiveAgentProvider';
import { AuthProvider } from '../hooks/useAuth';
import { ToastProvider } from '../hooks/useToast';

describe('the model the Recruit Agent form starts on', () => {
  it('is the first one an agent can use', async () => {
    render(<MemoryRouter><ToastProvider><AuthProvider><ActiveAgentProvider><Agents /></ActiveAgentProvider></AuthProvider></ToastProvider></MemoryRouter>);
    fireEvent.click(await screen.findByRole('button', { name: 'Recruit' }));
    fireEvent.change(screen.getByPlaceholderText('Agent name'), { target: { value: 'Researcher' } });
    fireEvent.change(screen.getByPlaceholderText('Instructions for the agent...'), { target: { value: 'Read the docs.' } });
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Recruit agent' }));
    await waitFor(() => expect(api.createAgent).toHaveBeenCalledWith(expect.objectContaining({ modelId: 'fit' })));
  });
});
