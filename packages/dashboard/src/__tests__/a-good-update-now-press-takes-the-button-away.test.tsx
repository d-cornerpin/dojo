// A press of "Update now" that worked ends the wait, so the button goes and a second press cannot show a false error.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import type { ReactElement } from 'react';

vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'), {}, () => ({ ok: false, error: 'not in this test' }));
});
vi.mock('../components/DataBackupNotice', () => ({ DataBackupNotice: () => null }));
vi.mock('../components/DiskSpaceNotice', () => ({ DiskSpaceNotice: () => null }));

import * as api from '../lib/api';
import { UpdateTab } from '../components/settings/UpdateTab';

const mocked = () => vi.mocked(api);

beforeEach(() => {
  vi.useFakeTimers();
  mocked().checkForUpdates.mockResolvedValue({ ok: true, data: { currentVersion: '3.3.3', latestVersion: '3.4.0', updateAvailable: true, channel: 'stable' } } as never);
  mocked().getUpdateChannel.mockResolvedValue({ ok: true, data: { channel: 'stable' } } as never);
  mocked().getDbBackupStatus.mockResolvedValue({ ok: true, data: { backup: null } } as never);
  mocked().listReleases.mockResolvedValue({ ok: true, data: { currentVersion: '3.3.3', releases: [] } } as never);
  mocked().applyUpdate.mockResolvedValue({ ok: true, data: { message: 'It installs as soon as Main finishes.', newVersion: '3.4.0', previousVersion: '3.3.3', waiting: ['Main'] } } as never);
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

// Waits for the page to show it: each look moves the faked clock on and draws what has arrived.
const shown = <T,>(look: () => T) => vi.waitFor(async () => { await act(async () => {}); return look(); });

// Wait for the apply answer, then press "Update now".
const pressUpdateNow = async () => {
  render(<UpdateTab /> as ReactElement);
  fireEvent.click(await shown(() => screen.getByText('Install update')));
  fireEvent.click(screen.getByRole('button', { name: 'Install' }));
  fireEvent.click(await shown(() => screen.getByText('Update now')));
};

describe('Settings > Update, the wait-ending button', () => {
  it('goes after a press that worked, with no false error', async () => {
    mocked().updateNow.mockResolvedValue({ ok: true, data: { started: true } } as never);
    await pressUpdateNow();
    await shown(() => expect(screen.queryByText('Update now')).toBeNull());
    expect(screen.queryByText(/nothing was waiting/i)).toBeNull();
  });

  it('stays after a press that failed, with the error shown', async () => {
    mocked().updateNow.mockResolvedValue({ ok: false, error: 'The server could not end the wait.' } as never);
    await pressUpdateNow();
    await shown(() => expect(screen.getByText('The server could not end the wait.')).toBeTruthy());
    expect(screen.getByText('Update now')).toBeTruthy();
  });
});
