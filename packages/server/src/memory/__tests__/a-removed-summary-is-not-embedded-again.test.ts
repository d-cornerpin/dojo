// A summary the owner removed keeps its row with the placeholder text; the backfill never embeds that text,
// so the placeholder cannot come back in recall as a summary.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => {
    if (!mockDb.current) throw new Error('test DB not initialized');
    return mockDb.current;
  },
  getDbPath: () => ':memory:',
}));
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {} }));

const embedded = vi.hoisted(() => [] as string[]);
vi.mock('../embeddings.js', () => ({
  queueEmbedding: () => { /* not exercised */ },
  storeEmbedding: async (sourceType: string, sourceId: string) => { embedded.push(`${sourceType}:${sourceId}`); },
}));

import { runMigrations } from '../../db/migrations.js';
import { purgeSummary } from '../dag.js';
import { runBackfill } from '../backfill.js';

const AGENT = 'agent-removed-summary';

beforeEach(() => {
  embedded.length = 0;
  mockDb.current = new Database(':memory:');
  runMigrations();
  mockDb.current.prepare("INSERT INTO agents (id, name, status, config) VALUES (?, 'Ledger Desk', 'idle', '{}')").run(AGENT);
  for (const id of ['sum-removed', 'sum-ordinary']) {
    mockDb.current.prepare(`INSERT INTO summaries (id, agent_id, depth, kind, content, token_count, earliest_at, latest_at)
                            VALUES (?, ?, 1, 'condensed', 'A long recap of the ledger conversation.', 10, datetime('now'), datetime('now'))`).run(id, AGENT);
  }
});
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

describe('the backfill after the owner removed a summary', () => {
  it('does not embed the removed summary again', async () => {
    purgeSummary('sum-removed');
    await runBackfill();
    expect(embedded).not.toContain('summary:sum-removed');
  });

  it('still embeds an ordinary summary', async () => {
    purgeSummary('sum-removed');
    await runBackfill();
    expect(embedded).toContain('summary:sum-ordinary');
  });
});
