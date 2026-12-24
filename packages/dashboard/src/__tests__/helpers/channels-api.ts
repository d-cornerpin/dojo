// The answers the Channels tab needs, over the shared `lib/api` stand-in: Twilio connected, one Google account, no Microsoft one.
import { vi } from 'vitest';
import { apiStub } from './api-stub';

const none = { accounts: [], maxPerKind: 5, lastActivity: null, todayActivity: { reads: 0, writes: 0 } };
const account = { id: 'g1', kind: 'agent', position: 1, email: 'agent@example.com', enabled: true, connected: true, services: {}, watchEmail: false, sendEmail: false, lastVerified: null };

export const twilio = {
  configured: true, enabled: true, smsEnabled: true, voiceEnabled: true, accountSid: 'AC00000000000000', voiceMaxMinutesPerCall: 10,
  voiceUnknownCallerAction: 'reject', voiceVoicemailGreeting: '', webhooks: null, webhookError: null,
  numbers: [{ number: '+12025550110', label: null, isDefault: true, smsEnabled: true, voiceEnabled: true }],
};

export const channelsApi = (actual: Record<string, unknown>): Record<string, unknown> => apiStub(actual, {
  getSetting: vi.fn(async () => ({ ok: true, data: { value: '' } })),
  getTwilioConfigApi: vi.fn(async () => ({ ok: true, data: twilio })),
  request: vi.fn(async (path: string) => ({
    ok: true,
    data: path === '/google/status' ? { ...none, accounts: [account], slots: { agent: {}, user: {} } }
      : path === '/microsoft/status' ? { ...none, officeTools: { status: 'installed', error: null } }
        : { full_disk: 'granted' },
  })),
});
