// The Twilio card says in plain words that it could not load, never a loading mark for good, and Retry recovers.
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

const getTwilioConfigApi = vi.hoisted(() => vi.fn());

vi.mock('../lib/api', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('../lib/api');
  return { ...actual, getTwilioConfigApi };
});

vi.mock('../hooks/useToast', () => ({ useToast: () => ({ info: () => {}, error: () => {} }) }));

import { TwilioSettings } from '../components/TwilioSettings';

describe('the Twilio card when its load fails', () => {
  it('says it could not load, and Retry shows the card', async () => {
    getTwilioConfigApi.mockResolvedValueOnce({ ok: false, error: 'box down' })
      .mockResolvedValue({ ok: true, data: { configured: false, enabled: false, numbers: [] } });
    render(<TwilioSettings />);
    await screen.findByText(/Could not load your Twilio settings: box down/);
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByRole('switch', { name: 'Enable Twilio' })).toBeTruthy();
  });
});
