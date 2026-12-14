// THE BACKFILL EMBEDS EVERY KIND OF SOURCE, ONCE. Messages, condensed summaries and techniques each
// get a vector; a merged read that drops a kind would leave it un-embedded for ever, unnoticed.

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

// Every call is recorded and a row lands, so each picked id embeds and drops out of the next run.
const calls = vi.hoisted(() => [] as Array<{ kind: string; id: string; content: string }>);
vi.mock('../embeddings.js', () => ({
  storeEmbedding: async (sourceType: string, sourceId: string, agentId: string | null, content: string) => {
    calls.push({ kind: sourceType, id: sourceId, content });
    mockDb.current!.prepare(
      `INSERT INTO embeddings (id, source_type, source_id, agent_id, content_preview, embedding, dimensions, embedding_model, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 4, 'ollama:nomic-embed-text', datetime('now'))`,
    ).run(`emb-${calls.length}`, sourceType, sourceId, agentId, content.slice(0, 200), Buffer.from(new Float32Array([1, 0, 0, 0]).buffer));
  },
}));

import { runMigrations } from '../../db/migrations.js';
import { insertMessage } from '../message-store.js';
import { runBackfill } from '../backfill.js';

const AGENT = 'agent-backfill-kinds';
const MODEL = 'model-backfill-kinds';
const db = (): Database.Database => mockDb.current!;
let longMessageId = '', shortMessageId = '', condensedSummaryId = '', uncondensedSummaryId = '', techniqueId = '';

beforeEach(() => {
  calls.length = 0;
  mockDb.current = new Database(':memory:');
  runMigrations();
  db().prepare("INSERT INTO providers (id, name, type, auth_type) VALUES ('p-n', 'P', 'openai-compatible', 'api_key')").run();
  db().prepare(`INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window, max_output_tokens, is_enabled)
                VALUES (?, 'p-n', 'M', 'm', '["text"]', 32000, 4096, 1)`).run(MODEL);
  db().prepare("INSERT INTO agents (id, name, model_id, status, config) VALUES (?, 'Ledger Desk', ?, 'idle', '{}')").run(AGENT, MODEL);
  longMessageId = insertMessage({ agentId: AGENT, role: 'user', lane: 'owner', senderId: 'owner', content: 'Is the ledger balanced today?', turnNumber: 1 }).id;
  shortMessageId = insertMessage({ agentId: AGENT, role: 'user', lane: 'owner', senderId: 'owner', content: 'ok', turnNumber: 2 }).id;
  condensedSummaryId = 'sum-condensed'; uncondensedSummaryId = 'sum-uncondensed';
  for (const [id, kind] of [[condensedSummaryId, 'condensed'], [uncondensedSummaryId, 'uncondensed']] as const) {
    db().prepare(`INSERT INTO summaries (id, agent_id, depth, kind, content, token_count, earliest_at, latest_at)
                  VALUES (?, ?, 1, ?, 'A long recap of the ledger conversation.', 10, datetime('now'), datetime('now'))`).run(id, AGENT, kind);
  }
  techniqueId = 'tech-reconcile';
  db().prepare(`INSERT INTO techniques (id, name, description, tags, directory_path)
                VALUES (?, 'Reconcile', 'Match two ledgers line by line', '["ledger"]', 'techs/reconcile')`).run(techniqueId);
});
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

describe('the backfill embeds every kind of source', () => {
  it('embeds the long message, the condensed summary and the technique once each, with their own kind', async () => {
    await runBackfill();
    expect(calls.map(c => `${c.kind}:${c.id}`).sort()).toEqual([`message:${longMessageId}`, `summary:${condensedSummaryId}`, `technique:${techniqueId}`].sort());
    expect(calls.map(c => c.id)).not.toContain(shortMessageId);
    expect(calls.map(c => c.id)).not.toContain(uncondensedSummaryId);
  });

  it('embeds a technique as its name, description and tags', async () => {
    await runBackfill();
    const technique = calls.find(c => c.kind === 'technique')!;
    expect(technique.content).toContain('Reconcile');
    expect(technique.content).toContain('Match two ledgers line by line');
    expect(technique.content).toContain('ledger');
  });

  it('embeds nothing new on a second run', async () => {
    await runBackfill();
    await runBackfill();
    expect(calls).toHaveLength(3);
  });
});
