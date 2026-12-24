// A voicemail Twilio gives no transcript for still reaches the agent, once; a hang-up files nothing.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import crypto from 'node:crypto';
import { Hono } from 'hono';
import * as w from '../../services/__tests__/mail-world.js';

vi.mock('../../db/connection.js', async () => (await import('../../services/__tests__/mail-world.js')).dbModule());
vi.mock('../../gateway/ws.js', async () => (await import('../../services/__tests__/mail-world.js')).wsModule());
vi.mock('../../agent/runtime.js', async () => (await import('../../services/__tests__/mail-world.js')).runtimeModule());
vi.mock('../auth.js', async (orig) => ({ ...(await orig<typeof import('../auth.js')>()), getTwilioCreds: () => ({ sid: 'AC1', token: 'tok-test' }) }));

import '../../db/migrations.js';

const { twilioRouter } = await import('../../gateway/routes/twilio.js');
const app = new Hono().route('/api/twilio', twilioRouter);

async function post(hook: string, form: Record<string, string>): Promise<void> {
  const url = `https://box.example.test/api/twilio/webhook/${hook}`;
  const all = { From: '+13035550101', To: '+18085550100', ...form };
  const data = url + Object.keys(all).sort().map((k) => k + all[k as keyof typeof all]).join('');
  const signature = crypto.createHmac('sha1', 'tok-test').update(data).digest('base64');
  const res = await app.request(`/api/twilio/webhook/${hook}`, {
    method: 'POST',
    headers: { 'X-Twilio-Signature': signature, host: 'box.example.test', 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(all).toString(),
  });
  expect(res.status).toBe(200);
}

const recorded = (CallSid: string, seconds: number) => post('voicemail-recording', { CallSid, RecordingSid: `RE-${CallSid}`, RecordingDuration: String(seconds) });
const untranscribed = (CallSid: string) => post('voicemail-transcription', { CallSid, TranscriptionText: '' });
const filed = () => (w.world.db!.prepare("SELECT content FROM messages WHERE agent_id = 'primary' AND channel = 'phone'").all() as Array<{ content: string }>).map((r) => r.content);

beforeEach(async () => { await w.freshWorld(); });

describe('a voicemail with no transcript', () => {
  it('is filed once when the message is too long to be transcribed', async () => {
    await recorded('CA-long', 150);
    await untranscribed('CA-long');
    expect(filed()).toHaveLength(1);
    expect(filed()[0]).toContain('150-second message could not be turned into text');
    expect(filed()[0]).toContain('+13035550101');
  });

  it('is filed when Twilio could not transcribe it', async () => {
    await recorded('CA-mumble', 20);
    expect(filed()).toHaveLength(0);
    await untranscribed('CA-mumble');
    expect(filed()).toHaveLength(1);
    expect(filed()[0]).toContain('20-second message could not be turned into text');
  });

  it('of two seconds or less files nothing', async () => {
    await recorded('CA-hangup', 2);
    await untranscribed('CA-hangup');
    expect(filed()).toHaveLength(0);
  });
});
