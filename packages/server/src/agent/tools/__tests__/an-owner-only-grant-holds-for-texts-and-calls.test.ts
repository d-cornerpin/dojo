// An agent whose text and call grants are "the owner only" reaches the owner and nobody else on the approved lists.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import * as w from '../../../services/__tests__/mail-world.js';

vi.mock('../../../db/connection.js', async () => (await import('../../../services/__tests__/mail-world.js')).dbModule());
vi.mock('../../../gateway/ws.js', async () => (await import('../../../services/__tests__/mail-world.js')).wsModule());
vi.mock('../../../services/tunnel.js', () => ({ outsideBase: () => 'https://box.example.test', getTunnelStatus: () => ({ mode: 'named', status: 'running', url: null }) }));

import '../../../db/migrations.js';
import { commsHandlers } from '../cat/comms.js';
import { getAccessGrants } from '../../access/read.js';
import { setTwilioCredentials, updateTwilioSettings, upsertTwilioNumber } from '../../../twilio/auth.js';

const OWNER = '+12025550199';
const PAT = '+12025550121';
const posted: string[] = [];

beforeEach(async () => {
  await w.freshWorld();
  posted.length = 0;
  setTwilioCredentials('AC1', 'token');
  updateTwilioSettings({ enabled: true, smsEnabled: true, voiceEnabled: true });
  upsertTwilioNumber('+12025550119', { isDefault: true, smsEnabled: true });
  const set = (key: string, list: unknown[]): void => { w.world.db!.prepare('INSERT OR REPLACE INTO config (key, value) VALUES (?, ?)').run(key, JSON.stringify(list)); };
  set('imessage_approved_senders', [{ address: OWNER, name: 'Householder', is_primary: true }]);
  for (const key of ['twilio_sms_approved_senders', 'twilio_voice_approved_callers']) set(key, [{ address: PAT, name: 'Pat' }]);
  const g = getAccessGrants('primary');
  w.world.db!.prepare('UPDATE agents SET permissions = ? WHERE id = ?')
    .run(JSON.stringify({ grants: { ...g, channels: { ...g.channels, master: true, sms: 'owner', voice: 'owner' } } }), 'primary');
  vi.stubGlobal('fetch', vi.fn(async (_url: unknown, init?: { body?: unknown }) => {
    posted.push(String(init?.body));
    return new Response(JSON.stringify({ sid: 'SM1' }), { status: 201 });
  }));
});

const use = (tool: 'sms_send' | 'voice_call', to: string) =>
  commsHandlers[tool]!({ agentId: 'primary', args: { to, body: 'The roof quote is fine.' }, callId: 'c1' } as never);

describe('an owner-only grant', () => {
  it.each(['sms_send', 'voice_call'] as const)('%s to anybody else on the approved list is refused before Twilio is asked', async (tool) => {
    const out = await use(tool, PAT);
    expect(out.isError).toBe(true);
    expect(out.content).toContain('may only');
    expect(posted).toEqual([]);
  });

  it.each(['sms_send', 'voice_call'] as const)('%s to the owner\'s own number goes', async (tool) => {
    const out = await use(tool, OWNER);
    expect(out.isError, out.content).toBe(false);
    expect(posted).toHaveLength(1);
  });
});
