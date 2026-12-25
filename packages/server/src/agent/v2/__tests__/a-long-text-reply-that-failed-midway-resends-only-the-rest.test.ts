// A long text reply that failed midway resends only the rest: the row's own payload records the part the next try
// starts from, so the person never gets part 1 twice. Twilio is faked at `sendSms` + `getDefaultFromNumber`.
import { describe, it, expect, beforeEach, vi } from 'vitest';

const sms = vi.hoisted(() => ({ send: vi.fn() }));
vi.mock('../../../db/connection.js', async () => (await import('./helpers/reply-sender.js')).connectionMock());
vi.mock('../../../services/imessage-bridge.js', async (orig) => (await import('./helpers/reply-sender.js')).bridgeMock(await orig()));
vi.mock('../../../services/presence.js', () => ({ getPresence: () => 'in_dojo', isImessageConfigured: () => true }));
vi.mock('../../../config/platform.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), isPrimaryAgent: () => true }));
vi.mock('../../access/engine-route.js', () => ({ engineMayRouteTo: () => true, engineRouteRefusalReason: () => 'no grant' }));
vi.mock('../steps/finalize/link-backstop.js', () => ({ appendUndeliveredLinks: async (s: unknown) => s }));
vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../../twilio/client.js', () => ({ sendSms: (...a: unknown[]) => sms.send(...a) }));
vi.mock('../../../twilio/auth.js', () => ({ getDefaultFromNumber: () => '+12025550116', isSmsEnabled: () => true }));

import { runMigrations } from '../../../db/migrations.js';
import { routeTerminalReply } from '../steps/finalize/route-reply.js';
import { deliverDueReplies } from '../channel-sender.js';
import { freshReplyDb, personTurn, replyRows, testDb, PERSON, T0 } from './helpers/reply-sender.js';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  freshReplyDb(runMigrations);
  testDb().prepare('INSERT OR REPLACE INTO config (key, value) VALUES (?, ?)').run('twilio_sms_approved_senders', JSON.stringify([{ address: PERSON, name: 'a person' }]));
  sms.send.mockReset();
});

describe('a long text reply that failed midway resends only the rest', () => {
  it('a text that failed at part 2 of 3 is sent again from part 2, not part 1', async () => {
    await routeTerminalReply(...personTurn('the answer goes on and on. '.repeat(80), { channel: 'sms' }, 1, { smsFromNumber: PERSON }));
    sms.send.mockResolvedValueOnce({ ok: false, error: 'part 2 of 3 failed: busy', status: 500, nextPart: 1 });
    await deliverDueReplies(T0);
    expect(sms.send).toHaveBeenCalledTimes(1);
    expect(replyRows()).toMatchObject([{ outcome: 'pending' }]);
    sms.send.mockResolvedValue({ ok: true, data: { sid: 'SM1' } });
    await deliverDueReplies(T0 + 30_000);
    expect(sms.send).toHaveBeenCalledTimes(2);
    expect(sms.send.mock.calls[1][4]).toBe(1);
    expect(replyRows()).toMatchObject([{ outcome: 'delivered', attempts: 2 }]);
  });

  it('a text that failed with no next part is sent again from the start', async () => {
    await routeTerminalReply(...personTurn('a short answer', { channel: 'sms' }, 1, { smsFromNumber: PERSON }));
    sms.send.mockResolvedValueOnce({ ok: false, error: 'Twilio 21211: invalid To number' });
    await deliverDueReplies(T0);
    expect(replyRows()).toMatchObject([{ outcome: 'pending' }]);
    sms.send.mockResolvedValue({ ok: true, data: { sid: 'SM2' } });
    await deliverDueReplies(T0 + 30_000);
    expect(sms.send).toHaveBeenCalledTimes(2);
    expect(sms.send.mock.calls[1][4]).toBe(0);
    expect(replyRows()).toMatchObject([{ outcome: 'delivered', attempts: 2 }]);
  });
});
