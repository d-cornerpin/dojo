// Saving an edited summary answers the detail the panel draws from, remakes its vector from the new words, and
// keeps the words from the older-notes rebuild.

import { describe, it, expect, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = vi.hoisted(() => ({ current: null as Database.Database | null }));
const refreshed = vi.hoisted(() => [] as unknown[][]);
vi.mock('../../../db/connection.js', () => ({
  getDb: () => mockDb.current!, getDbPath: () => ':memory:', closeDb: () => {},
}));
vi.mock('../../ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../../memory/embeddings.js', () => ({
  queueEmbedding: () => {},
  refreshEmbedding: (...args: unknown[]) => { refreshed.push(args); },
  getEmbeddingStatus: () => ({ embedded: 0 }),
}));

import { runMigrations } from '../../../db/migrations.js';
import { insertMessage } from '../../../memory/message-store.js';
import { createLeafSummary, getSummary } from '../../../memory/dag.js';
import { memoryRouter } from '../memory.js';

const AGENT = 'agent-edit-page';

describe('saving an edited summary', () => {
  it('answers the summary with its links and renews its search copy', async () => {
    mockDb.current = new Database(':memory:');
    runMigrations();
    mockDb.current.prepare("INSERT INTO agents (id, name, status, config) VALUES (?, 'Edit Desk', 'idle', '{}')").run(AGENT);
    const source = insertMessage({ agentId: AGENT, role: 'user', lane: 'owner', content: 'The meeting is on Monday.' }).id;
    const id = createLeafSummary(AGENT, 'Meeting on Monday.', 4, [source], '2026-01-05 10:00:00', '2026-01-05 11:00:00').id;

    const res = await memoryRouter.request(`/${AGENT}/summary/${id}`, {
      method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ content: 'Meeting on Tuesday.' }),
    });

    expect(((await res.json()) as { data: unknown }).data).toMatchObject({
      content: 'Meeting on Tuesday.', parentIds: [], childIds: [], sourceMessageIds: [source],
    });
    expect(refreshed).toEqual([['summary', id, AGENT, 'Meeting on Tuesday.']]);
  });

  it('takes the note above it out of the older-notes rebuild, which would write the old words again', async () => {
    mockDb.current = new Database(':memory:');
    runMigrations();
    mockDb.current.prepare("INSERT INTO agents (id, name, status, config) VALUES (?, 'Edit Desk', 'idle', '{}')").run(AGENT);
    const source = insertMessage({ agentId: AGENT, role: 'user', lane: 'owner', content: 'The meeting is on Monday.' }).id;
    const leaf = createLeafSummary(AGENT, 'Meeting on Monday.', 4, [source], '2026-01-05 10:00:00', '2026-01-05 11:00:00').id;
    mockDb.current.prepare(`INSERT INTO summaries (id, agent_id, depth, kind, content, token_count, earliest_at, latest_at, descendant_count, rebuild_state)
      VALUES ('joined', ?, 1, 'condensed', 'Meeting on Monday.', 4, '2026-01-05 10:00:00', '2026-01-05 11:00:00', 1, 'legacy_mixed_rebuild')`).run(AGENT);
    mockDb.current.prepare("INSERT INTO summary_parents (summary_id, parent_id) VALUES ('joined', ?)").run(leaf);

    await memoryRouter.request(`/${AGENT}/summary/${leaf}`, {
      method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ content: 'Meeting on Tuesday.' }),
    });

    expect(getSummary('joined')!.rebuildState).toBe('legacy_mixed');
  });
});
