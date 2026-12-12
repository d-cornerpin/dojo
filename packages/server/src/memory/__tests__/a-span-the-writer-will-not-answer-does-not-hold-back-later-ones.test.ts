// A writer that answers every span empty is passed over and the pass stops: one forced pass dials it at most once per
// span, still dials it at least once, and ends. Driven through the real `checkAndCompact` and the real summary path,
// which is what marks a writer whose answer wrote nothing.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
  getDbPath: () => ':memory:',
  closeDb: () => {},
}));
vi.mock('../embeddings.js', () => ({
  generateEmbedding: async () => new Float32Array([1, 0, 0, 0]),
  queueEmbedding: () => { /* not exercised */ },
  storeEmbedding: async () => { /* not exercised */ },
  refreshEmbedding: () => { /* not exercised */ },
}));
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../tools/tool-docs.js', () => ({ measureAgentToolPayloadTokens: async () => 1000 }));
vi.mock('../../vault/archive.js', () => ({
  archiveMessagesBeforeCompaction: vi.fn(() => 'archive-1'),
  isDreamerIgnored: vi.fn(() => false),
  getArchiveHighWaterMark: vi.fn(() => null),
}));
vi.mock('../../services/imessage-bridge.js', () => ({ sendAlert: vi.fn(), getIMBridgeStatus: vi.fn(), sendIMessage: vi.fn(), startIMBridge: vi.fn() }));
const writer = vi.hoisted(() => ({ emptyFor: 'all' as 'all' | 'first', inputs: [] as string[] }));
vi.mock('../../agent/model.js', () => ({
  callModel: async (p: { purpose?: string; messages: Array<{ content: string }> }) => {
    const content = p.messages[0].content;
    if (p.purpose === 'memory_summarize') writer.inputs.push(content);
    const empty = writer.emptyFor === 'all' || (writer.emptyFor === 'first' && content.includes('SPAN-A'));
    return empty
      ? { content: '', toolCalls: [], usage: {} }
      : { content: 'Short summary.', toolCalls: [], usage: {} };
  },
  getContextWindow: () => 32_000, getModelOutputCap: () => 4096, getProviderCeilingTokens: () => null,
  effectiveContextWindow: (d: number) => d, resolveNumCtx: () => ({ effective: null }),
}));

import { runMigrations } from '../../db/migrations.js';
import { checkAndCompact } from '../compaction.js';
import { insertMessage } from '../message-store.js';
import { __resetSummaryWriterHealthForTests } from '../writer.js';
import { __resetBrakesForTests } from '../compaction-brakes.js';
import { __resetCompactionFailuresForTests } from '../compaction-defect.js';
import { __resetBreakersForTests } from '../../providers/billing-breaker.js';
import { __resetEstimateCacheForTests } from '../assembled-estimate-cache.js';

const AGENT = 'agent-empty-span';
const MODEL = 'model-own';
const WINDOW = 8_000;
const db = (): Database.Database => mockDb.current!;

beforeEach(() => {
  writer.emptyFor = 'all'; writer.inputs = [];
  __resetBrakesForTests(); __resetBreakersForTests(); __resetSummaryWriterHealthForTests(); __resetCompactionFailuresForTests(); __resetEstimateCacheForTests();
  mockDb.current = new Database(':memory:');
  runMigrations();
  db().prepare("INSERT INTO providers (id, name, type, auth_type, base_url, is_validated) VALUES ('p-own', 'Own', 'openai-compatible', 'api_key', 'http://localhost:11441/v1', 1)").run();
  db().prepare(`INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window, max_output_tokens, input_cost_per_m, is_enabled)
    VALUES (?, 'p-own', 'Own', 'own', '["text","tools"]', 32000, 4096, 3, 1)`).run(MODEL);
  db().prepare("INSERT INTO agents (id, name, status, model_id, config) VALUES (?, 'A worker agent', 'idle', ?, '{}')").run(AGENT, MODEL);
  seed();
});
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

/** Four conversations (the newest its protected tail), roles alternating, every row 1000 tokens and carrying its span
 *  marker, so any chunk of a conversation says which span it is even when the pass splits it. */
function seed(): void {
  const spans: Array<{ id: string; marker: string; rows: number; ask: string }> = [
    { id: 'conv-a', marker: 'SPAN-A', rows: 4, ask: 'the owner asked about the garden fence and the agent priced the wood at 40 dollars a panel.' },
    { id: 'conv-b', marker: 'SPAN-B', rows: 4, ask: 'the owner asked about the car service and the agent booked it for Tuesday at 9.' },
    { id: 'conv-c', marker: 'SPAN-C', rows: 4, ask: 'the owner asked about the school forms and the agent filled in pages 1 to 3.' },
    { id: 'conv-d', marker: 'SPAN-D', rows: 8, ask: 'the owner asked about the holiday dates and the agent listed the 12 open days.' },
  ];
  for (const { id, marker, rows, ask } of spans) {
    for (let k = 1; k <= rows; k++) {
      const user = k % 2 === 1;
      insertMessage({ agentId: AGENT, role: user ? 'user' : 'assistant', lane: 'owner', conversationId: id,
        senderId: user ? 'owner' : null, content: `${marker} ${k}: ${ask}` });
    }
  }
  db().prepare('UPDATE messages SET token_count = 1000 WHERE agent_id = ?').run(AGENT);
}

describe('a writer that answers empty on every span is never dialled twice for one span and the pass ends', () => {
  it('one forced pass: no input text is sent twice, at least one summary call is made, and the call returns', async () => {
    await checkAndCompact(AGENT, MODEL, WINDOW, { force: true });   // the await returning is the read that the pass ended
    const counts = writer.inputs.map((input) => writer.inputs.filter((other) => other === input).length);
    expect(Math.max(0, ...counts), 'no input text was sent more than once').toBeLessThanOrEqual(1);
    expect(writer.inputs.length, 'the pass dialled the writer at least once').toBeGreaterThan(0);
  });
});
