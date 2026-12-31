// A "not yet condensed" note holds only counts and tool names, so the Dreamer reads the messages under it.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
  getDbPath: () => ':memory:',
}));

import { runMigrations } from '../../db/migrations.js';
import { insertMessage } from '../../memory/message-store.js';
import { UNCONDENSED_KIND } from '../../memory/uncondensed-head.js';
import { archiveAgentConversation } from '../archive.js';
import { getUnprocessedConversationMeta, openUnprocessed } from '../archive-store.js';
import { batchArchives } from '../dream-batches.js';

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations(mockDb.current);
  for (const id of ['primary', 'dreamer']) {
    mockDb.current.prepare("INSERT INTO agents (id, name, status, config) VALUES (?, ?, 'idle', '{}')").run(id, id);
  }
});
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

const SAID = 'The dentist appointment moved to Thursday at three.';

describe('the nightly review reads the messages under a placeholder note', () => {
  it('gets what was said, not the note', () => {
    const id = insertMessage({ agentId: 'primary', role: 'user', content: SAID }).id;
    mockDb.current!.prepare(`INSERT INTO summaries (id, agent_id, depth, kind, content, token_count, earliest_at, latest_at)
      VALUES ('note', 'primary', 0, ?, 'NOT YET CONDENSED: 1 message', 9, '2026-11-17 09:00:00', '2026-11-17 09:00:00')`).run(UNCONDENSED_KIND);
    mockDb.current!.prepare("INSERT INTO summary_messages (summary_id, message_id) VALUES ('note', ?)").run(id);
    archiveAgentConversation('primary', true);

    const text = batchArchives(openUnprocessed(getUnprocessedConversationMeta().map((m) => m.id)), 200_000).map((b) => b.text).join('\n');
    expect(text).toContain(SAID);
    expect(text).not.toContain('NOT YET CONDENSED');
  });
});
