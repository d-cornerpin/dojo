// The switches beside one phone number hold for what comes in as for what goes out: with them off, a text to that
// number is not taken, a call to it is refused, and no automatic reply leaves from it.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import crypto from 'node:crypto';
import { Hono } from 'hono';
import * as w from '../../services/__tests__/mail-world.js';

vi.mock('../../db/connection.js', async () => (await import('../../services/__tests__/mail-world.js')).dbModule());
vi.mock('../../gateway/ws.js', async () => (await import('../../services/__tests__/mail-world.js')).wsModule());
vi.mock('../../agent/runtime.js', async () => (await import('../../services/__tests__/mail-world.js')).runtimeModule());
vi.mock('../../services/tunnel.js', () => ({ outsideBase: () => 'https://box.example.test' }));
vi.mock('../../agent/access/engine-route.js', () => ({ engineMayRouteTo: () => true, engineRouteRefusalReason: () => 'no grant' }));

import '../../db/migrations.js';
import { twilioRouter } from '../../gateway/routes/twilio.js';
import { deliverDueReplies } from '../../agent/v2/channel-sender.js';
import { recordDelivery } from '../../agent/v2/deliveries.js';
import { setTwilioCredentials, updateTwilioSettings, upsertTwilioNumber } from '../auth.js';

const OURS = '+18085550100';
const PERSON = '+19095550100';
const app = new Hono().route('/api/twilio', twilioRouter);
const cards = () => w.world.db!.prepare("SELECT key FROM healer_state WHERE scope = 'owner_told' AND key LIKE 'twilionumber:%'").all();
const texts = () => w.world.db!.prepare("SELECT id FROM messages WHERE channel = 'sms'").all();

async function webhook(path: 'sms' | 'voice', form: Record<string, string>): Promise<string> {
  const url = `/api/twilio/webhook/${path}`;
  const data = `https://box.example.test${url}` + Object.keys(form).sort().map((k) => k + form[k]).join('');
  const res = await app.request(url, {
    method: 'POST',
    headers: { 'X-Twilio-Signature': crypto.createHmac('sha1', 'token').update(data).digest('base64'), host: 'box.example.test', 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(form).toString(),
  });
  return res.text();
}
const text = (sid: string) => webhook('sms', { MessageSid: sid, From: PERSON, To: OURS, Body: 'hello' });
const call = (direction: string) => webhook('voice', { CallSid: 'CA1', Direction: direction, ...(direction === 'inbound' ? { From: PERSON, To: OURS } : { From: OURS, To: PERSON }) });

beforeEach(async () => {
  await w.freshWorld();
  w.wake.mockResolvedValue(undefined);
  setTwilioCredentials('AC1', 'token');
  updateTwilioSettings({ enabled: true, smsEnabled: true, voiceEnabled: true, voiceUnknownCallerAction: 'agent' });
  w.world.db!.prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('twilio_sms_approved_senders', ?)").run(JSON.stringify([{ address: PERSON, name: 'Pat' }]));
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ sid: 'SM-out' }), { status: 201 })));
});
afterEach(() => { vi.unstubAllGlobals(); });

describe('a phone number of ours', () => {
  it('switched on, takes texts and calls, however it is written in Settings', async () => {
    upsertTwilioNumber('(808) 555-0100');
    await text('SM1');
    expect(texts()).toHaveLength(1);
    expect(await call('inbound')).toContain('<Stream');
  });

  it('switched off, takes neither and says nothing about it; a call the agent placed still connects', async () => {
    upsertTwilioNumber(OURS, { smsEnabled: false, voiceEnabled: false });
    await text('SM1');
    expect(texts()).toEqual([]);
    expect(await call('inbound')).toContain('Reject');
    expect(await call('outbound-api')).toContain('<Stream');
    expect(cards()).toEqual([]);
  });

  it('switched off, sends no automatic reply', async () => {
    upsertTwilioNumber(OURS, { smsEnabled: false });
    recordDelivery({ agentId: 'primary', tool: 'auto-route', channel: 'sms', recipientId: PERSON, outcome: 'pending',
      payload: { text: 'an answer', address: { channel: 'sms', to: PERSON, from: OURS } } });
    await deliverDueReplies(Date.now() + 1000);
    expect(fetch).not.toHaveBeenCalled();
    expect(w.world.db!.prepare("SELECT outcome FROM deliveries WHERE tool = 'auto-route'").get()).toEqual({ outcome: 'failed' });
  });

  it('not in Settings, takes nothing, and the owner is told once', async () => {
    await text('SM1');
    await text('SM2');
    await call('inbound');
    expect(texts()).toEqual([]);
    expect(cards()).toEqual([{ key: `twilionumber:${OURS}` }]);
  });
});
