// The lines the owner said about being told ride the assembled context out of `assembleContext`, on the
// same road as the recall lane; the block about the owner right now renders them, and a reader that throws costs only them.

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

vi.mock('../embeddings.js', () => ({
  generateEmbedding: async (t: string) => new Float32Array([t.length % 7, 1, 0, 0]),
  queueEmbedding: () => { /* not exercised */ },
  storeEmbedding: async () => { /* not exercised */ },
  refreshEmbedding: () => { /* not exercised */ },
}));

vi.mock('../../gateway/ws.js', () => ({ broadcast: () => { /* not exercised */ } }));

vi.mock('../../tools/tool-docs.js', () => ({
  measureAgentToolPayloadTokens: async () => 1000,
}));

vi.mock('../../agent/model.js', () => ({
  callModel: async () => ({ content: 'x', toolCalls: [], usage: {} }),
  getContextWindow: () => windowNow.value,
  getModelOutputCap: () => 4096,
  getProviderCeilingTokens: () => null,
}));

vi.mock('../vector-search.js', () => ({
  vectorSearchMany: async () => [{}],
  vectorSearch: async (query: string, _agentId: string, opts: { sourceType?: string }) => {
    if (opts.sourceType !== 'summary') return [];
    return query.includes('ZEBRA') ? [{ sourceId: 'sum-zebra', similarity: 0.9 }] : [];
  },
}));

// The reader stubbed: this file proves the carry, not the search.
const said = vi.hoisted(() => ({ lines: [] as string[], fail: false }));
vi.mock('../../services/owner-now.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  saidAboutBeingTold: async () => {
    if (said.fail) throw new Error('x');
    return said.lines;
  },
}));

import { assembleContext } from '../assembler.js';
import { runMigrations } from '../../db/migrations.js';

const AGENT = 'agent-g22';
const MODEL = 'model-g22';
const CONTEXT_WINDOW = 200000;
const windowNow = { value: CONTEXT_WINDOW };
const DAY_ONE = Date.parse('2026-08-30T18:00:00Z');

let seq = 0;

function seedModel(): void {
  const db = mockDb.current!;
  db.prepare(
    "INSERT INTO providers (id, name, type, auth_type, base_url) VALUES ('p','P','openai-compatible','api_key','http://localhost:8000/v1')",
  ).run();
  db.prepare(
    `INSERT INTO models (id, provider_id, api_model_id, name, context_window, max_output_tokens, capabilities, is_enabled)
     VALUES (?, 'p', 'ds4-local', 'DS4', ?, 4096, '["tools","thinking"]', 1)`,
  ).run(MODEL, CONTEXT_WINDOW);
  db.prepare("INSERT INTO agents (id, name, status, model_id, config) VALUES (?, ?, 'idle', ?, '{}')")
    .run(AGENT, 'G22', MODEL);
}

function seedTurn(turn: number): void {
  mockDb.current!.prepare(
    `INSERT OR IGNORE INTO turns (agent_id, turn_number, kind, started_at, ended_at, exit_reason, answered)
     VALUES (?, ?, 'user', datetime('now'), NULL, NULL, 0)`,
  ).run(AGENT, turn);
}

function row(role: string, content: string, turn: number): void {
  seq += 1;
  const kind = content.startsWith('[{')
    ? 'tool-turn'
    : role === 'assistant' ? 'agent-text' : role === 'system' ? 'working-note' : 'user-text';
  mockDb.current!.prepare(
    `INSERT INTO messages (id, agent_id, role, lane, sender_id, content, display_kind, display_tier,
                           turn_number, provenance, authorized, token_count, created_at)
     VALUES (?, ?, ?, 'owner', 'owner', ?, ?, 'user-visible', ?, 'live', 1, ?, ?)`,
  ).run(`g22-${seq}`, AGENT, role, content, kind, turn, Math.max(1, Math.ceil(content.length / 4)),
    DAY_ONE - 3_600_000 + seq * 1000);
}

/** The rendered text of an assembly, for clauses about WORDS rather than about shape. */
const textOf = (msgs: Array<{ content: unknown }>): string =>
  msgs.map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))).join('\n');

beforeEach(() => {
  seq = 0;
  said.lines = [];
  said.fail = false;
  vi.useFakeTimers();
  vi.setSystemTime(DAY_ONE);
  windowNow.value = CONTEXT_WINDOW;
  mockDb.current = new Database(':memory:');
  runMigrations();
  seedModel();
});

afterEach(() => {
  vi.useRealTimers();
  mockDb.current?.close();
  mockDb.current = null;
});

describe('the assembly carries what the owner said about being told', () => {
  it('the lines the reader found for this turn ride the assembled context out', async () => {
    seedTurn(1);
    row('user', 'anything I asked you to watch for', 1);
    said.lines = ['- (from chat) I am busy until 4 today'];

    const a = await assembleContext(AGENT, MODEL);
    expect(a.ownerWishes).toEqual(['- (from chat) I am busy until 4 today']);
    // The lines ride out as `ownerWishes`; they are not part of `messages`.
    expect(textOf(a.messages)).not.toContain('I am busy until 4 today');
  });

  it('a reader that throws costs only the lines, never the assembly', async () => {
    seedTurn(1);
    row('user', 'anything I asked you to watch for', 1);
    said.fail = true;

    const a = await assembleContext(AGENT, MODEL);
    expect(a.messages.length).toBeGreaterThan(0);
    expect(a.ownerWishes).toEqual([]);
  });
});
