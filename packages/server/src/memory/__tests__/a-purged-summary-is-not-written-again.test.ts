// A summary the owner deletes in a forensic purge keeps its message links: the summary pass treats every message
// that is in no summary as still owed a summary, so a purge that drops the row makes the deleted words come back.
// The purge must instead keep the row (with the removed-by-the-owner text) and its links, so its messages stay
// summarised and no later pass writes the same summary again.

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
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../embeddings.js', () => ({
  generateEmbedding: async () => new Float32Array([1, 0, 0, 0]),
  queueEmbedding: () => { /* not exercised */ },
  storeEmbedding: async () => { /* not exercised */ },
  refreshEmbedding: () => { /* not exercised */ },
  getEmbeddingStatus: () => ({}),
}));
const writer = vi.hoisted(() => ({ calls: 0 }));
vi.mock('../summarize.js', () => ({
  generateSummary: async () => { writer.calls++; return { ok: true, text: 'A model summary of those rows.', tokenCount: 7 }; },
}));

import { runMigrations } from '../../db/migrations.js';
import { insertMessage } from '../message-store.js';
import { memoryRouter } from '../../gateway/routes/memory.js';
import { createLeafSummary } from '../dag.js';
import { getUnsummarisedRows } from '../store.js';
import { runLeafCompaction } from '../compaction.js';
import { __resetSummaryWriterHealthForTests } from '../writer.js';
import { replacePlaceholdersInBackground } from '../out-of-view.js';
import { rebuildLegacyMixedNotes } from '../legacy-notes-rebuild.js';

const AGENT = 'agent-purge-desk';
const MODEL = 'model-purge-desk';
const PURGED_TEXT = '[removed by the owner]';
const db = (): Database.Database => mockDb.current!;

function call(method: string, path: string, body: unknown): Promise<Response> {
  return memoryRouter.request(path, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }) as Promise<Response>;
}

/** A leaf summary over the FIRST FOUR stored messages, plus one hand-inserted embeddings row for it. */
function seed(): { summaryId: string; messageIds: string[] } {
  const messageIds = (db().prepare('SELECT id FROM messages WHERE agent_id = ? ORDER BY seq LIMIT 4')
    .all(AGENT) as Array<{ id: string }>).map((r) => r.id);
  expect(messageIds).toHaveLength(4);
  const summary = createLeafSummary(AGENT, 'The ledger code is 4471.', 7, messageIds, '2026-12-01 00:00:00', '2026-12-01 00:00:01');
  db().prepare('INSERT INTO embeddings (id, source_type, source_id, embedding, dimensions) VALUES (?, ?, ?, ?, ?)')
    .run(`emb_${summary.id}`, 'summary', summary.id, Buffer.from(new Float32Array([0.25, -0.5, 0.75, 1]).buffer), 4);
  return { summaryId: summary.id, messageIds };
}

const purge = (summaryId: string): Promise<Response> =>
  call('POST', '/forensic-purge', { q: '4471', items: [{ kind: 'summary', id: summaryId }] });
const del = (summaryId: string): Promise<Response> => call('DELETE', `/${AGENT}/summary/${summaryId}`, {});

beforeEach(() => {
  writer.calls = 0;
  __resetSummaryWriterHealthForTests();
  mockDb.current = new Database(':memory:');
  runMigrations();
  db().prepare("INSERT INTO providers (id, name, type, auth_type) VALUES ('p-m', 'P', 'openai-compatible', 'api_key')").run();
  db().prepare(`INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window, max_output_tokens, is_enabled)
                VALUES (?, 'p-m', 'M', 'm', '["text"]', 32000, 4096, 1)`).run(MODEL);
  db().prepare("INSERT INTO agents (id, name, model_id, status, config) VALUES (?, 'Ledger Desk', ?, 'idle', '{}')").run(AGENT, MODEL);
  for (let i = 1; i <= 6; i++) {
    insertMessage({ agentId: AGENT, role: 'user', lane: 'owner', senderId: 'owner', content: `Ask ${i}: is the ledger balanced?`, turnNumber: i });
    insertMessage({ agentId: AGENT, role: 'assistant', lane: 'owner', content: `Reply ${i}: yes, balanced.`, turnNumber: i });
  }
});
afterEach(() => {
  mockDb.current?.close();
  mockDb.current = null;
});

describe('a summary the owner purges is not written again', () => {
  it('the route answers ok with one deleted', async () => {
    const { summaryId } = seed();
    const res = await purge(summaryId);
    const body = await res.json() as { ok: boolean; data?: { deleted?: number } };
    expect(res.status).toBe(200);
    expect(body.ok).toBe(true);
    expect(body.data?.deleted).toBe(1);
  });

  it('the summary row stays, with the removed-by-the-owner text', async () => {
    const { summaryId } = seed();
    await purge(summaryId);
    const row = db().prepare('SELECT content FROM summaries WHERE id = ?').get(summaryId) as { content: string } | undefined;
    expect(row?.content).toBe(PURGED_TEXT);
  });

  it('the purged summary\'s four messages are not owed a summary', async () => {
    const { summaryId, messageIds } = seed();
    await purge(summaryId);
    const owed = getUnsummarisedRows(AGENT, 1).map((m) => m.id);
    for (const id of messageIds) expect(owed).not.toContain(id);
  });

  it('a later summary pass writes no second summary over the four messages', async () => {
    const { summaryId, messageIds } = seed();
    await purge(summaryId);
    await runLeafCompaction(AGENT, MODEL, undefined, { floorRows: 1 });
    const holders = (db().prepare(
      `SELECT DISTINCT summary_id FROM summary_messages WHERE message_id IN (${messageIds.map(() => '?').join(',')})`,
    ).all(...messageIds) as Array<{ summary_id: string }>).map((r) => r.summary_id);
    expect(holders).toEqual([summaryId]);
    expect(writer.calls).toBe(1);
  });

  it('the stored vector goes with the words', async () => {
    const { summaryId } = seed();
    await purge(summaryId);
    const n = (db().prepare("SELECT COUNT(*) AS n FROM embeddings WHERE source_type = 'summary' AND source_id = ?").get(summaryId) as { n: number }).n;
    expect(n).toBe(0);
  });

  it('the Delete button route answers ok with the summary id as deleted', async () => {
    const { summaryId } = seed();
    const res = await del(summaryId);
    const body = await res.json() as { ok: boolean; data?: { deleted?: string } };
    expect(res.status).toBe(200);
    expect(body.ok).toBe(true);
    expect(body.data?.deleted).toBe(summaryId);
  });

  it('the Delete button route leaves the row, with the removed-by-the-owner text', async () => {
    const { summaryId } = seed();
    await del(summaryId);
    const row = db().prepare('SELECT content FROM summaries WHERE id = ?').get(summaryId) as { content: string } | undefined;
    expect(row?.content).toBe(PURGED_TEXT);
  });

  it('the Delete button route answers 404 for an unknown summary and 403 for another agent', async () => {
    const { summaryId } = seed();
    expect((await del('no-such-summary')).status).toBe(404);
    expect((await call('DELETE', `/agent-other/summary/${summaryId}`, {})).status).toBe(403);
  });

  it('forensic search lists no summary hit for the deleted words', async () => {
    const { summaryId } = seed();
    await purge(summaryId);
    const res = await call('GET', '/forensic-search?q=4471', undefined);
    const body = await res.json() as { ok: boolean; data?: { hits?: Array<{ kind: string }> } };
    expect(res.status).toBe(200);
    expect(body.data?.hits?.some((h) => h.kind === 'summary')).toBe(false);
  });

  it('the folder does not take back a purged kept-whole note', async () => {
    const { summaryId } = seed();
    db().prepare("UPDATE summaries SET kind = 'kept_whole' WHERE id = ?").run(summaryId);
    await purge(summaryId);
    replacePlaceholdersInBackground(AGENT);
    const row = db().prepare('SELECT kind, content FROM summaries WHERE id = ?').get(summaryId) as { kind: string; content: string };
    expect(row.kind).not.toBe('uncondensed');
    expect(row.content).toBe(PURGED_TEXT);
  });

  // A note still waiting for the older-notes rebuild: the note itself, one above it, or one not labelled yet.
  it.each(['itself', 'above', 'unlabelled'])('the older-notes rebuild does not write the words again (queued: %s)', async (queued) => {
    const { summaryId } = seed();
    const top = queued === 'above' ? 'sum-above' : summaryId;
    if (queued === 'above') {
      db().prepare(`INSERT INTO summaries (id, agent_id, depth, kind, content, token_count, earliest_at, latest_at, descendant_count, created_at)
                    VALUES ('sum-above', ?, 1, 'condensed', 'Above: the code is 4471.', 7, '2026-12-01 00:00:00', '2026-12-01 00:00:01', 4, datetime('now'))`).run(AGENT);
      db().prepare("INSERT INTO summary_parents (summary_id, parent_id) VALUES ('sum-above', ?)").run(summaryId);
    }
    if (queued === 'unlabelled') db().prepare('UPDATE summaries SET subject_key = NULL').run();
    else db().prepare("UPDATE summaries SET rebuild_state = 'legacy_mixed_rebuild' WHERE id = ?").run(top);
    db().prepare(`INSERT INTO summary_rebuild_staged (unit_id, chunk_key, agent_id, subject_key, content, token_count, message_ids)
                  VALUES (?, 'k', ?, 'unknown', 'The ledger code is 4471.', 7, '[]')`).run(top, AGENT);

    await purge(summaryId);
    await rebuildLegacyMixedNotes();

    expect(writer.calls).toBe(0);
    const row = db().prepare('SELECT content, rebuild_state AS state FROM summaries WHERE id = ?').get(summaryId);
    expect(row).toEqual({ content: PURGED_TEXT, state: queued === 'above' ? null : 'legacy_mixed' });
    expect(db().prepare('SELECT COUNT(*) AS n FROM summary_rebuild_staged').get()).toEqual({ n: 0 });
  });

  it('an edited kept-whole note is not handed back to the folder', async () => {
    const { summaryId } = seed();
    db().prepare("UPDATE summaries SET kind = 'kept_whole' WHERE id = ?").run(summaryId);
    await call('PUT', `/${AGENT}/summary/${summaryId}`, { content: 'My own words.' });
    replacePlaceholdersInBackground(AGENT);
    const row = db().prepare('SELECT kind, content FROM summaries WHERE id = ?').get(summaryId);
    expect(row).toEqual({ kind: 'leaf', content: 'My own words.' });
  });
});
