// Rows that no longer fit the view need one summary per conversation. The turn waits for one summary at most: when
// they need more, short notes stand in at once and the background folder replaces them after the turn. Through the
// real assembler, assembly door and folder on a migrated database; only the model that writes is scripted.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
  getDbPath: () => ':memory:',
}));
vi.mock('../embeddings.js', () => ({
  generateEmbedding: async () => new Float32Array([1, 0, 0, 0]),
  queueEmbedding: () => undefined, storeEmbedding: async () => undefined, refreshEmbedding: () => undefined,
}));
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => undefined, stampPersistedRow: (e: unknown) => e }));
const writer = vi.hoisted(() => ({ calls: 0, window: 200_000, tools: 1000, silent: '', stop: 'stop' }));
vi.mock('../../tools/tool-docs.js', () => ({ measureAgentToolPayloadTokens: async () => writer.tools }));
vi.mock('../../agent/local-model-fit.js', async (orig) => ({ ...(await orig<object>()), freeWriterWindowTokens: async () => Number.MAX_SAFE_INTEGER }));
vi.mock('../../agent/model.js', () => ({
  effectiveContextWindow: (w: number) => w, resolveNumCtx: () => ({ effective: null }),
  callModel: async (p: { modelId: string }) => {
    writer.calls++;
    if (p.modelId === writer.silent) throw new Error('fetch failed');
    return { content: `Summary ${writer.calls}: the seal of the crate was checked.`, toolCalls: [], usage: {}, stopReason: writer.stop };
  },
  getContextWindow: () => writer.window, getModelOutputCap: () => 4096, getProviderCeilingTokens: () => null,
}));

import { runMigrations } from '../../db/migrations.js';
import { insertMessage } from '../message-store.js';
import { assembleContext } from '../assembler.js';
import { estimateAssembledTokens } from '../compaction.js';
import { assembleWithNothingOutOfViewUnsummarised, hasUncondensedPlaceholders, replacePlaceholdersInBackground } from '../out-of-view.js';
import { backgroundDrains } from '../../agent/shared-state.js';
import { __resetSummaryWriterHealthForTests } from '../writer.js';
import { STANDARD_WRITER_MODEL } from '../../services/local-standard.js';

let cases = 0;
let AGENT = '';   // a new one per case: the measured view is remembered per agent
const OWN = 'model-own';
const db = (): Database.Database => mockDb.current!;

let n = 0;
const mark = (): string => `[row ${++n}]`;

/** `count` old rows of about `tokens` tokens, spread over `threads` conversations with another agent. */
function smallRows(count: number, threads: number, tokens = 180): void {
  for (let i = 0; i < count; i++) {
    insertMessage({
      agentId: AGENT, role: 'user', lane: 'a2a', sourceAgentId: 'agent-peer', a2aThreadId: `thread-${i % threads}`,
      content: `${mark()} ${'Please check the seal of the crate. '.repeat(Math.ceil(tokens / 9))}`, turnNumber: n,
    });
  }
}

/** One row of the owner's conversation, of about `tokens` tokens. */
function ownerRow(tokens: number): void {
  const role = n % 2 ? 'user' : 'assistant';
  insertMessage({ agentId: AGENT, role, lane: 'owner', senderId: 'owner', content: `${mark()} ${'Manifest line crate bay weight. '.repeat(Math.ceil(tokens / 8))}`, turnNumber: n });
}

/** Fill the view to its edge with four large owner rows, then one more: the small rows no longer fit. */
async function crossTheEdge(last = 7_500): Promise<void> {
  const { view } = await estimateAssembledTokens(AGENT, writer.window, OWN);
  const each = Math.floor((view.tailRoomTokens - view.tailTokens - 1500) / 4);
  for (let i = 0; i < 4; i++) ownerRow(each);
  ownerRow(last);
}

const turnAssembles = (): ReturnType<typeof assembleContext> =>
  assembleWithNothingOutOfViewUnsummarised(AGENT, writer.window, () => assembleContext(AGENT, OWN));

/** Rows neither in the view nor covered by a summary or note that is itself in the view. */
function lostRows(view: string): string[] {
  const rows = db().prepare("SELECT id, content FROM messages WHERE agent_id = ? AND content LIKE '[row %'").all(AGENT) as Array<{ id: string; content: string }>;
  const covers = db().prepare('SELECT s.content FROM summary_messages sm JOIN summaries s ON s.id = sm.summary_id WHERE sm.message_id = ?').pluck();
  return rows.filter((r) => {
    const marker = /\[row \d+\]/.exec(r.content)![0];
    return !view.includes(marker) && !(covers.all(r.id) as string[]).some((c) => view.includes(JSON.stringify(c).slice(1, 40)));
  }).map((r) => r.content.slice(0, 10));
}

beforeEach(() => {
  AGENT = `agent-many-threads-${++cases}`;
  n = 0;
  writer.calls = 0;
  Object.assign(writer, { window: 200_000, tools: 1000, silent: '', stop: 'stop' });
  __resetSummaryWriterHealthForTests();
  mockDb.current = new Database(':memory:');
  runMigrations();
  db().prepare("INSERT INTO providers (id, name, type, auth_type, base_url) VALUES ('p-own', 'Own', 'openai-compatible', 'api_key', 'http://127.0.0.1:1/v1')").run();
  db().prepare(`INSERT INTO models (id, provider_id, api_model_id, name, context_window, max_output_tokens, capabilities, is_enabled, input_cost_per_m, output_cost_per_m)
    VALUES (?, 'p-own', 'own', 'Own', ?, 4096, '["text","tools"]', 1, 1, 1)`).run(OWN, writer.window);
  db().prepare("INSERT INTO agents (id, name, status, model_id, config) VALUES (?, 'Depot Keeper', 'idle', ?, '{}')").run(AGENT, OWN);
});
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

describe('a turn never waits for more than one summary', () => {
  it('fifty rows from fifty conversations: none is awaited, none is lost, the background writes them after the turn', async () => {
    smallRows(50, 50, 450);   // over the size a note is kept at, so each needs its summary
    await crossTheEdge(30_000);
    const ctx = await turnAssembles();
    expect(writer.calls, 'summary calls the turn waited for').toBe(0);
    expect(hasUncondensedPlaceholders(AGENT), 'short notes stand in').toBe(true);
    expect(lostRows(JSON.stringify(ctx))).toEqual([]);

    expect(replacePlaceholdersInBackground(AGENT), 'the turn ended: the folder starts').toBe(true);
    await vi.waitFor(() => expect(backgroundDrains.has(AGENT)).toBe(false), { timeout: 10_000 });
    expect(writer.calls, 'one summary per conversation').toBeGreaterThan(40);
    expect(hasUncondensedPlaceholders(AGENT)).toBe(false);
    expect(lostRows(JSON.stringify(await turnAssembles()))).toEqual([]);
  });

  it("one conversation's rows: the turn waits for its one summary", async () => {
    smallRows(50, 1);
    await crossTheEdge();
    const ctx = await turnAssembles();
    expect(writer.calls).toBe(1);
    expect(lostRows(JSON.stringify(ctx))).toEqual([]);
  });

  it('the writer is cut off by its output limit: its one call was awaited, the rows are not split in the turn, none is lost', async () => {
    writer.stop = 'length';
    smallRows(50, 1);
    await crossTheEdge();
    const ctx = await turnAssembles();
    expect(writer.calls).toBe(1);
    expect(hasUncondensedPlaceholders(AGENT)).toBe(true);
    expect(lostRows(JSON.stringify(ctx))).toEqual([]);
  });

  it('one conversation, more than its small writer holds at once: none is awaited, none is lost', async () => {
    writer.window = 16_384;
    db().prepare('UPDATE models SET context_window = ?').run(writer.window);
    for (let i = 0; i < 14; i++) ownerRow(1_500);
    const ctx = await turnAssembles();
    expect(writer.calls).toBe(0);
    expect(hasUncondensedPlaceholders(AGENT)).toBe(true);
    expect(lostRows(JSON.stringify(ctx))).toEqual([]);
  });

  it('the tools fill most of a small window, so the fold cuts smaller than its writer holds: none is awaited, none is lost', async () => {
    Object.assign(writer, { window: 16_384, tools: 8_000 });
    db().prepare('UPDATE models SET context_window = ?').run(writer.window);
    for (let i = 0; i < 17; i++) ownerRow(700);
    const ctx = await turnAssembles();
    expect(writer.calls).toBe(0);
    expect(hasUncondensedPlaceholders(AGENT)).toBe(true);
    expect(lostRows(JSON.stringify(ctx))).toEqual([]);
  });

  it("the agent's own model does not answer and the next writer holds less: only the failed call was awaited, none is lost", async () => {
    writer.silent = OWN;
    db().prepare("INSERT INTO providers (id, name, type, auth_type, base_url) VALUES ('p-small', 'Small', 'ollama', 'none', 'http://127.0.0.1:1')").run();
    db().prepare(`INSERT INTO models (id, provider_id, api_model_id, name, context_window, max_output_tokens, capabilities, is_enabled, input_cost_per_m, output_cost_per_m)
      VALUES ('model-small', 'p-small', ?, 'Small', 8192, 4096, '["text","tools"]', 1, 0, 0)`).run(STANDARD_WRITER_MODEL.tag);
    smallRows(50, 1);
    await crossTheEdge();
    const ctx = await turnAssembles();
    expect(writer.calls).toBe(1);
    expect(hasUncondensedPlaceholders(AGENT)).toBe(true);
    expect(lostRows(JSON.stringify(ctx))).toEqual([]);
  });
});
