// An update downloads and checks at once but installs when no agent is mid-turn. The apply answer
// can name what the install is waiting for; the tab then offers a button that ends the wait.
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
import { waitForRestart } from '../lib/wait-for-restart';
import { UpdateTab } from '../components/settings/UpdateTab';

const mocked = () => vi.mocked(api);

beforeEach(() => {
  vi.useFakeTimers();
  mocked().checkForUpdates.mockResolvedValue({ ok: true, data: { currentVersion: '3.3.3', latestVersion: '3.4.0', updateAvailable: true, channel: 'stable' } } as never);
  mocked().getUpdateChannel.mockResolvedValue({ ok: true, data: { channel: 'stable' } } as never);
  mocked().getDbBackupStatus.mockResolvedValue({ ok: true, data: { backup: null } } as never);
  mocked().listReleases.mockResolvedValue({ ok: true, data: { currentVersion: '3.3.3', releases: [] } } as never);
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

// An answer may take real time while the page's clock is faked: wait for what the page shows.
const shown = (text: string | RegExp) => vi.waitFor(() => screen.getByText(text));
const gone = (text: string) => vi.waitFor(() => expect(screen.queryByText(text)).toBeNull());

// Press the update button.
const pressUpdate = async () => {
  render(<UpdateTab /> as ReactElement);
  fireEvent.click(await shown('Install update'));
  fireEvent.click(screen.getByRole('button', { name: 'Install' }));
};

describe('Settings > Update waiting for a quiet moment', () => {
  it('names what it is waiting for, and its button ends the wait', async () => {
    mocked().applyUpdate.mockResolvedValue({ ok: true, data: { message: '3.4.0 is downloaded and checked. It installs as soon as Main finishes what it is doing.', newVersion: '3.4.0', previousVersion: '3.3.3', waiting: ['Main'] } } as never);
    await pressUpdate();
    expect(await shown('Update now')).toBeTruthy();
    expect(screen.getByText(/Main/)).toBeTruthy();
    fireEvent.click(screen.getByText('Update now'));
    expect(mocked().updateNow).toHaveBeenCalledTimes(1);
  });

  it('a refused press shows the refusal', async () => {
    mocked().applyUpdate.mockResolvedValue({ ok: true, data: { message: 'It installs as soon as Main finishes.', newVersion: '3.4.0', previousVersion: '3.3.3', waiting: ['Main'] } } as never);
    mocked().updateNow.mockResolvedValue({ ok: false, error: 'The server could not end the wait.' } as never);
    await pressUpdate();
    fireEvent.click(await shown('Update now'));
    expect(await shown('The server could not end the wait.')).toBeTruthy();
  });

  it('a press when nothing waits any more says so and takes the button away', async () => {
    mocked().applyUpdate.mockResolvedValue({ ok: true, data: { message: 'It installs as soon as Main finishes.', newVersion: '3.4.0', previousVersion: '3.3.3', waiting: ['Main'] } } as never);
    mocked().updateNow.mockResolvedValue({ ok: true, data: { started: false } } as never);
    await pressUpdate();
    fireEvent.click(await shown('Update now'));
    expect(await shown(/nothing was waiting/i)).toBeTruthy();
    expect(screen.queryByText('Update now')).toBeNull();
  });

  it('a wait that ends in a failure takes the wait-ending button away', async () => {
    mocked().applyUpdate.mockResolvedValue({ ok: true, data: { message: 'It installs as soon as Main finishes.', newVersion: '3.4.0', previousVersion: '3.3.3', waiting: ['Main'] } } as never);
    mocked().getVersion.mockResolvedValue({ ok: true, data: { version: '3.3.3', episode: { phase: 'interrupted', targetVersion: '3.4.0' } } } as never);
    await pressUpdate();
    await shown('Update now');
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    await gone('Update now');
  });

  it('an apply that installs at once offers no wait-ending button', async () => {
    mocked().applyUpdate.mockResolvedValue({ ok: true, data: { message: 'Updated to 3.4.0.', newVersion: '3.4.0', previousVersion: '3.3.3' } } as never);
    await pressUpdate();
    await shown('Updated to 3.4.0.');
    expect(screen.queryByText('Update now')).toBeNull();
  });

  it('a wait that begins after a slow download was answered still offers the button', async () => {
    mocked().applyUpdate.mockResolvedValue({ ok: true, data: { message: '3.4.0 is on its way.', newVersion: '3.4.0', previousVersion: '3.3.3' } } as never);
    await pressUpdate();
    await shown('3.4.0 is on its way.');
    mocked().getVersion.mockResolvedValue({ ok: true, data: { version: '3.3.3', waiting: { target: '3.4.0', since: '2026-12-11T12:00:00.000Z', waitingFor: ['Main'] } } } as never);
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(await shown('Update now')).toBeTruthy();
  });

  describe('opened while an update waits', () => {
    const waiting = { ok: true, data: { version: '3.3.3', onTheWay: { target: '3.4.0' }, waiting: { target: '3.4.0', since: '2026-12-11T12:00:00.000Z', waitingFor: ['Main'] } } } as never;
    const reload = vi.fn();
    beforeEach(async () => {
      reload.mockClear();
      vi.stubGlobal('location', { ...window.location, reload });
      mocked().getVersion.mockResolvedValue(waiting);
      render(<UpdateTab /> as ReactElement);
      await shown('Update now');
    });

    it('offers "Update now" and reloads when the new version is up', async () => {
      expect(screen.getByText('Update now')).toBeTruthy();
      expect(mocked().applyUpdate).not.toHaveBeenCalled();
      mocked().getVersion.mockResolvedValue({ ok: true, data: { version: '3.4.0' } } as never);
      await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
      await vi.waitFor(() => expect(reload).toHaveBeenCalled());
    });

    it('says so when the install fails', async () => {
      mocked().getVersion.mockResolvedValue({ ok: true, data: { version: '3.3.3', waitFailed: { target: '3.4.0', message: 'disk is full' } } } as never);
      await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
      expect(await shown(/disk is full/)).toBeTruthy();
      expect(screen.queryByText('Update now')).toBeNull();
    });
  });

  it('opened while an update downloads, it shows the install and offers no second one', async () => {
    mocked().getVersion.mockResolvedValue({ ok: true, data: { version: '3.3.3', waiting: null, onTheWay: { target: '3.4.0' } } } as never);
    render(<UpdateTab /> as ReactElement);
    expect(await shown(/Downloading and installing/)).toBeTruthy();
    await vi.waitFor(() => screen.getByRole('button', { name: 'Install update' }));
    expect((screen.getByRole('button', { name: 'Install update' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByText('Update now')).toBeNull();
  });

  it('the reload wait names who the install is waiting for', async () => {
    mocked().getVersion.mockResolvedValue({ ok: true, data: { version: '3.3.3', waiting: { target: '3.4.0', since: '2026-12-11T12:00:00.000Z', waitingFor: ['Main', 'Helper'] } } } as never);
    const ac = new AbortController();
    const statuses: string[] = [];
    const p = waitForRestart({ expectedVersion: '3.4.0', previousVersion: '3.3.3', signal: ac.signal, onStatus: (s) => statuses.push(s), intervalMs: 1000 });
    await vi.advanceTimersByTimeAsync(2000);
    await vi.waitFor(() => expect(statuses).toContain('Waiting for Main and Helper to finish before restarting.'));
    ac.abort();
    await p;
  });
});
