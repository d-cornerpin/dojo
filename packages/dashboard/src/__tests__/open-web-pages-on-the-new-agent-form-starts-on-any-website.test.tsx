// "Open web pages" switched on in the new-agent form, with no website chosen, allows any website.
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

it('sends any website', async () => {
  render(<MemoryRouter><AuthProvider><ActiveAgentProvider><Agents /></ActiveAgentProvider></AuthProvider></MemoryRouter>);
  fireEvent.click(await screen.findByRole('button', { name: 'Recruit' }));
  fireEvent.change(screen.getByPlaceholderText('Agent name'), { target: { value: 'Researcher' } });
  fireEvent.change(screen.getByPlaceholderText('Instructions for the agent...'), { target: { value: 'Read the docs.' } });
  const pages = screen.getByRole('switch', { name: 'Open web pages' });
  fireEvent.click(pages);
  // "Only these" with nothing typed, then off and on again: no website is chosen.
  fireEvent.click(screen.getAllByText('Only these').at(-1)!);
  fireEvent.click(pages);
  fireEvent.click(pages);
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Recruit agent' }));
  await waitFor(() => expect(api.createAgent).toHaveBeenCalled());
  expect(vi.mocked(api.createAgent).mock.calls[0][0]).toMatchObject({ permissions: { network_domains: '*' } });
});
