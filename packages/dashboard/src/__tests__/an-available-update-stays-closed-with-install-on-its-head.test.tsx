// An update that is there does not open its card: the closed card says it, and Install on its head asks first.
import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';

vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  const ok = (data: unknown) => vi.fn(async () => ({ ok: true, data }));
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'), {
    checkForUpdates: ok({ currentVersion: '1.0.0', latestVersion: '1.1.0', updateAvailable: true, channel: 'stable' }),
    getUpdateChannel: ok({ channel: 'stable' }),
    getDbBackupStatus: ok({ backup: null }),
    listReleases: ok({ currentVersion: '1.0.0', releases: [{ tag: 'v0.9.0', version: '0.9.0', name: 'Old', publishedAt: '2026-01-01', isCurrent: false }] }),
  }, () => ({ ok: false, error: 'not in this test' }));
});

import { UpdateTab } from '../components/settings/UpdateTab';

describe('Settings > Update', () => {
  it('says the update on the closed card, and Install opens it on the question', async () => {
    render(<UpdateTab />);
    expect(await screen.findByText('1.0.0, update available: 1.1.0')).toBeTruthy();
    expect(screen.getByText('1 earlier version')).toBeTruthy();
    const head = screen.getByRole('button', { name: 'Updates' });
    expect(head.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(screen.getByRole('button', { name: 'Install update' }));
    expect(head.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByRole('button', { name: 'Install' })).toBeTruthy();
  });
});
