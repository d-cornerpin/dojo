// One person is not listed twice under two spellings, on the iMessage list or on a channel's list.
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

vi.mock('../lib/api', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('../lib/api');
  const stored = JSON.stringify([{ address: '+1 (555) 010-0200', name: 'A', is_primary: false, sharing_level: 'cautious' }]);
  return {
    ...actual,
    getSetting: vi.fn(async (k: string) => ({ ok: true, data: { key: k, value: k === 'imessage_enabled' ? 'true' : stored } })),
    setSetting: vi.fn(async () => ({ ok: true, data: {} })),
    request: vi.fn(async () => ({ ok: true, data: {} })),
  };
});

import { IMBridgeSettings } from '../components/settings/IMBridgeSettings';
import { ChannelSafeSenders } from '../components/ChannelSafeSenders';

describe.each([
  ['the iMessage list', () => <IMBridgeSettings />, /Add sender$/, 'Phone number or Apple ID', 'Add sender'],
  ['a channel list', () => <ChannelSafeSenders configKey="sms_approved_senders" channelLabel="SMS" description="d" addressPlaceholder="p" />, /Add safe sms sender$/, 'Address', 'Add'],
] as const)('%s', (_what, card, add, field, submit) => {
  it('refuses a phone number it already holds, written another way', async () => {
    render(card());
    await screen.findByText('A');
    fireEvent.click(screen.getByRole('button', { name: add }));
    fireEvent.change(screen.getByLabelText(field), { target: { value: '555-010-0200' } });
    fireEvent.click(screen.getByRole('button', { name: submit }));
    expect(await screen.findByText(/already (on|in) the list/)).toBeTruthy();
  });
});
