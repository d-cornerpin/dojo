// What the owner switched off wears a plain badge, not the one for a fault.
import { it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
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
import { stateBadge } from '../components/TechniqueCard';

it('draws iMessage that was never switched on, and a disabled technique, without the error badge', async () => {
  vi.mocked(api).getResources.mockResolvedValue({ ok: false, error: 'x' } as never);
  vi.mocked(api).getWatcherStatus.mockResolvedValue({ ok: false, error: 'x' } as never);
  vi.mocked(api).getIMBridgeStatus.mockResolvedValue({ ok: true, data: { enabled: false, connected: false } } as never);
  render(<MemoryRouter><Health /></MemoryRouter>);
  expect((await screen.findByText('Off')).className).toBe('badge ');
  expect(stateBadge.disabled.cls).toBe('');
});
