// The nightly repair asks a writer for a refused note again only when what the note is made of, or the writer, has
// changed. Driven through runSummaryRebuildBatch, one call a night; the scripted writer counts its calls.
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
const writers = vi.hoisted(() => ({ calls: [] as string[], answer: (_input: string): { content: string; stopReason?: string } => ({ content: '' }) }));
vi.mock('../../agent/model.js', () => ({
  callModel: async (p: { modelId: string; messages: Array<{ content: string }> }) => { writers.calls.push(p.modelId); return { toolCalls: [], usage: {}, ...writers.answer(p.messages[0].content) }; },
  getContextWindow: () => 32_000, getModelOutputCap: () => 4096, getProviderCeilingTokens: () => null,
  effectiveContextWindow: (d: number) => d, resolveNumCtx: () => ({ effective: null }),
}));

import { runMigrations } from '../../db/migrations.js';
import { insertMessage } from '../message-store.js';
import { createLeafSummary, getSummary, updateSummaryContent } from '../dag.js';
import { runSummaryRebuildBatch } from '../summary-rebuild.js';
import { __resetSummaryWriterHealthForTests, clearOn } from '../writer.js';

const AGENT = 'agent-one';
const PROSE = 'The crew counted the sealed crates in the north bay and logged every seal against the manifest before the evening shift. ';
const db = (): Database.Database => mockDb.current!;
const now = (): string => new Date().toISOString();
const TOO_LONG = { content: PROSE.repeat(20) };
const CUT = { content: 'The crew counted', stopReason: 'length' };
const GOOD = { content: 'The crew counted the crates.' };

const messages = (): string[] => [
  insertMessage({ agentId: AGENT, role: 'user', lane: 'owner', senderId: 'owner', content: PROSE.repeat(15), turnNumber: 1 }).id,
  insertMessage({ agentId: AGENT, role: 'assistant', lane: 'owner', content: PROSE.repeat(15), turnNumber: 1 }).id,
];
const leaf = (content: string): string => createLeafSummary(AGENT, content, 40, messages(), now(), now()).id;
let children: string[] = [];
/** A joined note the repair flags, over two clean ones. */
function flaggedJoin(): string {
  children = [leaf(PROSE.repeat(4)), leaf(PROSE.repeat(4))];
  db().prepare(`INSERT INTO summaries (id, agent_id, depth, kind, content, token_count, earliest_at, latest_at, descendant_count, rebuild_state)
    VALUES ('joined', ?, 1, 'condensed', '═══ DREAM CYCLE ═══ the crew counted crates.', 12, ?, ?, 4, 'legacy_mixed')`).run(AGENT, now(), now());
  for (const c of children) db().prepare("INSERT INTO summary_parents (summary_id, parent_id) VALUES ('joined', ?)").run(c);
  return 'joined';
}
function flaggedLeaf(): string { return leaf('═══ DREAM CYCLE ═══ the crew counted crates.'); }
function queuedMixedNote(): string {
  const id = leaf('Mixed: the crew counted crates.');
  db().prepare("UPDATE summaries SET rebuild_state = 'legacy_mixed_rebuild', subject_key = NULL WHERE id = ?").run(id);
  return id;
}
/** One night; the server restarts after it, which lets every passing trouble of a writer go. */
async function night(): Promise<void> { await runSummaryRebuildBatch(); clearOn({ kind: 'boot' }); }

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  __resetSummaryWriterHealthForTests();
  writers.calls.length = 0;
  for (const m of ['writer-a', 'writer-b']) {
    db().prepare("INSERT INTO providers (id, name, type, base_url, auth_type, is_validated) VALUES (?, ?, 'openai-compatible', 'https://example.invalid/v1', 'api_key', 1)").run(m, m);
    db().prepare(`INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window, input_cost_per_m, is_enabled) VALUES (?, ?, ?, ?, '["chat"]', 32000, 1, 1)`).run(m, m, m, m);
  }
  db().prepare("INSERT INTO agents (id, name, model_id, status, config) VALUES (?, ?, 'writer-a', 'idle', '{}')").run(AGENT, AGENT);
});
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

describe('a note whose summary was refused is asked again only when something changed', () => {
  it.each([
    ['a joined note that came out too long', flaggedJoin, TOO_LONG],
    ['a first-level note that was cut off', flaggedLeaf, CUT],
    ['a first-level note answered with its own input', flaggedLeaf, null],
    ['an older mixed note whose piece was cut off', queuedMixedNote, CUT],
  ])('%s: one call, then none on the nights after', async (_what, note, answer) => {
    const id = note();
    const before = getSummary(id)!.content;
    writers.answer = () => answer ?? { content: `${PROSE}[... 90 tokens truncated ...]` };
    await night();
    expect(writers.calls).toEqual(['writer-a']);
    await night();
    await night();
    expect(writers.calls).toEqual(['writer-a']);
    expect(getSummary(id)!.content).toBe(before);
  });

  it('asked again when a note it is made of changed', async () => {
    const id = flaggedJoin();
    writers.answer = () => TOO_LONG;
    await night();
    updateSummaryContent(children[0], PROSE.repeat(5), 150);
    writers.answer = () => GOOD;
    await night();
    expect(writers.calls).toEqual(['writer-a', 'writer-a']);
    expect(getSummary(id)!.content).toBe(GOOD.content);
  });

  it.each([['joined', flaggedJoin, TOO_LONG], ['older mixed', queuedMixedNote, CUT]])('%s: asked again when the agent has another model', async (_what, note, answer) => {
    note();
    writers.answer = () => answer;
    await night();
    db().prepare("UPDATE agents SET model_id = 'writer-b' WHERE id = ?").run(AGENT);
    writers.answer = () => GOOD;
    await night();
    expect(writers.calls).toEqual(['writer-a', 'writer-b']);
    await night();
    expect(writers.calls, 'repaired: nothing left to ask').toHaveLength(2);
  });

  it('a refused older mixed note does not hold back the ones after it', async () => {
    const first = queuedMixedNote();
    const second = queuedMixedNote();
    db().prepare("UPDATE summaries SET earliest_at = '2026-01-01' WHERE id = ?").run(first);
    db().prepare("UPDATE messages SET content = 'UNWRITABLE ' || content WHERE id IN (SELECT message_id FROM summary_messages WHERE summary_id = ?)").run(first);
    writers.answer = (input) => (input.includes('UNWRITABLE') ? CUT : GOOD);
    await night();
    await night();
    expect(getSummary(second), 'replaced by its own note').toBeNull();
    expect(getSummary(first)).not.toBeNull();
  });

  it.each([['joined', flaggedJoin], ['older mixed', queuedMixedNote]])('%s: a call that failed is no refusal of the note, so it is asked again', async (_what, note) => {
    note();
    writers.answer = () => { throw new Error('connection reset'); };
    await night();
    writers.answer = () => GOOD;
    await night();
    await night();
    expect(writers.calls, 'asked again once, then repaired').toHaveLength(2);
  });
});
