// The Cautious hint tells the owner as much as the Dojo does: answer only what is asked,
// briefly, and keep personal answers general.

import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

const getSetting = vi.hoisted(() => vi.fn());
const setSetting = vi.hoisted(() => vi.fn());

vi.mock('../lib/api', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('../lib/api');
  return { ...actual, getSetting, setSetting };
});

import { ChannelSafeSenders } from '../components/ChannelSafeSenders';

const STORED = JSON.stringify([{ address: 'a@x.test', name: 'A', is_primary: false, sharing_level: 'cautious' }]);

describe('the Cautious hint', () => {
  it('says to answer only what is asked, briefly, and keep personal answers general', async () => {
    getSetting.mockResolvedValue({ ok: true, data: { key: 'k', value: STORED } });
    render(<ChannelSafeSenders configKey="gmail_approved_senders_acct1" channelLabel="Gmail" description="d" addressPlaceholder="name@x.test" />);
    fireEvent.click(await screen.findByRole('button', { name: 'A' }));   // the entry opens on its level
    const hint = screen.getByDisplayValue('Be Cautious').getAttribute('data-tip') ?? '';
    expect(hint).toMatch(/answer only what is asked/i);
    expect(hint).toMatch(/keep personal answers general/i);
  });
});
