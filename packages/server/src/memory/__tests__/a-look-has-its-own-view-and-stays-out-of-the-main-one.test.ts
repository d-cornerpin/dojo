// A look's page and working rows are not part of the conversation: the main view's readers
// (the tail, the unsummarised walk, the in-view id set) never hold a row whose `origin_intent`
// is 'look' or 'look_work'. A look's own view reads its page by id, through a reader this
// filter does not touch.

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

const windowNow = { value: 200000 };
vi.mock('../../agent/model.js', () => ({
  callModel: async () => ({ content: 'x', toolCalls: [], usage: {} }),
  getContextWindow: () => windowNow.value,
  getModelOutputCap: () => 4096,
  getProviderCeilingTokens: () => null,
}));

vi.mock('../vector-search.js', () => ({
  vectorSearchMany: async () => [{}],
  vectorSearch: async () => [],
}));

import { runMigrations } from '../../db/migrations.js';
import { getRecentMessages, getUnsummarisedRows, idsInView } from '../store.js';
import { insertEngineEventIfAbsent } from '../message-store.js';

const AGENT = 'agent-look-view';
const MODEL = 'model-look-view';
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
  ).run(MODEL, windowNow.value);
  db.prepare("INSERT INTO agents (id, name, status, model_id, config) VALUES (?, ?, 'idle', ?, '{}')")
    .run(AGENT, 'Look view', MODEL);
}

function row(role: string, content: string, turn: number): string {
  seq += 1;
  const id = `look-view-${seq}`;
  const kind = content.startsWith('[{')
    ? 'tool-turn'
    : role === 'assistant' ? 'agent-text' : role === 'system' ? 'working-note' : 'user-text';
  mockDb.current!.prepare(
    `INSERT INTO messages (id, agent_id, role, lane, sender_id, content, display_kind, display_tier,
                           turn_number, provenance, authorized, token_count, created_at)
     VALUES (?, ?, ?, 'owner', 'owner', ?, ?, 'user-visible', ?, 'live', 1, ?, ?)`,
  ).run(id, AGENT, role, content, kind, turn, Math.max(1, Math.ceil(content.length / 4)),
    DAY_ONE - 3_600_000 + seq * 1000);
  return id;
}

beforeEach(() => {
  seq = 0;
  vi.useFakeTimers();
  vi.setSystemTime(DAY_ONE);
  windowNow.value = 200000;
  mockDb.current = new Database(':memory:');
  runMigrations();
  seedModel();
});

afterEach(() => {
  vi.useRealTimers();
  mockDb.current?.close();
  mockDb.current = null;
});

/** Four ordinary rows, the second one marked as a look's working row. */
function seedRowsWithOneLookWorking(): string[] {
  const ids = [
    row('assistant', 'first ordinary row', 1),
    row('assistant', 'second row, a look working row', 1),
    row('assistant', 'third ordinary row', 1),
    row('assistant', 'fourth ordinary row', 1),
  ];
  mockDb.current!.prepare("UPDATE messages SET origin_intent = 'look_work' WHERE id = ?").run(ids[1]);
  return ids;
}

describe('a look has its own view and stays out of the main one', () => {
  it('the tail holds the ordinary rows and not the look working row', () => {
    const ids = seedRowsWithOneLookWorking();
    expect(getRecentMessages(AGENT, 10).map((m) => m.id)).toEqual([ids[0], ids[2], ids[3]]);
  });

  it('the unsummarised walk holds the rows older than the newest one and not the look working row', () => {
    const ids = seedRowsWithOneLookWorking();
    expect(getUnsummarisedRows(AGENT, 1).map((m) => m.id)).toEqual([ids[0], ids[2]]);
  });

  it('the in-view id set does not hold the look working row', () => {
    const ids = seedRowsWithOneLookWorking();
    const inView = idsInView(AGENT, 0);
    expect(inView.has(ids[1])).toBe(false);
    // Vacuity guard: the set is not empty, it holds the ordinary rows.
    expect(inView.has(ids[0])).toBe(true);
  });

  it('an unserved look page is out of the main view from the moment it is written', () => {
    const ordinary = row('assistant', 'an ordinary row beside the page', 1);
    const page = insertEngineEventIfAbsent({ agentId: AGENT, content: '[SOURCE: LOOK] PAGE-WORDS', originIntent: 'look', work: null });
    expect(page).not.toBeNull();
    expect(getRecentMessages(AGENT, 10).map((m) => m.id)).toEqual([ordinary]);
    expect(idsInView(AGENT, 0).has(page!.id)).toBe(false);
  });
});
