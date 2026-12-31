// A leaf summary is the only record of the messages it was made from once some of them are deleted (a session
// reset or a prune). The nightly rebuild must not overwrite it with a summary of the few survivors: it skips a
// leaf whose surviving messages are fewer than its stored descendant count, and a queued note joined over such
// a leaf. What the owner does to a leaf while its new text is being written stays. Driven through runSummaryRebuildBatch.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
  getDbPath: () => ':memory:',
}));
vi.mock('../embeddings.js', () => ({
  generateEmbedding: async () => new Float32Array([1, 0, 0, 0]), queueEmbedding: () => {}, storeEmbedding: async () => {}, refreshEmbedding: () => {},
}));
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../tools/tool-docs.js', () => ({ measureAgentToolPayloadTokens: async () => 1000 }));
vi.mock('../../vault/archive.js', () => ({
  archiveMessagesBeforeCompaction: vi.fn(() => 'archive-1'), isDreamerIgnored: vi.fn(() => false), getArchiveHighWaterMark: vi.fn(() => null),
}));
vi.mock('../../agent/local-model-fit.js', async (orig) => ({ ...(await orig<object>()), freeWriterWindowTokens: async () => Number.MAX_SAFE_INTEGER }));
const writers = vi.hoisted(() => ({ calls: [] as Array<{ modelId: string; content: string }>, onCall: null as (() => void) | null }));
vi.mock('../../agent/model.js', () => ({
  callModel: async (p: { modelId: string; messages: Array<{ content: string }> }) => {
    writers.calls.push({ modelId: p.modelId, content: String(p.messages[0]?.content ?? '') });
    writers.onCall?.();
    return { content: 'The owner asked which bay; the agent answered bay three.', toolCalls: [], usage: {} };
  },
  getContextWindow: () => 32_000, getModelOutputCap: () => 4096, getProviderCeilingTokens: () => null,
  effectiveContextWindow: (d: number) => d, resolveNumCtx: () => ({ effective: null }),
}));

import { runMigrations } from '../../db/migrations.js';
import { insertMessage } from '../message-store.js';
import { createLeafSummary, getSummary, purgeSummary, updateSummaryContent, PURGED_SUMMARY_TEXT } from '../dag.js';
import { runSummaryRebuildBatch } from '../summary-rebuild.js';
import { __resetSummaryWriterHealthForTests } from '../writer.js';
import { longTalk } from './helpers/long-talk.js';

const db = (): Database.Database => mockDb.current!;
const CONTAMINATED = '[SOURCE: PM AGENT POKE] the crate goes to bay three';
let summaryId = '';
const messageIds: string[] = [];

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations(mockDb.current);
  __resetSummaryWriterHealthForTests();
  writers.calls.length = 0;
  writers.onCall = null;
  messageIds.length = 0;
  db().prepare("INSERT INTO providers (id, name, type, base_url, auth_type, is_validated) VALUES ('own-one', 'Own One', 'openai-compatible', 'https://example.invalid/v1', 'api_key', 1)").run();
  db().prepare(`INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window, input_cost_per_m, is_enabled) VALUES ('own-one', 'own-one', 'own-one', 'own-one', '["chat"]', 32000, 1, 1)`).run();
  db().prepare("INSERT INTO agents (id, name, model_id, status, config) VALUES ('agent-one', 'agent-one', 'own-one', 'idle', '{}')").run();
  for (let t = 1; t <= 3; t++) {
    messageIds.push(insertMessage({ agentId: 'agent-one', role: 'user', lane: 'owner', senderId: 'owner', content: `[agent-one u${t}] Which bay is the crate for? It matters for the shipment today.`, turnNumber: t }).id);
    messageIds.push(insertMessage({ agentId: 'agent-one', role: 'assistant', lane: 'owner', turnNumber: t, content: longTalk(`[agent-one a${t}] Bay three, after the inspection is done this afternoon.`) }).id);
  }
  // A stored leaf carrying a platform envelope: the nightly rebuild flags it as contaminated.
  summaryId = createLeafSummary('agent-one', CONTAMINATED, 40, messageIds, new Date().toISOString(), new Date().toISOString()).id;
});
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

describe('the nightly rebuild keeps a leaf summary whose messages are partly gone', () => {
  it('two of six source messages deleted: the leaf is skipped, its text untouched, the model never called', async () => {
    for (const id of messageIds.slice(0, 2)) {
      db().prepare('DELETE FROM summary_messages WHERE message_id = ?').run(id);
      db().prepare('DELETE FROM messages WHERE id = ?').run(id);
    }
    const stats = await runSummaryRebuildBatch();
    expect(getSummary(summaryId)!.content).toBe(CONTAMINATED);
    expect(writers.calls).toHaveLength(0);
    expect(stats.skipped).toBe(1);
  });

  it('all six source messages present: the leaf is rebuilt and the model is called once', async () => {
    const stats = await runSummaryRebuildBatch();
    expect(getSummary(summaryId)!.content).not.toBe(CONTAMINATED);
    expect(writers.calls).toHaveLength(1);
    expect(stats.rebuilt).toBe(1);
  });

  it.each([
    ['removed', () => purgeSummary(summaryId), PURGED_SUMMARY_TEXT],
    ['corrected', () => updateSummaryContent(summaryId, 'The crate goes to bay four.', 7), 'The crate goes to bay four.'],
  ])('a leaf the owner %s while the model was writing keeps what the owner did', async (_what, act, kept) => {
    writers.onCall = act;
    const stats = await runSummaryRebuildBatch();
    expect(writers.calls).toHaveLength(1);
    expect(getSummary(summaryId)!.content).toBe(kept);
    expect(stats).toMatchObject({ rebuilt: 0, skipped: 1 });
  });

  it('a queued older mixed note with two of six source messages deleted: kept and taken out of the queue', async () => {
    db().prepare("UPDATE summaries SET content = 'Mixed: two bays.', rebuild_state = 'legacy_mixed_rebuild' WHERE id = ?").run(summaryId);
    for (const id of messageIds.slice(0, 2)) db().prepare('DELETE FROM messages WHERE id = ?').run(id);
    await runSummaryRebuildBatch();
    expect(getSummary(summaryId)).toMatchObject({ content: 'Mixed: two bays.', rebuildState: 'legacy_mixed' });
    expect(writers.calls).toHaveLength(0);
  });

  const joinAndQueue = (): void => {
    db().prepare("UPDATE summaries SET content = 'Mixed: two bays.' WHERE id = ?").run(summaryId);
    db().prepare(`INSERT INTO summaries (id, agent_id, depth, kind, content, token_count, earliest_at, latest_at, descendant_count, rebuild_state)
      VALUES ('joined', 'agent-one', 1, 'condensed', 'Mixed: the bays, joined.', 8, datetime('now'), datetime('now'), 6, 'legacy_mixed_rebuild')`).run();
    db().prepare("INSERT INTO summary_parents (summary_id, parent_id) VALUES ('joined', ?)").run(summaryId);
  };
  const deleteTwo = (): void => {
    for (const id of messageIds.slice(0, 2)) db().prepare('DELETE FROM messages WHERE id = ?').run(id);
  };

  it('a queued note joined over a leaf with messages gone: both kept, nothing written', async () => {
    joinAndQueue();
    deleteTwo();
    await runSummaryRebuildBatch();
    expect(getSummary('joined')).toMatchObject({ content: 'Mixed: the bays, joined.', rebuildState: 'legacy_mixed' });
    expect(getSummary(summaryId)!.content).toBe('Mixed: two bays.');
    expect(writers.calls).toHaveLength(0);
  });

  it('messages deleted while the new note is being written: the swap keeps the older notes', async () => {
    joinAndQueue();
    writers.onCall = deleteTwo;
    await runSummaryRebuildBatch();
    expect(writers.calls).toHaveLength(1);
    expect(getSummary('joined')).toMatchObject({ rebuildState: 'legacy_mixed' });
    expect(getSummary(summaryId)!.content).toBe('Mixed: two bays.');
  });
});

