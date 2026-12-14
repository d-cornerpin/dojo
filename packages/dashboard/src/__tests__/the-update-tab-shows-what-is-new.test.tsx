// After an update, the tab still shows that version's notes as "What's new in <version>", and stays
// quiet when the newest release is older than what is installed.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';

vi.mock('../lib/api', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('../lib/api');
  const stub: Record<string, unknown> = {};
  for (const key of Object.keys(actual)) {
    stub[key] = typeof actual[key] === 'function' ? vi.fn(async () => ({ ok: false, error: 'not in this test' })) : actual[key];
  }
  return stub;
});
vi.mock('../components/DataBackupNotice', () => ({ DataBackupNotice: () => null }));
vi.mock('../components/DiskSpaceNotice', () => ({ DiskSpaceNotice: () => null }));

import * as api from '../lib/api';
import { UpdateTab } from '../components/settings/UpdateTab';

const mocked = () => vi.mocked(api);

beforeEach(() => {
  mocked().getDbBackupStatus.mockResolvedValue({ ok: true, data: { backup: null } } as never);
  mocked().listReleases.mockResolvedValue({ ok: true, data: { currentVersion: '4.0.0', releases: [] } } as never);
  mocked().getUpdateChannel.mockResolvedValue({ ok: true, data: { channel: 'stable' } } as never);
});

describe('the update tab shows what is new after an update', () => {
  it('shows the installed version\'s notes once it is up to date', async () => {
    mocked().checkForUpdates.mockResolvedValue({ ok: true, data: { currentVersion: '4.0.0', latestVersion: '4.0.0', updateAvailable: false, channel: 'stable', releaseNotes: 'The very last line of the notes.' } } as never);
    render(<UpdateTab />);
    await waitFor(() => expect(screen.getByText('What\'s new in 4.0.0')).toBeTruthy());
    expect(screen.getByText('The very last line of the notes.')).toBeTruthy();
  });

  it('shows no notes when the newest release is older than the installed version', async () => {
    mocked().checkForUpdates.mockResolvedValue({ ok: true, data: { currentVersion: '4.0.0', latestVersion: '3.9.0', updateAvailable: false, channel: 'stable', releaseNotes: 'The very last line of the notes.' } } as never);
    render(<UpdateTab />);
    await waitFor(() => expect(screen.getByText('You\'re up to date.')).toBeTruthy());
    expect(screen.queryByText(/What's new in/)).toBeNull();
    expect(screen.queryByText('The very last line of the notes.')).toBeNull();
  });
});
