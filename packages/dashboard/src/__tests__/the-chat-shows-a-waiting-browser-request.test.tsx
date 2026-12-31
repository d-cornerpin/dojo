import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { ReactElement } from 'react';

vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'));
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
import { brought, comeHome, welcome } from './helpers/welcome';

const status = { enabled: true, agent: 'primary', open: true, active: true, site: 'https://shop.example.com', paused: false, accounts: [], selected: null, request: { id: 'ask-1', reason: 'Sign in to the shop' } };

it('stands under the welcome with its reason, and gives way to the browser it opens', async () => {
  const answer = vi.mocked(api.request).getMockImplementation()!;
  vi.mocked(api.request).mockImplementation(async (url, init) => (url === '/browser/status' ? { ok: true, data: status } : answer(url, init)) as never);
  const page = await comeHome(brought('ask', 7, 'Please sign in'));
  expect(welcome()).toBeTruthy();
  expect(await screen.findByText('Your browser needs you')).toBeTruthy();
  expect(screen.getByText('Sign in to the shop')).toBeTruthy();
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Continue in browser' })); });
  await waitFor(() => expect(screen.queryByText('Your browser needs you')).toBeNull());
  page.unmount();
});

it('stands in a helper\'s own chat when that helper asks', async () => {
  const answer = vi.mocked(api.request).getMockImplementation()!;
  vi.mocked(api.request).mockImplementation(async (url, init) => (url === '/browser/status' ? { ok: true, data: { ...status, agent: 'agent-two' } } : answer(url, init)) as never);
  const page = await comeHome();
  expect(screen.queryByText('Your browser needs you')).toBeNull();
  await act(async () => { fireEvent.click(screen.getByText('switch-agent')); });
  expect(await screen.findByText('Your browser needs you')).toBeTruthy();
  page.unmount();
});
