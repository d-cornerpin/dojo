// A Ronin has no time limit: the new-agent form offers no field for one and sends none.
import { it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ReactElement } from 'react';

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
import { ActiveAgentProvider } from '../components/ActiveAgentProvider';
import { AuthProvider } from '../hooks/useAuth';

it('drops the field and the figure typed before Ronin was chosen', async () => {
  render(<MemoryRouter><AuthProvider><ActiveAgentProvider><Agents /></ActiveAgentProvider></AuthProvider></MemoryRouter>);
  fireEvent.click(await screen.findByRole('button', { name: 'Recruit' }));
  fireEvent.change(screen.getByPlaceholderText('Agent name'), { target: { value: 'Researcher' } });
  fireEvent.change(screen.getByPlaceholderText('Instructions for the agent...'), { target: { value: 'Read the docs.' } });
  fireEvent.change(screen.getByLabelText('Time limit (seconds)'), { target: { value: '60' } });
  fireEvent.click(within(screen.getByRole('dialog')).getByText('Ronin'));
  expect(screen.queryByLabelText('Time limit (seconds)')).toBeNull();
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Recruit agent' }));
  await waitFor(() => expect(api.createAgent).toHaveBeenCalled());
  expect(vi.mocked(api.createAgent).mock.calls[0][0].timeout).toBeUndefined();
});
