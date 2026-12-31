// A call the agent places counts as reaching a person only once it is answered. One nobody answers is recorded as
// failed, its opening words are recorded nowhere as said, and the agent that placed it is told.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as w from '../../services/__tests__/mail-world.js';

vi.mock('../../db/connection.js', async () => (await import('../../services/__tests__/mail-world.js')).dbModule());
vi.mock('../../gateway/ws.js', async () => (await import('../../services/__tests__/mail-world.js')).wsModule());
vi.mock('../../agent/runtime.js', async () => (await import('../../services/__tests__/mail-world.js')).runtimeModule());
vi.mock('../../services/tunnel.js', () => ({ outsideBase: () => 'https://box.example.test' }));
vi.mock('../../voice/smart-turn.js', () => ({ predictTurnComplete: async () => null, TURN_COMPLETE_THRESHOLD: 0.5, warmUpSmartTurn: async () => {} }));
vi.mock('../../voice/stt-service.js', () => ({ ensureSttReady: async () => {}, DEFAULT_STT_MODEL_KEY: 'moonshine-base' }));
const spoken = vi.hoisted((): string[] => []);
vi.mock('../tts-bridge.js', () => ({ synthesizeForTwilio: async (text: string) => (spoken.push(text), { pcm: new Float32Array(160), sampleRate: 8000 }) }));

import '../../db/migrations.js';
import { setTwilioCredentials, updateTwilioSettings, upsertTwilioNumber } from '../auth.js';
import { executeVoiceCall } from '../voice-outbound.js';
import { endCallSession, getCallSession } from '../call-session.js';
import { REDACTED_CREDENTIAL, forgetHandedCredentialValues, noteFilledValues, noteHandedCredentialValues } from '../../credentials/secret-values.js';
import { addCredential } from '../../credentials/store.js';
import { outboundIntentForTool, withOutboundAsync } from '../../agent/v2/outbound.js';

const PERSON = '+12025550121';
const OPENING = 'Your table is booked.';
const rows = () => w.world.db!.prepare("SELECT tool, outcome, detail, json_extract(payload_json, '$.text') AS words FROM deliveries WHERE channel = 'phone'").all();
const notices = () => w.world.db!.prepare("SELECT content FROM messages WHERE origin_intent = 'delivery_failure_owed'").all() as Array<{ content: string }>;
const place = (opening = OPENING) => {
  const args = { to: PERSON, opening_message: opening };
  return withOutboundAsync(outboundIntentForTool('primary', 'voice_call', args, null)!, () => executeVoiceCall({ ...args, agentId: 'primary' }));
};

beforeEach(async () => {
  await w.freshWorld();
  spoken.length = 0;
  w.wake.mockResolvedValue(undefined);
  setTwilioCredentials('AC1', 'token');
  updateTwilioSettings({ enabled: true, voiceEnabled: true });
  upsertTwilioNumber('+12025550119', { isDefault: true });
  w.world.db!.prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('twilio_voice_approved_callers', ?)").run(JSON.stringify([{ address: PERSON, name: 'Pat' }]));
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ sid: 'CA-out' }), { status: 201 })));
});
afterEach(() => { endCallSession('CA-out', 'test-end'); forgetHandedCredentialValues(); vi.unstubAllGlobals(); });

describe('a call the agent places', () => {
  it('is no delivery while it rings, nor when nobody answers, and the agent hears that', async () => {
    expect((await place()).ok).toBe(true);
    expect(rows()).toEqual([{ tool: 'voice_call', outcome: 'pending', detail: 'call placed', words: null }]);
    endCallSession('CA-out', 'no-answer');
    await vi.waitFor(() => expect(notices()).toHaveLength(1));
    expect(rows()).toEqual([{ tool: 'voice_call', outcome: 'failed', detail: 'call not answered (no-answer)', words: null }]);
    expect(notices()[0].content).toContain('Pat was not answered (no-answer)');
    expect(w.wake).toHaveBeenCalledTimes(1);
  });

  it('is one delivery, with its opening words, once it is answered', async () => {
    await place();
    getCallSession('CA-out')!.start();
    await vi.waitFor(() => expect(rows()).toEqual([{ tool: 'voice_call', outcome: 'delivered', detail: 'call answered', words: OPENING }]));
    endCallSession('CA-out', 'completed');
    expect(notices()).toEqual([]);
  });

  it('with no opening words records that it was answered, never as words said', async () => {
    await executeVoiceCall({ agentId: 'primary', to: PERSON, purpose: 'the morning news' });
    getCallSession('CA-out')!.start();
    await vi.waitFor(() => expect(w.world.db!.prepare("SELECT outcome, json_extract(payload_json, '$.text') AS words, json_extract(payload_json, '$.answered') AS answered FROM deliveries WHERE channel = 'phone'").all())
      .toEqual([{ outcome: 'delivered', words: null, answered: 'The call was answered and held live. Purpose: the morning news' }]));
  });

  it('records an answered call\'s purpose with every saved login blanked', async () => {
    noteHandedCredentialValues('primary', ['gate-code-777111']);
    await executeVoiceCall({ agentId: 'primary', to: PERSON, purpose: 'give Pat the gate code gate-code-777111' });
    getCallSession('CA-out')!.start();
    await vi.waitFor(() => expect(w.world.db!.prepare("SELECT json_extract(payload_json, '$.answered') AS answered FROM deliveries WHERE channel = 'phone' AND outcome = 'delivered'").all())
      .toEqual([{ answered: `The call was answered and held live. Purpose: give Pat the gate code ${REDACTED_CREDENTIAL}` }]));
  });

  it('says a code the owner saved, which the agent never used, and records it blanked', async () => {
    addCredential('alarm', { pin: '4821' }, null, null);
    await place('The panel takes 4821.');
    getCallSession('CA-out')!.start();
    await vi.waitFor(() => expect(rows()).toEqual([{ tool: 'voice_call', outcome: 'delivered', detail: 'call answered', words: `The panel takes ${REDACTED_CREDENTIAL}.` }]));
    expect(spoken).toEqual(['The panel takes 4821.']);
  });

  it('records the opening words with every saved login blanked, a short one too', async () => {
    noteHandedCredentialValues('primary', ['gate-code-777111']);
    const release = noteFilledValues('primary', ['4821']);
    await place('The gate is gate-code-777111 and the panel is 4821.');
    release();
    getCallSession('CA-out')!.start();
    const words = `The gate is ${REDACTED_CREDENTIAL} and the panel is ${REDACTED_CREDENTIAL}.`;
    await vi.waitFor(() => expect(rows()).toEqual([{ tool: 'voice_call', outcome: 'delivered', detail: 'call answered', words }]));
  });
});
