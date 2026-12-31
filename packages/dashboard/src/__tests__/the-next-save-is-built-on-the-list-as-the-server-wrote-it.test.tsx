// The server saves a phone number in its one form, so the text that is stored is not the text that was sent: the page
// shows what was stored and builds its next save on it.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const getSetting = vi.hoisted(() => vi.fn());
const setSetting = vi.hoisted(() => vi.fn());
vi.mock('../lib/api', async () => ({ ...(await vi.importActual<Record<string, unknown>>('../lib/api')), getSetting, setSetting, request: vi.fn(async () => ({ ok: true, data: {} })) }));

import { ChannelSafeSenders } from '../components/ChannelSafeSenders';
import { IMBridgeSettings } from '../components/settings/IMBridgeSettings';

const inOneForm = (value: string): string => value.replaceAll('(202) 555-0110', '+12025550110');
const listSaves = (): unknown[][] => setSetting.mock.calls.filter(([key]) => String(key).includes('approved'));

beforeEach(() => {
  setSetting.mockReset();
  setSetting.mockImplementation(async (key: string, value: string) => ({ ok: true, data: { key, value: inOneForm(value) } }));
  getSetting.mockImplementation(async (key: string) => ({ ok: true, data: { key, value: null } }));
});

describe('a saved approved list', () => {
  it.each([
    ['a phone list', <ChannelSafeSenders configKey="twilio_sms_approved_senders" channelLabel="text" description="d" addressPlaceholder="number" />, 'number', 'Add safe text sender'],
    ['the iMessage list', <IMBridgeSettings />, /user@example.com/, 'Add sender'],
  ] as const)('%s', async (_name, page, placeholder, add) => {
    render(page);
    if (_name === 'the iMessage list') fireEvent.click(await screen.findByRole('switch'));
    const save = async (address: string, nth: number): Promise<void> => {
      fireEvent.click(await screen.findByText(add));
      fireEvent.change(screen.getByPlaceholderText(placeholder), { target: { value: address } });
      const buttons = screen.getAllByRole('button', { name: /^Add( sender)?$/ });
      fireEvent.click(buttons[buttons.length - 1]);
      if (_name === 'the iMessage list') { await screen.findByText(address); fireEvent.click(await screen.findByText('Save')); }
      await waitFor(() => expect(listSaves()).toHaveLength(nth));
    };
    await save('(202) 555-0110', 1);
    await screen.findByText('+12025550110');
    await save('+12025550111', 2);
    expect(listSaves()[1][2]).toBe(inOneForm(String(listSaves()[0][1])));
  });
});
