import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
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
const toast = vi.hoisted(() => ({ error: vi.fn(), info: vi.fn(), success: vi.fn() }));
vi.mock('../hooks/useToast', () => ({ useToast: () => toast }));

import * as api from '../lib/api';
import { PlatformTab } from '../components/settings/PlatformTab';
import { getOrbQualityCached } from '../components/orb/orbQuality';

const orb = (name: string) => screen.getByRole('radio', { name }) as HTMLElement;
const chosen = (name: string) => orb(name).getAttribute('aria-checked');

beforeEach(() => {
  localStorage.clear();
  vi.mocked(api).getSetting.mockResolvedValue({ ok: false, error: 'x' } as never);
});
afterEach(() => { vi.clearAllMocks(); });

describe('the orb setting', () => {
  it('goes back and says why when the save is refused', async () => {
    vi.mocked(api).setSetting.mockResolvedValue({ ok: false, error: 'disk full' } as never);
    render(<MemoryRouter><PlatformTab /></MemoryRouter>);
    fireEvent.click(orb('Lite'));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('The orb setting was not saved: disk full'));
    await waitFor(() => expect(chosen('Full')).toBe('true'));
    expect(getOrbQualityCached()).toBe('full');
  });

  it('keeps a choice made while the stored one was still being read', async () => {
    let answer: (v: never) => void = () => {};
    vi.mocked(api).getSetting.mockReturnValue(new Promise((r) => { answer = r; }));
    render(<MemoryRouter><PlatformTab /></MemoryRouter>);
    fireEvent.click(orb('Lite'));
    answer({ ok: true, data: { value: 'static' } } as never);
    await new Promise((r) => setTimeout(r, 0));
    expect(chosen('Lite')).toBe('true');
  });
});
