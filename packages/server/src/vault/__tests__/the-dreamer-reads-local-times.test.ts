// The Dreamer writes the day of what it reads into memories: an evening talk is shown to it with its local day and offset,
// in the range of the archive, in a summary and on each message.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = vi.hoisted(() => ({ current: null as Database.Database | null }));
vi.mock('../../db/connection.js', () => ({ getDb: () => mockDb.current, getDbPath: () => ':memory:' }));

import { runMigrations } from '../../db/migrations.js';
import { archiveConversation, getUnprocessedConversationMeta, openUnprocessed } from '../archive-store.js';
import { insertMessage } from '../../memory/message-store.js';
import { batchArchives } from '../dream-batches.js';

const EVENING = '2026-11-18 02:30:00';   // 9:30 in the evening of the 17th in New York

beforeEach(() => {
  vi.stubEnv('TZ', 'America/New_York');
  const db = mockDb.current = new Database(':memory:');
  runMigrations(db);
  db.prepare("INSERT INTO agents (id, name, status, config) VALUES ('primary', 'Main', 'idle', '{}')").run();
  const said = ['The dentist moved us to Friday.', 'Remember that the lamp goes back to the shop.'].map((content, i) => ({ id: `m-${i}`, role: 'user', content, createdAt: EVENING }));
  archiveConversation({ agentId: 'primary', messages: said, messageCount: 2, tokenCount: 20, earliestAt: EVENING, latestAt: EVENING });
  for (const m of said) insertMessage({ id: m.id, agentId: 'primary', role: 'user', content: m.content });
  db.prepare("INSERT INTO summaries (id, agent_id, depth, kind, content, token_count, earliest_at, latest_at) VALUES ('leaf', 'primary', 0, 'leaf', 'The dentist.', 5, ?, ?)").run(EVENING, EVENING);
  db.prepare("INSERT INTO summary_messages (summary_id, message_id) VALUES ('leaf', 'm-0')").run();
});
afterEach(() => { vi.unstubAllEnvs(); mockDb.current?.close(); mockDb.current = null; });

it('shows every time of an evening talk as its local day', () => {
  const [{ text }] = batchArchives(openUnprocessed(getUnprocessedConversationMeta().map((m) => m.id)), 200_000);
  expect(text).toContain('the lamp goes back');
  expect(text).not.toContain('2026-11-18');
  expect(text.match(/Nov 17, 2026, 09:30\sPM UTC-05:00/g), 'two in the range, two in the summary, one on the message').toHaveLength(5);
});
