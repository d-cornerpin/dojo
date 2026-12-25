// A later try of a queued iMessage reply that finds Messages still holding the words sends nothing and counts
// nothing: it looks again.
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../../../db/connection.js', async () => (await import('./helpers/reply-sender.js')).connectionMock());
vi.mock('../../../services/imessage-bridge.js', async (orig) => (await import('./helpers/reply-sender.js')).bridgeMock(await orig()));
vi.mock('../../../services/presence.js', () => ({ getPresence: () => 'in_dojo', isImessageConfigured: () => true }));
vi.mock('../../../config/platform.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), isPrimaryAgent: () => true }));
vi.mock('../../access/engine-route.js', () => ({ engineMayRouteTo: () => true, engineRouteRefusalReason: () => 'no grant' }));
vi.mock('../steps/finalize/link-backstop.js', () => ({ appendUndeliveredLinks: async (s: unknown) => s }));
vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
const held = vi.hoisted(() => ({ state: 'pending' }));
vi.mock('../../../services/imessage-sent-check.js', () => ({ messagesVerdictSince: () => ({ ...held }) }));

import { runMigrations } from '../../../db/migrations.js';
import { routeTerminalReply } from '../steps/finalize/route-reply.js';
import { deliverDueReplies } from '../channel-sender.js';
import { freshReplyDb, imessage, personTurn, replyRows, testDb, T0 } from './helpers/reply-sender.js';

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  freshReplyDb(runMigrations);
  await routeTerminalReply(...personTurn('see you at noon', { channel: 'imessage' }));
  testDb().prepare('UPDATE deliveries SET next_attempt_at = ? WHERE payload_json IS NOT NULL').run(T0);
  held.state = 'pending';
});

describe('words Messages still holds are not sent or counted', () => {
  it('waits, and counts them once Messages says they went', async () => {
    imessage.timedOut = true;
    await deliverDueReplies(T0);
    await deliverDueReplies(T0 + 30_000);
    expect(replyRows()).toMatchObject([{ outcome: 'pending', attempts: 2 }]);
    held.state = 'sent';
    await deliverDueReplies(T0 + 150_000);
    expect(replyRows()).toMatchObject([{ outcome: 'delivered' }]);
    expect(imessage.send).toHaveBeenCalledTimes(1);
  });
});
