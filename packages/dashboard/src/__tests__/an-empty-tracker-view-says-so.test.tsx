// A Tracker view with no task in its columns says so in one line, on the board and on Finished.
import { it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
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
import { Tracker } from '../pages/Tracker';

it('says it for whichever view is empty', async () => {
  vi.mocked(api.getTasks).mockResolvedValue({ ok: true, data: [{ id: 't1', title: 'Old', status: 'complete', completedAt: '2026-01-01 00:00:00', createdAt: '2026-01-01 00:00:00', updatedAt: '2026-01-01 00:00:00' }] } as never);
  render(<MemoryRouter><Tracker /></MemoryRouter>);
  expect(await screen.findByText('No open tasks.')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: /Finished/ }));
  expect(screen.queryByText('No open tasks.')).toBeNull();
  expect(screen.queryByText('Nothing finished yet.')).toBeNull();
});
