// Saving the approved senders never touches the iMessage switch: it may have been turned off on another device since
// this page was opened. Only a switch moved here, before there was anyone on the list, goes with the save.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const getSetting = vi.hoisted(() => vi.fn());
const setSetting = vi.hoisted(() => vi.fn());
const request = vi.hoisted(() => vi.fn());
vi.mock('../lib/api', async () => ({ ...(await vi.importActual<Record<string, unknown>>('../lib/api')), getSetting, setSetting, request }));

import { IMBridgeSettings } from '../components/settings/IMBridgeSettings';

const STORED = JSON.stringify([{ address: 'a@x.test', name: 'A', is_primary: true, sharing_level: 'open_book' }]);
const ok = (value: string | null) => ({ ok: true, data: { key: 'k', value } });
const stored = (enabled: string, list: string | null): void => {
  getSetting.mockImplementation(async (k: string) => ok(k === 'imessage_approved_senders' ? list : k === 'imessage_enabled' ? enabled : null));
};
const addSender = async (address: string): Promise<void> => {
  fireEvent.click(await screen.findByText('Add sender'));
  fireEvent.change(screen.getByPlaceholderText(/user@example.com/), { target: { value: address } });
  fireEvent.click(screen.getByText('Add sender'));
  await screen.findByRole('button', { name: address });
};
const switchWrites = () => setSetting.mock.calls.filter(([k]) => k === 'imessage_enabled').map(([, v]) => v);

beforeEach(() => {
  getSetting.mockReset(); setSetting.mockReset(); request.mockReset();
  request.mockResolvedValue({ ok: true, data: {} });
  setSetting.mockResolvedValue(ok('v'));
});

describe('saving the approved senders', () => {
  it('writes the list and not the switch', async () => {
    stored('true', STORED);
    render(<IMBridgeSettings />);
    fireEvent.click(await screen.findByText('Save'));
    await waitFor(() => expect(setSetting).toHaveBeenCalledWith('imessage_default_sender', 'a@x.test'));
    expect(switchWrites()).toEqual([]);
  });

  it('a save refused because the list moved takes over the switch as it now is', async () => {
    stored('true', STORED);
    render(<IMBridgeSettings />);
    await addSender('b@x.test');
    const save = await screen.findByText('Save');
    stored('false', STORED);
    setSetting.mockResolvedValueOnce({ ok: false, error: 'This list changed since you loaded it.' });
    fireEvent.click(save);
    await screen.findByText(/changed since you loaded it/);
    await waitFor(() => expect(screen.getByRole('switch').getAttribute('aria-checked')).toBe('false'));
    expect(switchWrites()).toEqual([]);
  });

  it('a switch turned on before anyone was on the list goes with the first save', async () => {
    stored('false', '[]');
    render(<IMBridgeSettings />);
    fireEvent.click(await screen.findByRole('switch'));
    expect(switchWrites()).toEqual([]);
    await addSender('me@x.test');
    fireEvent.click(await screen.findByText('Save'));
    await waitFor(() => expect(switchWrites()).toEqual(['true']));
  });
});
