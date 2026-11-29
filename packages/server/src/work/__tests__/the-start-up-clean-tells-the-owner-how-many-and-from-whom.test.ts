// When the Dojo starts and drops old unanswered messages, the owner gets one card saying how many and from whom.
// A start that drops nothing makes no card.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';
import { randomUUID } from 'node:crypto';

const mockDb: { current: Database.Database | null } = { current: null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
  closeDb: vi.fn(),
  getDbPath: () => ':memory:',
}));
vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn() }));

import { runMigrations } from '../../db/migrations.js';
import { askIdForMessage } from '../store.js';
import { sweepBootStaleness } from '../work-reaper.js';
import { insertMessage } from '../../memory/message-store.js';
import { servedOwnerNotices } from '../../healer/owner-notice-kinds.js';
import { agentRequests } from '../../agent/v2/owed.js';

const AGENT = randomUUID();
const db = (): Database.Database => mockDb.current!;
const bootCards = (): number =>
  (db().prepare("SELECT COUNT(*) AS n FROM healer_state WHERE scope = 'owner_told' AND key LIKE 'bootdropped:%'").get() as { n: number }).n;

/** `count` messages from `phone` (sent as `senderId`), each an hour old and unanswered. */
function oldMessagesFrom(phone: string, count: number, senderId = phone): void {
  db().prepare("INSERT OR IGNORE INTO conversations (id, agent_id, channel, counterparty_id) VALUES (?, ?, 'imessage', ?)").run(`conv-${phone}`, AGENT, phone);
  for (let i = 0; i < count; i++) {
    const id = `m-${phone}-${i}`;
    insertMessage({
      id, agentId: AGENT, role: 'user', content: `Question ${i}`, lane: 'owner', channel: 'imessage', senderId,
      authorized: true, conversationId: `conv-${phone}`,
      inboundMeta: JSON.stringify({ channel: 'imessage', relation: 'known_contact', sender: phone, authorized: true }),
    } as never);
    db().prepare('UPDATE work SET opened_at = ? WHERE id = ?').run(Date.now() - 3_600_000, askIdForMessage(id));
  }
}

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  db().prepare("INSERT INTO agents (id, name, status, session_started_at) VALUES (?, 'Agent', 'idle', '1970-01-01')").run(AGENT);
});
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

describe('the start-up clean tells the owner how many and from whom', () => {
  it('seven dropped from two senders make one card with each count, shown once', () => {
    oldMessagesFrom('+13035550111', 3);
    oldMessagesFrom('+12025550100', 4);
    sweepBootStaleness();
    expect(servedOwnerNotices().map((c) => c.words)).toEqual([
      'When the Dojo started it dropped 7 old unanswered messages (more than 30 minutes old): '
        + '4 from +12025550100, 3 from +13035550111. Nothing was sent to anyone about them.',
    ]);
    expect(servedOwnerNotices()).toEqual([]);
  });

  it('the owner\'s own messages read "from the owner", on his iMessage conversation too', () => {
    oldMessagesFrom('+12025550199', 7, 'owner');
    sweepBootStaleness();
    expect(servedOwnerNotices()[0]?.words).toContain(': 7 from the owner.');
  });

  it('past five senders the card names the five largest and counts the rest', () => {
    for (let k = 1; k <= 7; k++) oldMessagesFrom(`+1202555010${k}`, k);
    sweepBootStaleness();
    expect(servedOwnerNotices()[0]?.words).toContain(
      ': 7 from +12025550107, 6 from +12025550106, 5 from +12025550105, 4 from +12025550104, 3 from +12025550103, and 2 more senders.');
  });

  it('old requests between agents are closed without a card; only the people\'s messages are counted; a fresh request is kept', () => {
    db().prepare("INSERT INTO agents (id, name, status, session_started_at) VALUES ('asker', 'Planner', 'idle', '1970-01-01'), ('gone', 'Old helper', 'terminated', '1970-01-01')").run();
    oldMessagesFrom('+12025550100', 7);
    const requests: Array<[string, string, number]> = [['req-old', 'asker', 40], ['req-month', 'asker', 45 * 24 * 60], ['req-gone', 'gone', 90 * 24 * 60], ['req-new', 'asker', 10]];
    for (const [id, from, minutes] of requests) {
      insertMessage({ id, agentId: AGENT, role: 'user', lane: 'a2a', sourceAgentId: from, a2aThreadId: `thread-${id}`,
        a2aIntent: 'QUESTION', a2aRequiresResponse: true, content: `[A2A:QUESTION thread:${id} from:Planner] the figure?` } as never);
      db().prepare('UPDATE messages SET created_at = ? WHERE id = ?').run(Date.now() - minutes * 60_000, id);
    }
    sweepBootStaleness();
    expect(servedOwnerNotices().map((c) => c.words)).toEqual([
      'When the Dojo started it dropped 7 old unanswered messages (more than 30 minutes old): 7 from +12025550100. Nothing was sent to anyone about them.',
    ]);
    const swept = db().prepare("SELECT id FROM messages WHERE lane = 'a2a' AND swept_at IS NOT NULL ORDER BY id").all() as Array<{ id: string }>;
    expect(swept.map((r) => r.id)).toEqual(['req-gone', 'req-month', 'req-old']);
    expect(agentRequests(AGENT).map((r) => r.messageId)).toEqual(['req-new']);
  });

  it('a start that drops nothing makes no card', () => {
    oldMessagesFrom('+12025550100', 7);
    sweepBootStaleness();
    sweepBootStaleness();
    expect(bootCards()).toBe(1);
    oldMessagesFrom('+13035550111', 2);
    sweepBootStaleness();
    expect(bootCards()).toBe(1);
  });
});
