// A mail reply waiting to go is checked against the approved list of the mailbox that received the mail: a sender
// removed there gets nothing, however many other mailboxes still list them.
import { describe, it, expect, beforeEach, vi } from 'vitest';

const tool = vi.hoisted(() => ({ run: vi.fn(async () => ({ kind: 'applied' })) }));
vi.mock('../../../db/connection.js', async () => (await import('./helpers/reply-sender.js')).connectionMock());
vi.mock('../../tools/index.js', () => ({ executeTool: tool.run }));
vi.mock('../../access/engine-route.js', () => ({ engineMayRouteTo: () => true, engineRouteRefusalReason: () => 'no grant' }));
vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

import { runMigrations } from '../../../db/migrations.js';
import { queueReply } from '../deliveries.js';
import { deliverDueReplies } from '../channel-sender.js';
import { freshReplyDb, replyRows, testDb, AGENT } from './helpers/reply-sender.js';

const SENDER = 'person@example.com';
const approve = (account: string, list: string[]): void => {
  testDb().prepare('INSERT OR REPLACE INTO config (key, value) VALUES (?, ?)')
    .run(`gmail_approved_senders_${account}`, JSON.stringify(list.map((address) => ({ address, name: 'a person' }))));
};

beforeEach(() => {
  freshReplyDb(runMigrations);
  tool.run.mockClear();
  for (const [i, id] of ['a', 'b'].entries()) {
    testDb().prepare("INSERT INTO google_accounts (id, kind, position, email, enabled, connected) VALUES (?, 'agent', ?, ?, 1, 1)").run(id, i + 1, `${id}@example.com`);
    approve(id, [SENDER]);
  }
});

describe('a reply waiting to go reads its own mailbox\'s approved list', () => {
  it('removed from the receiving mailbox after it was queued, the reply does not go', async () => {
    queueReply({ agentId: AGENT, turnNumber: 1, root: null, text: 'the answer',
      address: { channel: 'email', to: SENDER, messageId: 'mail-1', service: 'gmail', account: 'a@example.com', fromOwner: false } });
    approve('a', []);
    await deliverDueReplies(Date.now());
    expect(tool.run).not.toHaveBeenCalled();
    expect(replyRows()).toMatchObject([{ outcome: 'failed' }]);
  });
});
