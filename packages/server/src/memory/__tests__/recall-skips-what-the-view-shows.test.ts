// Recall must not quote a message the agent can already see. `idsInView` is the one answer to
// "which rows are in view": empty until a turn's assembly sets its front, then this agent's
// rows from the front on and none of another agent's.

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
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => { /* not exercised */ } }));

// The recall block quotes what the search answers, so the message hits are named here: the
// exclusion set alone decides what the lane may quote. Every other source type stays empty.
const searchHits = vi.hoisted(() => ({ messageIds: [] as string[] }));
vi.mock('../embeddings.js', () => ({
  generateEmbedding: async () => new Float32Array([0, 1, 0, 0]),
  queueEmbedding: () => { /* not exercised */ },
  storeEmbedding: async () => { /* not exercised */ },
  refreshEmbedding: () => { /* not exercised */ },
}));
vi.mock('../vector-search.js', () => ({
  vectorSearchMany: async (queries: unknown[], _agentId: string, opts: { kinds: string[] }) =>
    queries.map(() => (opts.kinds.includes('message') ? { message: searchHits.messageIds.map((sourceId) => ({ sourceId, similarity: 1 })) } : {})),
  vectorSearch: async (_query: string, _agentId: string, opts: { sourceType?: string }) => {
    if (opts.sourceType !== 'message') return [];
    return searchHits.messageIds.map((sourceId) => ({ sourceId, similarity: 1 }));
  },
}));
vi.mock('../../agent/model.js', () => ({
  callModel: async () => ({ content: 'x', toolCalls: [], usage: {} }),
  getContextWindow: () => 200000,
  getModelOutputCap: () => 4096,
  getProviderCeilingTokens: () => null,
}));
vi.mock('../../tools/tool-docs.js', () => ({
  measureAgentToolPayloadTokens: async () => 1000,
}));

import { runMigrations } from '../../db/migrations.js';
import { insertMessage } from '../message-store.js';
import { idsInView } from '../store.js';
import { openTurnContext, endTurnContext, turnContext } from '../../agent/turn-context.js';
import { assembleContext } from '../assembler.js';
import { createLeafSummary } from '../dag.js';
import { turnBoundary } from '../../agent/turn-state.js';

const AGENT = 'agent-in-view';
const OTHER = 'agent-other-view';

function storeRows(who: string, count: number): { seq: number; id: string }[] {
  return Array.from({ length: count }, (_, i) => insertMessage({
    id: `${who}-${i}`, agentId: who, role: 'assistant', content: `row ${i} of ${who}`,
  }));
}

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations(mockDb.current);
  for (const id of [AGENT, OTHER]) {
    mockDb.current.prepare("INSERT INTO agents (id, name, status, model_id, config) VALUES (?, ?, 'idle', NULL, '{}')")
      .run(id, id);
  }
});
afterEach(() => {
  endTurnContext(AGENT);
  mockDb.current?.close();
  mockDb.current = null;
});

describe('idsInView: which rows are in view', () => {
  it('is empty when no turn context is open', () => {
    storeRows(AGENT, 3);
    expect(turnContext(AGENT)).toBeUndefined();
    expect(idsInView(AGENT)).toEqual(new Set<string>());
  });

  it('is empty when the open turn context never set a front', () => {
    storeRows(AGENT, 3);
    openTurnContext(AGENT);
    expect(idsInView(AGENT)).toEqual(new Set<string>());
  });

  it('holds exactly this agent\'s rows from the front on, and none of the other agent\'s', () => {
    const mine = storeRows(AGENT, 4);
    storeRows(OTHER, 2);
    const ctx = openTurnContext(AGENT);
    ctx.viewFromSeq = mine[2].seq;
    expect(idsInView(AGENT)).toEqual(new Set([mine[2].id, mine[3].id]));
  });

  it('gives the same answer with the front passed in and no turn context open', () => {
    const mine = storeRows(AGENT, 4);
    storeRows(OTHER, 2);
    expect(idsInView(AGENT, mine[2].seq)).toEqual(new Set([mine[2].id, mine[3].id]));
  });
});

describe('the assembly sets the front of the view, and the recall lane skips it', () => {
  const MODEL = 'model-in-view';
  const QUESTION = 'What do we know about the boiler?';

  function seedModel(): void {
    mockDb.current!.prepare(
      "INSERT INTO providers (id, name, type, auth_type, base_url) VALUES ('p-view', 'P', 'openai-compatible', 'api_key', 'http://localhost:8000/v1')",
    ).run();
    mockDb.current!.prepare(
      `INSERT INTO models (id, provider_id, api_model_id, name, context_window, max_output_tokens, capabilities, is_enabled)
       VALUES (?, 'p-view', 'ds4-local', 'DS4', 200000, 4096, '["tools","thinking"]', 1)`,
    ).run(MODEL);
  }

  // 150 short rows, with row 10 and row 30 carrying the boiler facts, and the question newest.
  function boilerRows(count: number): { seq: number; id: string }[] {
    const rows = storeRows(AGENT, count);
    mockDb.current!.prepare('UPDATE messages SET content = ? WHERE id = ?')
      .run('The boiler was installed in 2019.', rows[9].id);
    mockDb.current!.prepare('UPDATE messages SET content = ? WHERE id = ?')
      .run('The boiler quote was 900.', rows[29].id);
    insertMessage({ id: `${AGENT}-question`, agentId: AGENT, role: 'user', content: QUESTION });
    return rows;
  }

  beforeEach(() => { searchHits.messageIds = []; });
  afterEach(() => { searchHits.messageIds = []; });

  // Seed A: one conversation of 150 rows, a leaf summary over the first 20, the question newest.
  // The turn context stays open for the assertions; the file-level afterEach closes it.
  async function assembleSeedA(): Promise<{ recallLane: string | null | undefined; frontSeq: number }> {
    seedModel();
    const rows = boilerRows(150);
    createLeafSummary(AGENT, 'boiler history through row 20', 8, rows.slice(0, 20).map((r) => r.id),
      '2026-01-01T00:00:00Z', '2026-01-02T00:00:00Z');
    searchHits.messageIds = [rows[9].id, rows[29].id];
    openTurnContext(AGENT);
    const result = await assembleContext(AGENT, MODEL);
    return { recallLane: result.recallLane, frontSeq: rows[20].seq };
  }

  it('the turn context carries the front of the view: the oldest live row after the summary', async () => {
    const { frontSeq } = await assembleSeedA();
    expect(turnContext(AGENT)?.viewFromSeq).toBe(frontSeq);
  });

  it('the recall block does not hold a row the view already shows', async () => {
    const { recallLane } = await assembleSeedA();
    expect(recallLane).not.toContain('The boiler quote was 900.');
  });

  it('the recall block does not hold a user row written after the turn picked up', async () => {
    seedModel();
    const rows = boilerRows(150);
    const late = insertMessage({ id: `${AGENT}-late`, agentId: AGENT, role: 'user', content: 'The boiler quote is nine hundred.' });
    searchHits.messageIds = [rows[9].id, late.id];
    turnBoundary.set(AGENT, late.seq - 1);
    openTurnContext(AGENT);
    try {
      const result = await assembleContext(AGENT, MODEL);
      expect(result.recallLane ?? '').not.toContain('nine hundred');
    } finally {
      turnBoundary.delete(AGENT);
    }
  });

  it('the recall block may hold a row the view does not show', async () => {
    const { recallLane } = await assembleSeedA();
    expect(recallLane).toContain('The boiler was installed in 2019.');
  });

  // 150 rows of about 8,000 characters, no summary: the tail cannot hold them all and trims whole blocks off its front.
  function longRows(count: number): { seq: number; id: string }[] {
    return Array.from({ length: count }, (_, i) => insertMessage({
      id: `${AGENT}-long-${i}`, agentId: AGENT, role: 'assistant', content: `${'word '.repeat(1600)} row ${i}`,
    }));
  }

  it('the front the search reads is the front after the trim, not the front the tail read', async () => {
    seedModel();
    const rows = longRows(150);
    searchHits.messageIds = [rows[0].id];
    insertMessage({ id: `${AGENT}-question`, agentId: AGENT, role: 'user', content: 'Which word came first?' });
    openTurnContext(AGENT);
    try {
      const { recallLane } = await assembleContext(AGENT, MODEL);
      expect(recallLane, 'a row the trim took out of view is recalled').toContain('word word');
      expect(idsInView(AGENT).has(rows[0].id)).toBe(false);
      expect(idsInView(AGENT).has(rows[rows.length - 1].id)).toBe(true);
    } finally {
      endTurnContext(AGENT);
    }
  });

  it('every row under a summary: the front sits at the newest window, far above row 1', async () => {
    seedModel();
    const rows = boilerRows(150);
    createLeafSummary(AGENT, 'the whole conversation', 8, rows.map((r) => r.id),
      '2026-01-01T00:00:00Z', '2026-01-03T00:00:00Z');
    openTurnContext(AGENT);
    try {
      await assembleContext(AGENT, MODEL);
      expect(idsInView(AGENT).has(rows[0].id)).toBe(false);
      expect(turnContext(AGENT)?.viewFromSeq).toBeGreaterThan(rows[0].seq);
      expect(idsInView(AGENT).has(`${AGENT}-question`)).toBe(true);
    } finally {
      endTurnContext(AGENT);
    }
  });
});
