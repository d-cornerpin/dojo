// A Google status read that failed says so with a Retry, and the Retry heals it.
import { it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ReactElement } from 'react';

vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'));
});
vi.mock('../hooks/useWebSocket', async () => {
  const { fakeUseWebSocket } = await import('./helpers/frames');
  return { useWebSocket: fakeUseWebSocket, WebSocketProvider: ({ children }: { children: ReactElement }) => children };
});

import * as api from '../lib/api';
import { Health } from '../pages/Health';

it('shows Retry for the Google row, then the row', async () => {
  vi.mocked(api).getResources.mockResolvedValue({ ok: false, error: 'x' } as never);
  vi.mocked(api).getWatcherStatus.mockResolvedValue({ ok: false, error: 'x' } as never);
  vi.mocked(api).request.mockResolvedValue({ ok: false, error: 'x' } as never);
  render(<MemoryRouter><Health /></MemoryRouter>);
  expect(await screen.findByText(/Could not load the Google account/)).toBeTruthy();

  vi.mocked(api).request.mockResolvedValue({ ok: true, data: {
    connected: true, email: 'agent@example.com', services: {}, lastActivity: null, todayActivity: { reads: 0, writes: 0 },
  } } as never);
  fireEvent.click(screen.getByText(/Could not load the Google account/).parentElement!.querySelector('button')!);
  expect(await screen.findByText('Google Workspace')).toBeTruthy();
});
