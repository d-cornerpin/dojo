// A list of releases that cannot be read is said on the closed card, with a way to ask again.
import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'), {}, () => ({ ok: false, error: 'not in this test' }));
});

import * as api from '../lib/api';
import { ToastProvider } from '../hooks/useToast';
import { Settings } from '../pages/Settings';

describe('Earlier versions', () => {
  it('says why the list is missing, and Retry brings it', async () => {
    vi.mocked(api.listReleases).mockResolvedValueOnce({ ok: false, error: 'no network' } as never).mockResolvedValue({ ok: true, data: {
      currentVersion: '1.0.0', releases: [{ tag: 'v0.9.0', version: '0.9.0', name: 'Old', publishedAt: '2026-01-01', isCurrent: false }],
    } } as never);
    render(<MemoryRouter initialEntries={['/settings?tab=update']}><ToastProvider><Settings /></ToastProvider></MemoryRouter>);
    expect(await screen.findByText(/Could not load the earlier versions: no network/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('1 earlier version')).toBeTruthy();
    expect(screen.queryByText(/Could not load the earlier versions/)).toBeNull();
  });
});
