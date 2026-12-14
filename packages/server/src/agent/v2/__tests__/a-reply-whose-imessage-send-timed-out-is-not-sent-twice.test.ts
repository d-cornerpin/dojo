// A queued reply whose iMessage send timed out is asked whether Messages holds its words before they are sent
// again: with them, the row is delivered and nothing goes twice; without them, or after a plain failure, they go.
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../../../db/connection.js', async () => (await import('./helpers/reply-sender.js')).connectionMock());
vi.mock('../../../services/imessage-bridge.js', async (orig) => (await import('./helpers/reply-sender.js')).bridgeMock(await orig()));
vi.mock('../../../services/presence.js', () => ({ getPresence: () => 'in_dojo', isImessageConfigured: () => true }));
vi.mock('../../../config/platform.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), isPrimaryAgent: () => true }));
vi.mock('../../access/engine-route.js', () => ({ engineMayRouteTo: () => true, engineRouteRefusalReason: () => 'no grant' }));
vi.mock('../steps/finalize/link-backstop.js', () => ({ appendUndeliveredLinks: async (s: unknown) => s }));
vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../../services/imessage-sent-check.js', () => ({ textInMessagesSince: vi.fn((): boolean => false) }));

import { runMigrations } from '../../../db/migrations.js';
import { routeTerminalReply } from '../steps/finalize/route-reply.js';
import { deliverDueReplies } from '../channel-sender.js';
import { textInMessagesSince } from '../../../services/imessage-sent-check.js';
import { freshReplyDb, imessage, personTurn, replyRows, testDb, PERSON, T0 } from './helpers/reply-sender.js';

const lookup = vi.mocked(textInMessagesSince);

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  freshReplyDb(runMigrations);
  await routeTerminalReply(...personTurn('see you at noon', { channel: 'imessage' }));
  testDb().prepare('UPDATE deliveries SET next_attempt_at = ? WHERE payload_json IS NOT NULL').run(T0);
  lookup.mockReset();
  lookup.mockReturnValue(false);
});

describe('a reply whose iMessage send timed out is not sent twice', () => {
  it('is delivered from Messages, and not sent again, when the timed-out words are there', async () => {
    imessage.timedOut = true;
    await deliverDueReplies(T0);
    expect(replyRows()).toMatchObject([{ outcome: 'pending', next_attempt_at: T0 + 30_000 }]);
    lookup.mockReturnValue(true);
    await deliverDueReplies(T0 + 30_000);
    expect(replyRows()).toMatchObject([{ outcome: 'delivered' }]);
    expect(imessage.send).toHaveBeenCalledTimes(1);
    const receipts = testDb().prepare("SELECT sent_text, basis, recipient FROM tool_receipts WHERE tool = 'imessage_send'").all();
    expect(receipts).toEqual([{ sent_text: 'see you at noon', basis: 'refetch', recipient: PERSON }]);
  });

  it('is looked up when the timed-out words sit in a detail that carries the door crossing too', async () => {
    imessage.timedOut = true;
    await deliverDueReplies(T0);
    testDb().prepare(
      "UPDATE deliveries SET detail = 'the iMessage helper timed out; the text was not sent again (it may already have gone); the iMessage helper timed out; the text may already have gone' WHERE payload_json IS NOT NULL",
    ).run();
    await deliverDueReplies(T0 + 30_000);
    expect(lookup).toHaveBeenCalledTimes(1);
  });

  it('is sent again when Messages does not hold the words', async () => {
    imessage.timedOut = true;
    await deliverDueReplies(T0);
    await deliverDueReplies(T0 + 30_000);
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(imessage.send).toHaveBeenCalledTimes(2);
    expect(imessage.send).toHaveBeenLastCalledWith(PERSON, 'see you at noon');
    expect(replyRows()).toMatchObject([{ outcome: 'delivered' }]);
  });

  it('is not looked up when the first try failed plainly', async () => {
    imessage.send.mockResolvedValueOnce(false);
    await deliverDueReplies(T0);
    await deliverDueReplies(T0 + 30_000);
    expect(lookup).not.toHaveBeenCalled();
    expect(imessage.send).toHaveBeenCalledTimes(2);
    expect(replyRows()).toMatchObject([{ outcome: 'delivered' }]);
  });
});
