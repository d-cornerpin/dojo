// A file reply a crash left after its words went is checked against the send records like any other: with its receipt
// on record only the files go, with none the words go once and then the files.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

vi.mock('../../../db/connection.js', async () => (await import('./helpers/reply-sender.js')).connectionMock());
vi.mock('../../../services/imessage-bridge.js', async (orig) => (await import('./helpers/reply-sender.js')).bridgeMock(await orig()));
vi.mock('../../../services/presence.js', () => ({ getPresence: () => 'in_dojo', isImessageConfigured: () => true }));
vi.mock('../../../config/platform.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), isPrimaryAgent: () => true }));
vi.mock('../../access/engine-route.js', () => ({ engineMayRouteTo: () => true, engineRouteRefusalReason: () => 'no grant' }));
vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

import { runMigrations } from '../../../db/migrations.js';
import { deliverDueReplies } from '../channel-sender.js';
import { queuePendingAttachments } from '../../pending-attachments.js';
import { writeToolReceipt } from '../../../receipts/store.js';
import { asTurn } from '../../turn-context.js';
import { freshReplyDb, imessage, replyRows, testDb, AGENT, PERSON, T0 } from './helpers/reply-sender.js';
import { imessageTurn } from './helpers/imessage-turn.js';

const plan = path.join(fs.mkdtempSync(path.join(process.env.DOJO_TEST_HOME_ROOT || os.tmpdir(), 'dojo-test-files-')), 'plan.pdf');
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
  const turn = imessageTurn();
  queuePendingAttachments(AGENT, [{ fileId: 'f1', filename: 'plan.pdf', mimeType: 'application/pdf', size: 12, path: plan, category: 'pdf' }]);
  await turn.say('Here is the floor plan.');
  await turn.finalize();
  // The crash: one try was started (its lease taken) and never ended; the lease has now run out.
  testDb().prepare('UPDATE deliveries SET attempts = 1, next_attempt_at = ? WHERE payload_json IS NOT NULL').run(T0);
});

describe('a file reply on record sends only its files after a restart', () => {
  it('with its receipt on record the words go no more, only the file', async () => {
    receiptOf('Here is the floor plan.');
    await deliverDueReplies(T0);
    expect(imessage.send).not.toHaveBeenCalled();
    expect(imessage.sent).toEqual([`file ${plan}`]);
    expect(replyRows()).toMatchObject([{ outcome: 'delivered', attempts: 2 }]);
  });

  it('with no receipt it goes whole: the words once, then the file', async () => {
    await deliverDueReplies(T0);
    expect(imessage.sent).toEqual(['Here is the floor plan.', `file ${plan}`]);
    expect(replyRows()).toMatchObject([{ outcome: 'delivered', attempts: 2 }]);
  });
});
