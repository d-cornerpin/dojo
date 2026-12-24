// The owner's Stop while a call is being placed is reported as a Stop, not as Twilio rejecting the call.
import { describe, it, expect, vi } from 'vitest';

const stop = vi.hoisted(() => new AbortController());
vi.mock('../client.js', () => ({ placeCall: async () => { stop.abort(); return { ok: false, error: 'Twilio network error: This operation was aborted' }; } }));
vi.mock('../auth.js', () => ({ isVoiceEnabled: () => true, getDefaultFromNumber: () => '+12025550119', getNumber: () => ({ voiceEnabled: true }) }));
vi.mock('../../services/tunnel.js', () => ({ outsideBase: () => 'https://example.invalid' }));
vi.mock('../../agent/abortable-call.js', () => ({ openAgentCall: () => ({ signal: stop.signal, release: () => {} }) }));
vi.mock('../../services/channel-safe-senders.js', () => ({ getTwilioVoiceSafeCallers: () => [{ name: 'Caller', address: '+12025550198' }] }));
vi.mock('../../services/safe-senders.js', () => ({ ownerIMessageRecords: () => [], recipientKind: () => 'an approved sender' }));

const { executeVoiceCall } = await import('../voice-outbound.js');

describe('Stop while a call is being placed', () => {
  it('says the owner pressed Stop', async () => {
    const res = await executeVoiceCall({ agentId: 'primary', to: '+12025550198' });
    expect(res.message).toBe('Voice NOT placed - the owner pressed Stop before Twilio confirmed the call.');
  });
});
