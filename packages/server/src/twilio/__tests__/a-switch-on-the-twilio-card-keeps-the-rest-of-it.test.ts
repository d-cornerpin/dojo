// A switch on the Twilio card sends only what changed: the number keeps its name and the answer keeps the webhook addresses.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { Hono } from 'hono';
import * as w from '../../services/__tests__/mail-world.js';

vi.mock('../../db/connection.js', async () => (await import('../../services/__tests__/mail-world.js')).dbModule());
vi.mock('../../gateway/ws.js', async () => (await import('../../services/__tests__/mail-world.js')).wsModule());
vi.mock('../../agent/runtime.js', async () => (await import('../../services/__tests__/mail-world.js')).runtimeModule());
vi.mock('../../services/tunnel.js', () => ({ outsideBase: () => 'https://box.example.test' }));

import '../../db/migrations.js';

const { twilioRouter } = await import('../../gateway/routes/twilio.js');
const app = new Hono().route('/api/twilio', twilioRouter);

async function send(method: string, path: string, body: unknown): Promise<unknown> {
  const res = await app.request(`/api/twilio${path}`, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return ((await res.json()) as { data: unknown }).data;
}

beforeEach(async () => { await w.freshWorld(); });

describe('a switch on the Twilio card', () => {
  it('keeps the saved name of the number', async () => {
    await send('POST', '/numbers', { number: '+18085550100', label: 'Front desk' });
    expect(await send('POST', '/numbers', { number: '+18085550100', sms_enabled: false }))
      .toMatchObject([{ label: 'Front desk', smsEnabled: false }]);
  });

  it('is answered with the webhook addresses', async () => {
    expect(await send('PATCH', '/settings', { enabled: true })).toMatchObject({
      enabled: true, webhookError: null, webhooks: { sms: 'https://box.example.test/api/twilio/webhook/sms#rp=ct,5xx&rc=3' },
    });
  });
});
