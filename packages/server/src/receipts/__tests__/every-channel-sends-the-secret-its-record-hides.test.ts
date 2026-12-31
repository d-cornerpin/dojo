// By text message, mail and Teams the person gets a saved code as written, and the record of the send hides it.
// The real send tools through the tool door; only the network is a stand-in. Every value is made up.
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import * as w from '../../services/__tests__/mail-world.js';

vi.mock('../../db/connection.js', async () => (await import('../../services/__tests__/mail-world.js')).dbModule());
vi.mock('../../gateway/ws.js', async () => (await import('../../services/__tests__/mail-world.js')).wsModule());
vi.mock('../../microsoft/auth.js', async (orig) => ({ ...(await orig<object>()), getValidAccessTokenForAccount: async () => 'made-up' }));

import '../../db/migrations.js';
import { toolResultOf } from '../../agent/tool-outcome.js';
import { executeTool } from '../../agent/tools/index.js';
import { addCredential } from '../../credentials/store.js';
import { forgetHandedCredentialValues } from '../../credentials/secret-values.js';
import { setTwilioCredentials, updateTwilioSettings, upsertTwilioNumber } from '../../twilio/auth.js';

const PAT = '+12025550121';
const WORDS = 'The panel takes 4821 twice.';
const posted: string[] = [];

beforeEach(async () => {
  await w.freshWorld();
  forgetHandedCredentialValues();
  posted.length = 0;
  setTwilioCredentials('AC1', 'made-up');
  updateTwilioSettings({ enabled: true, smsEnabled: true });
  upsertTwilioNumber('+12025550119', { isDefault: true, smsEnabled: true });
  const db = w.world.db!;
  db.prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('twilio_sms_approved_senders', ?)").run(JSON.stringify([{ address: PAT, name: 'Pat' }]));
  db.prepare("INSERT OR REPLACE INTO microsoft_accounts (id, kind, position, email, enabled, connected, send_email) VALUES ('agent', 'agent', 1, 'agent@example.com', 1, 1, 1)").run();
  vi.stubGlobal('fetch', async (_url: unknown, init?: { body?: unknown }) => {
    posted.push(decodeURIComponent(String(init?.body ?? '').replace(/\+/g, ' ')));
    return new Response(JSON.stringify({ sid: 'SM1', id: 'sent-1', status: 'delivered', value: [] }), { status: 201, headers: { 'content-type': 'application/json' } });
  });
  addCredential('alarm', { pin: '4821' }, null, null);
});
afterEach(() => { vi.unstubAllGlobals(); });

describe('a saved code in a send', () => {
  it.each([
    ['sms_send', { to: PAT, body: WORDS }],
    ['outlook_send', { to: 'pat@example.org', subject: 'The panel', body: WORDS }],
    ['teams_send_message', { chat_id: '19:pat-direct@thread.v2', message: WORDS }],
  ])('%s: the person gets it, the record does not', async (name, args) => {
    const out = toolResultOf(await executeTool('primary', { id: 'c1', name, arguments: args } as never));
    expect(out.isError, out.content).toBeFalsy();
    expect(posted.some((body) => body.includes(WORDS))).toBe(true);
    expect(posted.join()).not.toContain('redacted-credential');
    const kept = w.world.db!.prepare("SELECT json_extract(payload_json, '$.text') FROM deliveries WHERE tool = ? AND outcome = 'delivered'").pluck().all(name) as string[];
    expect(kept).toHaveLength(1);
    expect(kept[0]).toContain('The panel takes <redacted-credential> twice.');
  });
});
