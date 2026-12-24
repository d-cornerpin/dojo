// A proxy chain lists one forwarded value per hop; the signature is checked against the address Twilio dialed, query included.
import { describe, it, expect, vi } from 'vitest';
import crypto from 'node:crypto';
import { Hono } from 'hono';

vi.mock('../auth.js', async (orig) => ({ ...(await orig<typeof import('../auth.js')>()), getTwilioCreds: () => ({ sid: 'AC1', token: 'tok-test' }) }));

const { twilioRouter } = await import('../../gateway/routes/twilio.js');
const app = new Hono().route('/api/twilio', twilioRouter);

describe('a webhook behind two proxies', () => {
  it('passes the signature check', async () => {
    const path = '/api/twilio/webhook/voice-status?from=box';
    const signature = crypto.createHmac('sha1', 'tok-test').update(`https://box.example.test${path}`).digest('base64');
    const res = await app.request(path, {
      method: 'POST',
      headers: { 'X-Twilio-Signature': signature, 'x-forwarded-proto': 'https,http', 'x-forwarded-host': 'box.example.test, inner:3001' },
    });
    expect(res.status).toBe(200);
  });
});
