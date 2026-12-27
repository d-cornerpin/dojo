// "Yours" stands above the board only while something waits on the owner, and opens it in Activity.
import { it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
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
import { Tracker } from '../pages/Tracker';

const Where = () => { const { pathname, search } = useLocation(); return <output data-testid="where">{pathname + search}</output>; };
const open = async (items: object[]) => {
  vi.mocked(api.getActivity).mockResolvedValue({ ok: true, data: { items } } as never);
  render(<MemoryRouter><Tracker /><Where /></MemoryRouter>);
  await screen.findByText('No open tasks.');
};

it('lists every question and opens it', async () => {
  await open([{ id: 'm1', agentName: 'Desk', asks: { questions: ['Does Tuesday suit you?', 'Which bank?'], channel: 'sms' } }]);
  expect(await screen.findAllByText('Desk · Asked by SMS')).toHaveLength(2);
  expect(screen.getByText('Which bank?')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Open Does Tuesday suit you?' }));
  expect(screen.getByTestId('where').textContent).toBe('/activity?open=m1');
});

it('is not there when nothing waits', async () => {
  await open([]);
  expect(screen.queryByText('Yours')).toBeNull();
});
