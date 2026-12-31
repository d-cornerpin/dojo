// A screen-sharing password the Dojo still holds can be removed beside the Screen Sharing switch; the Mac's sign-in stays.
import { it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

vi.mock('../lib/api', () => ({ getScreenShareStatus: vi.fn(), forgetVncPassword: vi.fn(), removeMacAccount: vi.fn() }));

import * as api from '../lib/api';
import { ScreenShareSettings } from '../components/ScreenSharePanel';

const status = (vncPasswordKept: boolean) => vi.mocked(api.getScreenShareStatus).mockResolvedValue(
  { ok: true, data: { enabled: true, managedByDojo: true, running: true, restartStrands: false, vncPasswordKept } });
const show = async (kept: boolean) => { status(kept); render(<ScreenShareSettings />); await screen.findByRole('switch'); };

beforeEach(() => { vi.clearAllMocks(); });

it('is removed, and the control goes with it; the sign-in stays', async () => {
  await show(true);
  vi.mocked(api.forgetVncPassword).mockImplementation(async () => { status(false); return { ok: true, data: { saved: false } }; });
  fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Remove' })).toBeNull());
  expect(api.forgetVncPassword).toHaveBeenCalledTimes(1);
  expect(api.removeMacAccount).not.toHaveBeenCalled();
});

it('stays, with the reason, when the server refuses', async () => {
  await show(true);
  vi.mocked(api.forgetVncPassword).mockResolvedValue({ ok: false, error: 'vault locked' });
  fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
  expect(await screen.findByText('vault locked')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Remove' })).toBeTruthy();
});

it('is not offered when none is kept', async () => {
  await show(false);
  expect(screen.queryByRole('button', { name: 'Remove' })).toBeNull();
});
