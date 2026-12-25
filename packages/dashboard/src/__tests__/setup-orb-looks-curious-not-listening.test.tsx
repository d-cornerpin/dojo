// The orb in setup is curious; nothing listens to a microphone there.
import { it, expect, vi } from 'vitest';
import { render } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ReactElement } from 'react';

const orb = vi.hoisted(() => ({ setState: vi.fn(), setEmotion: vi.fn(), resize: vi.fn() }));
vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'));
});
vi.mock('../hooks/useWebSocket', () => ({
  useWebSocket: () => ({ subscribe: () => () => {} }), WebSocketProvider: ({ children }: { children: ReactElement }) => children,
}));
vi.mock('../components/orb/OrbProvider', () => ({ OrbProvider: ({ children }: { children: ReactElement }) => children, useDojoOrb: () => orb }));
vi.mock('../components/orb/DojoOrb', () => ({ DojoOrb: () => null }));
vi.mock('../components/Dojo3Notifications', () => ({ Dojo3Notifications: () => null }));

import { Setup } from '../pages/Setup';

it('is set curious and never listening', () => {
  render(<MemoryRouter><Setup /></MemoryRouter>);
  expect(orb.setEmotion).toHaveBeenCalledWith('curious');
  expect(orb.setState).not.toHaveBeenCalledWith('listening');
});
