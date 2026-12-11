// A queued reply that a crash left in the middle of a try is checked against the send records before it is tried
// again: with its receipt on record it is marked delivered and not sent; with none, or only another message's, it goes.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

vi.mock('../../../db/connection.js', async () => (await import('./helpers/reply-sender.js')).connectionMock());
vi.mock('../../../services/imessage-bridge.js', async (orig) => (await import('./helpers/reply-sender.js')).bridgeMock(await orig()));
vi.mock('../../../services/presence.js', () => ({ getPresence: () => 'in_dojo', isImessageConfigured: () => true }));
vi.mock('../../../config/platform.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), isPrimaryAgent: () => true }));
vi.mock('../../access/engine-route.js', () => ({ engineMayRouteTo: () => true, engineRouteRefusalReason: () => 'no grant' }));
vi.mock('../steps/finalize/link-backstop.js', () => ({ appendUndeliveredLinks: async (s: unknown) => s }));
vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

import { runMigrations } from '../../../db/migrations.js';
import { routeTerminalReply } from '../steps/finalize/route-reply.js';
import { deliverDueReplies } from '../channel-sender.js';
import { queuePendingAttachments } from '../../pending-attachments.js';
import { writeToolReceipt } from '../../../receipts/store.js';
import { asTurn } from '../../turn-context.js';
import { freshReplyDb, imessage, personTurn, replyRows, testDb, AGENT, PERSON, T0 } from './helpers/reply-sender.js';
import { imessageTurn } from './helpers/imessage-turn.js';

const plan = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'dojo-test-files-')), 'plan.pdf');
fs.writeFileSync(plan, 'a floor plan');

/** The receipt a try wrote before the process died: these words, to the person, in the reply's own turn and request. */
function receiptOf(sentText: string): void {
  const row = testDb().prepare('SELECT turn_number, root_kind, root_id FROM deliveries WHERE payload_json IS NOT NULL')
    .get() as { turn_number: number | null; root_kind: 'ask'; root_id: string };
  asTurn(AGENT, { turnNumber: row.turn_number, root: { kind: row.root_kind, id: row.root_id, sourceMessageId: null }, convKey: null },
    () => writeToolReceipt({ agentId: AGENT, tool: 'imessage_send', tier: 3, verified: false, basis: 'exit-code', recipient: PERSON, sentText, skipAudit: true }));
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  freshReplyDb(runMigrations);
  await routeTerminalReply(...personTurn('see you at noon', { channel: 'imessage' }));
  // The crash: one try was started (its lease taken) and never ended; the lease has now run out.
  testDb().prepare('UPDATE deliveries SET attempts = 1, next_attempt_at = ? WHERE payload_json IS NOT NULL').run(T0);
});

describe('a queued reply on record is not sent again after a restart', () => {
  it('with its receipt on record it is marked delivered and nothing is sent', async () => {
    receiptOf('see you at noon');
    await deliverDueReplies(T0);
    expect(imessage.send).not.toHaveBeenCalled();
    expect(replyRows()).toMatchObject([{ outcome: 'delivered' }]);
  });

  it('with no receipt it is sent', async () => {
    await deliverDueReplies(T0);
    expect(imessage.send).toHaveBeenCalledTimes(1);
    expect(imessage.send).toHaveBeenLastCalledWith(PERSON, 'see you at noon');
    expect(replyRows()).toMatchObject([{ outcome: 'delivered', attempts: 2 }]);
  });

  it('the receipt of another message of the same request, such as its start line, does not stand for the reply', async () => {
    receiptOf('On it, one moment.');
    await deliverDueReplies(T0);
    expect(imessage.send).toHaveBeenCalledTimes(1);
    expect(replyRows()).toMatchObject([{ outcome: 'delivered' }]);
  });

  it('with a file to send it goes again whole: the receipt on record proves the words only', async () => {
    freshReplyDb(runMigrations);
    const turn = imessageTurn();
    queuePendingAttachments(AGENT, [{ fileId: 'f1', filename: 'plan.pdf', mimeType: 'application/pdf', size: 12, path: plan, category: 'pdf' }]);
    await turn.say('Here is the floor plan.');
    await turn.finalize();
    testDb().prepare('UPDATE deliveries SET attempts = 1, next_attempt_at = ? WHERE payload_json IS NOT NULL').run(Date.now());
    receiptOf('Here is the floor plan.');
    await deliverDueReplies(Date.now());
    expect(imessage.sendFile).toHaveBeenCalledWith(PERSON, plan);
    expect(replyRows()).toMatchObject([{ outcome: 'delivered' }]);
  });
});
