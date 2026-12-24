// A Twilio list that could not be loaded says so and offers Retry, never "Nobody yet".
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

const listTexts = vi.hoisted(() => vi.fn());

vi.mock('../lib/api', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('../lib/api');
  return {
    ...actual,
    getTwilioConfigApi: vi.fn(async () => ({ ok: true, data: { configured: true, enabled: true, numbers: [], accountSid: 'AC0', voiceUnknownCallerAction: 'reject', voiceMaxMinutesPerCall: 10, voiceVoicemailGreeting: '' } })),
    getSetting: vi.fn(async (key: string) => (key === 'twilio_sms_approved_senders' ? listTexts() : { ok: true, data: { value: null } })),
  };
});
vi.mock('../hooks/useToast', () => ({ useToast: () => ({ info: () => {}, error: () => {} }) }));

import { TwilioSettings } from '../components/TwilioSettings';

describe('a Twilio safe list that fails to load', () => {
  it('says it could not load, and Retry shows the list', async () => {
    listTexts.mockResolvedValueOnce({ ok: false, error: 'box down' })
      .mockResolvedValue({ ok: true, data: { value: JSON.stringify([{ name: 'Plumber', address: '+15550111' }]) } });
    render(<TwilioSettings />);
    fireEvent.click(await screen.findByRole('button', { name: /twilio/i, expanded: false }));
    await screen.findByText(/Could not load your SMS safe senders/);
    expect(screen.getAllByText('Nobody yet.')).toHaveLength(1);   // the callers list, which did load
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('Plumber')).toBeTruthy();
  });
});
