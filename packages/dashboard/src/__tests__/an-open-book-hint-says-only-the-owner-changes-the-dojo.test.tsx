// The Open Book hint on an approved-list page tells the owner the truth: such a contact
// shares freely, but only the owner's own words change the Dojo.

import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

const getSetting = vi.hoisted(() => vi.fn());
const setSetting = vi.hoisted(() => vi.fn());

vi.mock('../lib/api', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('../lib/api');
  return { ...actual, getSetting, setSetting };
});

import { ChannelSafeSenders } from '../components/ChannelSafeSenders';

const STORED = JSON.stringify([{ address: 'a@x.test', name: 'A', is_primary: false, sharing_level: 'open_book' }]);

describe('the Open Book hint', () => {
  it('says only the owner changes the Dojo, never "treat as owner"', async () => {
    getSetting.mockResolvedValue({ ok: true, data: { key: 'k', value: STORED } });
    render(<ChannelSafeSenders configKey="gmail_approved_senders_acct1" channelLabel="Gmail" description="d" addressPlaceholder="name@x.test" />);
    fireEvent.click(await screen.findByRole('button', { name: 'A' }));   // the entry opens on its level
    const hint = screen.getByDisplayValue('Open Book').getAttribute('data-tip') ?? '';
    expect(hint).not.toMatch(/treat as owner/i);
    expect(hint).toMatch(/only your own words change the Dojo/i);
  });
});
