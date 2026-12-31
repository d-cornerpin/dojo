// Both Twilio safe lists show each person's sharing level, and a change is saved to that list alone.
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const lists = vi.hoisted(() => ({
  twilio_sms_approved_senders: JSON.stringify([{ name: 'Plumber', address: '+15550111', sharing_level: 'cautious' }]),
  twilio_voice_approved_callers: JSON.stringify([{ name: 'Florist', address: '+15550122', sharing_level: 'cautious' }]),
}) as Record<string, string>);
const setSetting = vi.hoisted(() => vi.fn(async (key: string, value: string) => ({ ok: true, data: { key, value } })));

vi.mock('../lib/api', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('../lib/api');
  return {
    ...actual,
    getTwilioConfigApi: vi.fn(async () => ({ ok: true, data: { configured: true, enabled: true, numbers: [], accountSid: 'AC0', voiceUnknownCallerAction: 'reject', voiceMaxMinutesPerCall: 10, voiceVoicemailGreeting: '' } })),
    getSetting: vi.fn(async (key: string) => ({ ok: true, data: { key, value: lists[key] } })),
    setSetting,
  };
});
vi.mock('../hooks/useToast', () => ({ useToast: () => ({ info: () => {}, error: () => {} }) }));

import { TwilioSettings } from '../components/TwilioSettings';

describe('the Twilio safe lists', () => {
  it.each([['Plumber', 'twilio_sms_approved_senders'], ['Florist', 'twilio_voice_approved_callers']])(
    'saves the level picked for %s',
    async (name, key) => {
      setSetting.mockClear();
      render(<TwilioSettings />);
      fireEvent.click(await screen.findByRole('button', { name: /twilio/i, expanded: false }));
      fireEvent.click(await screen.findByText(name));
      fireEvent.change(screen.getByRole('combobox', { name: `Sharing level for ${name}` }), { target: { value: 'open_book' } });
      await waitFor(() => expect(setSetting).toHaveBeenCalled());
      expect(setSetting.mock.calls[0][0]).toBe(key);
      expect(JSON.parse(setSetting.mock.calls[0][1])[0].sharing_level).toBe('open_book');
    },
  );
});
