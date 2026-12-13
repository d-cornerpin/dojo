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
vi.mock('../../agent/local-model-fit.js', async (orig) => ({ ...(await orig<object>()), freeWriterWindowTokens: async () => Number.MAX_SAFE_INTEGER }));
const writer = vi.hoisted(() => ({ emptyFor: 'all' as 'all' | 'first' | 'first-from-own' | 'all-from-own', inputs: [] as string[] }));
vi.mock('../../agent/model.js', () => ({
  callModel: async (p: { purpose?: string; modelId?: string; messages: Array<{ content: string }> }) => {
    const content = p.messages[0].content;
    if (p.purpose === 'memory_summarize') writer.inputs.push(content);
    // `first-from-own`: only the agent's own model answers the first span empty; the next writer answers it normally.
    const empty = writer.emptyFor === 'all'
      || (writer.emptyFor === 'first' && content.includes('SPAN-A'))
      || (writer.emptyFor === 'first-from-own' && p.modelId === MODEL && content.includes('SPAN-A'))
      || (writer.emptyFor === 'all-from-own' && p.modelId === MODEL);
    return empty
      ? { content: '', toolCalls: [], usage: {} }
      : { content: 'Short summary.', toolCalls: [], usage: {} };
  },
  getContextWindow: () => 32_000, getModelOutputCap: () => 4096, getProviderCeilingTokens: () => null,
  effectiveContextWindow: (d: number) => d, resolveNumCtx: () => ({ effective: null }),
}));

import { runMigrations } from '../../db/migrations.js';
import { checkAndCompact } from '../compaction.js';
import { generateSummary } from '../summarize.js';
import { insertMessage } from '../message-store.js';
import { __resetSummaryWriterHealthForTests, waiting, markWaiting, clearOn } from '../writer.js';
import { __resetBrakesForTests } from '../compaction-brakes.js';
import { __resetCompactionFailuresForTests } from '../compaction-defect.js';
import { __resetBreakersForTests } from '../../providers/billing-breaker.js';
import { __resetEstimateCacheForTests } from '../assembled-estimate-cache.js';
import { STANDARD_WRITER_MODEL } from '../../services/local-standard.js';

const AGENT = 'agent-empty-span';
const MODEL = 'model-own';
const CHEAP = 'model-cheap';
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

/** How many rows carrying `marker` a real summary covers; placeholder notes say nothing was summarised. */
function coveredRows(marker: string): number {
  return (db().prepare(`SELECT COUNT(*) AS n FROM summary_messages sm
    JOIN messages m ON m.id = sm.message_id JOIN summaries s ON s.id = sm.summary_id
    WHERE m.agent_id = ? AND m.content LIKE ? AND s.kind != 'uncondensed'`).get(AGENT, `%${marker}%`) as { n: number }).n;
}

describe('a writer that answers empty on every span is never dialled twice for one span and the pass ends', () => {
  it('one forced pass: no input text is sent twice, at least one summary call is made, and the call returns', async () => {
    await checkAndCompact(AGENT, MODEL, WINDOW, { force: true });   // the await returning is the read that the pass ended
    const counts = writer.inputs.map((input) => writer.inputs.filter((other) => other === input).length);
    expect(Math.max(0, ...counts), 'no input text was sent more than once').toBeLessThanOrEqual(1);
    expect(writer.inputs.length, 'the pass dialled the writer at least once').toBeGreaterThan(0);
  });

  it('a writer that answers empty on every span dials each span at most once per writer, and the next pass dials none of them', async () => {
    await checkAndCompact(AGENT, MODEL, WINDOW, { force: true });
    const first = [...writer.inputs];
    expect(first.length, 'the pass dialled at least one span').toBeGreaterThan(0);
    expect(Math.max(0, ...first.map((input) => first.filter((other) => other === input).length)), 'each span text was sent at most once').toBeLessThanOrEqual(1);
    writer.inputs = [];
    __resetBrakesForTests();   // the next pass is the next forced pass, not one held behind this pass's brake
    await checkAndCompact(AGENT, MODEL, WINDOW, { force: true });
    expect(writer.inputs, 'the next pass dials no span again').toEqual([]);
  });
});

describe('one span the writer answers empty does not hold back the later spans', () => {
  it('one empty span, later spans summarised', async () => {
    writer.emptyFor = 'first';
    await checkAndCompact(AGENT, MODEL, WINDOW, { force: true });
    __resetBrakesForTests();
    await checkAndCompact(AGENT, MODEL, WINDOW, { force: true });
    expect(coveredRows('SPAN-B'), 'the span after the empty one has a summary').toBeGreaterThan(0);
    expect(coveredRows('SPAN-C'), 'and so does the span after that').toBeGreaterThan(0);
    expect(waiting('*', MODEL), 'an empty answer says nothing about the writer').toBeNull();
  });

  it('the next writer takes an empty-answered span at once', async () => {
    db().prepare("INSERT INTO providers (id, name, type, auth_type, base_url) VALUES ('p-cheap', 'Cheap', 'ollama', 'none', 'http://127.0.0.1:11435')").run();
    db().prepare(`INSERT INTO models (id, provider_id, api_model_id, name, context_window, max_output_tokens, capabilities, is_enabled, input_cost_per_m, output_cost_per_m)
      VALUES (?, 'p-cheap', ?, 'Cheap', 32000, 4096, '["text","tools"]', 1, 0.1, 0.4)`).run(CHEAP, STANDARD_WRITER_MODEL.tag);
    writer.emptyFor = 'first-from-own';
    await checkAndCompact(AGENT, MODEL, WINDOW, { force: true });
    expect(coveredRows('SPAN-A'), 'the span the own writer answered empty has a summary').toBeGreaterThan(0);
    expect(waiting('*', MODEL), 'an empty answer is about the span, not the writer').toBeNull();
  });

  it('a span the own writer marked is offered to the next writer on a later pass', async () => {
    db().prepare("INSERT INTO providers (id, name, type, auth_type, base_url) VALUES ('p-cheap', 'Cheap', 'ollama', 'none', 'http://127.0.0.1:11435')").run();
    db().prepare(`INSERT INTO models (id, provider_id, api_model_id, name, context_window, max_output_tokens, capabilities, is_enabled, input_cost_per_m, output_cost_per_m)
      VALUES (?, 'p-cheap', ?, 'Cheap', 32000, 4096, '["text","tools"]', 1, 0.1, 0.4)`).run(CHEAP, STANDARD_WRITER_MODEL.tag);
    writer.emptyFor = 'all-from-own';
    markWaiting(AGENT, CHEAP, '', 'not-answering');
    await checkAndCompact(AGENT, MODEL, WINDOW, { force: true });
    expect(coveredRows('SPAN-A'), 'no writer was eligible for the span').toBe(0);
    clearOn({ kind: 'boot' });
    __resetBrakesForTests();
    await checkAndCompact(AGENT, MODEL, WINDOW, { force: true });
    expect(coveredRows('SPAN-A'), 'the next writer took the span the own writer had marked').toBeGreaterThan(0);
  });
});

it('an empty answer is a refusal marked as an empty answer', async () => {
  const r = await generateSummary({ content: 'The owner asked about the garden fence; the agent priced the wood at 40 dollars a panel.', depth: 0, targetTokens: 200, agentId: AGENT, modelId: MODEL });
  expect(r.ok).toBe(false);
  if (!r.ok) expect(r.emptyAnswer, 'the refusal says the answer was empty').toBe(true);
});
