// A call from the owner's own number is him: the voice door connects it even when unknown callers are refused,
// and what he says on it is the owner's. An approved caller still connects; an unknown caller is still refused.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import crypto from 'node:crypto';
import { Hono } from 'hono';
import * as w from '../../services/__tests__/mail-world.js';

vi.mock('../../db/connection.js', async () => (await import('../../services/__tests__/mail-world.js')).dbModule());
vi.mock('../../gateway/ws.js', async () => (await import('../../services/__tests__/mail-world.js')).wsModule());
vi.mock('../../agent/runtime.js', async () => (await import('../../services/__tests__/mail-world.js')).runtimeModule());
vi.mock('../auth.js', () => ({
  getTwilioConfig: () => ({ configured: true, enabled: true, voiceEnabled: true, voiceMaxMinutesPerCall: 30, voiceUnknownCallerAction: 'reject', voiceVoicemailGreeting: 'Leave a message.' }),
  getTwilioCreds: () => ({ sid: 'AC1', token: 'tok-test' }),
  isVoiceEnabled: () => true,
  isSmsEnabled: () => false,
}));
vi.mock('../../services/tunnel.js', () => ({ outsideBase: () => 'https://box.example.test' }));
vi.mock('../../voice/stt-service.js', () => ({ transcribeBuffer: vi.fn(async () => ({ text: 'I approve, close it' })), ensureSttReady: vi.fn(async () => {}), DEFAULT_STT_MODEL_KEY: 'moonshine-base' }));

import '../../db/migrations.js';
const { twilioRouter } = await import('../../gateway/routes/twilio.js');
const { CallSession } = await import('../call-session.js');
const { ownerSaidSince, normalizeQuote } = await import('../../tracker/owner-words.js');
const { clearPlatformConfigCache } = await import('../../config/platform.js');

const OWNER = '+14045550100';
const APPROVED = '+19095550100';
const UNKNOWN = '+19095550101';
const app = new Hono().route('/api/twilio', twilioRouter);
const URL_ = 'https://box.example.test/api/twilio/webhook/voice';

async function call(from: string): Promise<string> {
  const form = { CallSid: `CA-${from}`, From: from, To: '+18085550100', Direction: 'inbound' };
  const data = URL_ + Object.keys(form).sort().map((k) => k + form[k as keyof typeof form]).join('');
  const signature = crypto.createHmac('sha1', 'tok-test').update(data).digest('base64');
  const res = await app.request('/api/twilio/webhook/voice', {
    method: 'POST',
    headers: { 'X-Twilio-Signature': signature, host: 'box.example.test', 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(form).toString(),
  });
  return res.text();
}

async function speak(from: string): Promise<{ relation?: string }> {
  const s = new CallSession({ callSid: `CA-talk-${from}`, streamSid: 'MZ1', direction: 'inbound', fromNumber: from, toNumber: '+18085550100', send: () => {} });
  await (s as unknown as { handleUtterance(p: Float32Array): Promise<void> }).handleUtterance(new Float32Array(16000));
  s.end('test');
  const row = w.world.db!.prepare('SELECT inbound_meta FROM messages WHERE external_message_id = ?').get(`CA-talk-${from}:1`) as { inbound_meta: string };
  return JSON.parse(row.inbound_meta) as { relation?: string };
}

beforeEach(async () => {
  await w.freshWorld();
  const set = (key: string, value: unknown) => w.world.db!.prepare('INSERT OR REPLACE INTO config (key, value) VALUES (?, ?)').run(key, JSON.stringify(value));
  set('imessage_approved_senders', [{ address: OWNER, name: 'Owner', is_primary: true, sharing_level: 'open_book' }]);
  set('twilio_voice_approved_callers', [{ address: APPROVED, name: 'Caller' }]);
});

describe('the owner calling from his own number', () => {
  it('is connected though unknown callers are refused, and his words on the call are his', async () => {
    expect(await call(OWNER)).toContain('<Stream');
    expect((await speak(OWNER)).relation).toBe('owner');
    expect(ownerSaidSince(0, normalizeQuote('I approve, close it'), 'primary')).toBe(true);
  });

  it('is named on the call, though only his iMessage record holds the number', async () => {
    w.world.db!.prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('owner_name', 'Alex Example')").run();
    clearPlatformConfigCache();
    await speak(OWNER);
    const { content } = w.world.db!.prepare('SELECT content FROM messages WHERE external_message_id = ?').get(`CA-talk-${OWNER}:1`) as { content: string };
    expect(content).toContain('[SOURCE: PHONE CALL FROM Alex Example]');
    expect(content).toContain('Their Name: Alex Example');
  });

  it('an approved caller is still connected, as a known contact', async () => {
    expect(await call(APPROVED)).toContain('<Stream');
    expect((await speak(APPROVED)).relation).toBe('known_contact');
  });

  it('an unknown caller is still refused', async () => {
    const answer = await call(UNKNOWN);
    expect(answer).not.toContain('<Stream');
    expect(answer).toContain('Reject');
  });

  it('an unknown caller the rule lets in is a third party, not a known contact', async () => {
    expect((await speak(UNKNOWN)).relation).toBe('third_party');
  });
});
