// With Level filtered, live lines of other levels must not push the matching rows out of the list.
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const live = vi.hoisted(() => ({ log: (_: unknown): void => undefined }));
vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'));
});
vi.mock('../hooks/useWebSocket', () => ({
  useWebSocket: () => ({
    subscribe: (type: string, cb: (e: unknown) => void) => {
      if (type === 'log:entry') live.log = cb;
      return () => undefined;
    },
  }),
}));

import * as api from '../lib/api';
import { Health } from '../pages/Health';

const line = (level: string, message: string) => ({ timestamp: '2026-01-02T03:04:05Z', level, component: 'gateway', message });

describe('the Vitals log list under a filter', () => {
  it('keeps the matching rows while other lines arrive live', async () => {
    vi.mocked(api.getHealth).mockResolvedValue({ ok: false, error: 'x' } as never);
    vi.mocked(api.getResources).mockResolvedValue({ ok: false, error: 'x' } as never);
    vi.mocked(api.getWatchdogStatus).mockResolvedValue({ ok: false, error: 'x' } as never);
    vi.mocked(api.getIMBridgeStatus).mockResolvedValue({ ok: false, error: 'x' } as never);
    vi.mocked(api.getWatcherStatus).mockResolvedValue({ ok: false, error: 'x' } as never);
    vi.mocked(api.request).mockResolvedValue({ ok: false, error: 'x' } as never);
    vi.mocked(api.getLogs).mockResolvedValue({ ok: true, data: [line('error', 'the disk is full')] } as never);
    render(<MemoryRouter><Health /></MemoryRouter>);
    fireEvent.change(await screen.findByRole('combobox', { name: 'Level' }), { target: { value: 'error' } });
    await screen.findByText('the disk is full');

    act(() => { for (let i = 0; i < 200; i++) live.log({ type: 'log:entry', entry: line('info', `poll ${i}`) }); });
    expect(screen.getByText('the disk is full')).toBeTruthy();

    act(() => live.log({ type: 'log:entry', entry: line('error', 'the disk is still full') }));
    expect(screen.getByText('the disk is still full')).toBeTruthy();
  });
});
