// A mail can be taken by the provider and its answer lost: a later try of a queued mail reply looks in the thread's
// sent mail first, and waits when that cannot be read.
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../../../db/connection.js', async () => (await import('./helpers/reply-sender.js')).connectionMock());
vi.mock('../../access/engine-route.js', () => ({ engineMayRouteTo: () => true, engineRouteRefusalReason: () => 'no grant' }));
vi.mock('../channel-auth.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), mayAnswer: () => true }));
vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
const send = vi.hoisted(() => vi.fn(async () => ({ kind: 'failed', result: { content: 'Error: timed out' } })));
vi.mock('../../tools/index.js', () => ({ executeTool: send }));
const gmail = vi.hoisted(() => ({ ok: true, sent: [] as Array<{ labelIds: string[]; internalDate: string; snippet: string }> }));
vi.mock('../../../google/accounts.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), resolveGoogleAccountForTool: () => ({ account: { id: 'g1' } }) }));
vi.mock('../../../google/client.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  googleRead: async (url: string) => (gmail.ok
    ? { ok: true, data: url.includes('/threads/') ? { messages: gmail.sent } : { threadId: 't1' } }
    : { ok: false, data: null, error: 'offline' }),
}));

import { runMigrations } from '../../../db/migrations.js';
import { queueReply } from '../deliveries.js';
import { deliverDueReplies } from '../channel-sender.js';
import { freshReplyDb, replyRows, testDb, AGENT, T0 } from './helpers/reply-sender.js';

const WORDS = 'Yes, Saturday at three works for us.';
const inSent = (snippet: string) => ({ labelIds: ['SENT'], internalDate: String(Date.now() + 1000), snippet });

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  freshReplyDb(runMigrations);
  send.mockClear();
  gmail.ok = true;
  gmail.sent = [];
  queueReply({ agentId: AGENT, turnNumber: 1, root: null, text: WORDS,
    address: { channel: 'email', to: 'kim@example.com', messageId: 'm1', service: 'gmail', account: null, fromOwner: false } });
  testDb().prepare('UPDATE deliveries SET next_attempt_at = ? WHERE payload_json IS NOT NULL').run(T0);
  await deliverDueReplies(T0);
});

describe('a mail reply is looked up in Sent before it goes again', () => {
  it('is delivered, and not sent again, when the thread already holds it', async () => {
    gmail.sent = [inSent('Yes, Saturday at three works for us.')];
    await deliverDueReplies(T0 + 30_000);
    expect(replyRows()).toMatchObject([{ outcome: 'delivered' }]);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('is sent again when the thread holds only other words', async () => {
    gmail.sent = [inSent('I will check and tell you.')];
    await deliverDueReplies(T0 + 30_000);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('waits, and sends nothing, when Sent cannot be read', async () => {
    gmail.ok = false;
    await deliverDueReplies(T0 + 30_000);
    expect(replyRows()).toMatchObject([{ outcome: 'pending', attempts: 2 }]);
    expect(send).toHaveBeenCalledTimes(1);
  });
});
