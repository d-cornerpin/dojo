// A text or voicemail the Dojo could not store is answered 500, so Twilio records the failure and, asked by the
// address it was given, sends it again.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import crypto from 'node:crypto';
import { Hono } from 'hono';
import * as w from '../../services/__tests__/mail-world.js';

vi.mock('../../db/connection.js', async () => (await import('../../services/__tests__/mail-world.js')).dbModule());
vi.mock('../../gateway/ws.js', async () => (await import('../../services/__tests__/mail-world.js')).wsModule());
vi.mock('../../agent/runtime.js', async () => (await import('../../services/__tests__/mail-world.js')).runtimeModule());
vi.mock('../auth.js', async (orig) => ({ ...(await orig<typeof import('../auth.js')>()), getTwilioCreds: () => ({ sid: 'AC1', token: 'tok-test' }), isSmsEnabled: () => true }));

import '../../db/migrations.js';

const { twilioRouter } = await import('../../gateway/routes/twilio.js');
const app = new Hono().route('/api/twilio', twilioRouter);

async function hook(name: string, form: Record<string, string>): Promise<number> {
  const url = `https://box.example.test/api/twilio/webhook/${name}`;
  const data = url + Object.keys(form).sort().map((k) => k + form[k]).join('');
  const signature = crypto.createHmac('sha1', 'tok-test').update(data).digest('base64');
  const res = await app.request(`/api/twilio/webhook/${name}`, {
    method: 'POST',
    headers: { 'X-Twilio-Signature': signature, host: 'box.example.test', 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(form).toString(),
  });
  return res.status;
}

const numbers = { From: '+15055550102', To: '+18085550100' };

beforeEach(async () => {
  await w.freshWorld();
  w.world.db!.exec("CREATE TRIGGER full_disk BEFORE INSERT ON messages BEGIN SELECT RAISE(ABORT, 'database or disk is full'); END");
});

describe('a message that cannot be stored', () => {
  it.each([
    ['sms', { ...numbers, MessageSid: 'SM1', Body: 'hello' }],
    ['voicemail-recording', { ...numbers, CallSid: 'CA1', RecordingSid: 'RE1', RecordingDuration: '150' }],
    ['voicemail-transcription', { ...numbers, CallSid: 'CA2', TranscriptionText: 'call me back' }],
  ])('%s is answered 500', async (name, form) => {
    expect(await hook(name, form as Record<string, string>)).toBe(500);
  });
});
