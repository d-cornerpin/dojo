// An empty Vault list says which it is: nothing matches the search, or nothing is stored yet.
import { it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import type { ReactElement } from 'react';
import { resetFrames } from './helpers/frames';

vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'));
});
vi.mock('../hooks/useWebSocket', async () => {
  const { fakeUseWebSocket } = await import('./helpers/frames');
  const stable = fakeUseWebSocket();
  return { useWebSocket: () => stable, WebSocketProvider: ({ children }: { children: ReactElement }) => children };
});
vi.mock('../hooks/useToast', async () => {
  const { fakeToast } = await import('./helpers/frames');
  const stub = fakeToast();
  return {
    useToast: () => stub.value,
    ToastProvider: ({ children }: { children: ReactElement }) => children,
  };
});

import * as api from '../lib/api';
import { Memory } from '../pages/Memory';

beforeEach(() => {
  resetFrames();
  vi.mocked(api).getAgents.mockResolvedValue({ ok: true, data: [] } as never);
  vi.mocked(api).getSetting.mockResolvedValue({ ok: false, error: 'x' } as never);
  vi.mocked(api).getVaultEntries.mockResolvedValue({ ok: true, data: [] });
  vi.mocked(api).getVaultStats.mockResolvedValue({ ok: true, data: { totalEntries: 0, avgConfidence: 1, byType: {}, pinnedCount: 0, permanentCount: 0, retrievedToday: 0, unprocessedArchives: 0, lastDreamAt: null } } as never);
});

it('an empty vault says so, shows no confidence, and a search without a match says "No matches."', async () => {
  render(<Memory />);
  expect(await screen.findByText(/No vault entries yet/)).toBeTruthy();
  expect(await screen.findByText('Pinned')).toBeTruthy();
  expect(screen.queryByText('Confidence')).toBeNull();
  fireEvent.change(screen.getByLabelText('Search vault'), { target: { value: 'dentist' } });
  expect(await screen.findByText('No matches.')).toBeTruthy();
});
