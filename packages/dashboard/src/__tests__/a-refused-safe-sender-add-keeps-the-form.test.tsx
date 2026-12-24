// A safe sender the server refuses leaves the form open with what was typed, and the reason.
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

vi.mock('../lib/api', async () => ({
  ...(await vi.importActual<Record<string, unknown>>('../lib/api')),
  getSetting: vi.fn(async () => ({ ok: true, data: { value: null } })),
  setSetting: vi.fn(async () => ({ ok: false, error: 'This list changed since you loaded it.' })),
}));

import { ChannelSafeSenders } from '../components/ChannelSafeSenders';

describe('a refused safe sender', () => {
  it('stays typed in the open form', async () => {
    render(<ChannelSafeSenders configKey="gmail_approved_senders_a" channelLabel="Gmail" description="d" addressPlaceholder="name@example.com" />);
    fireEvent.click(await screen.findByRole('button', { name: /Add safe gmail sender/ }));
    fireEvent.change(screen.getByPlaceholderText('name@example.com'), { target: { value: 'someone@example.com' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    await screen.findByText(/changed since you loaded it/);
    expect((screen.getByPlaceholderText('name@example.com') as HTMLInputElement).value).toBe('someone@example.com');
  });
});
