// ════════════════════════════════════════════════════════════════════════════════════
// A live phone call must not sit in silence while a local embedder wakes up, and a call turn never waits for
// the embedder: it takes the call view (memory/pm-view.ts) [this call, the newest summary and the pinned
// memories] and searches nothing. So a call turn asks nothing of the embedder and scores no stored vectors at
// all, and an embedder that never answers costs the caller nothing at all. The dashboard turn keeps the
// ordinary recall: one ask of the embedder, no shortened deadline, the wide window.
//
// The embedding backend is a stubbed `fetch` that answers by the words the text holds; nothing leaves the
// process.
// ════════════════════════════════════════════════════════════════════════════════════

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => {
    if (!mockDb.current) throw new Error('test DB not initialized');
    return mockDb.current;
  },
  getDbPath: () => ':memory:',
  closeDb: vi.fn(),
}));
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => undefined }));
// The assembled turn: the tool list has a fixed size and no model is called.
vi.mock('../../tools/tool-docs.js', () => ({
  measureAgentToolPayloadTokens: async () => 1000,
}));
vi.mock('../../agent/model.js', () => ({
  callModel: async () => ({ content: 'x', toolCalls: [], usage: {} }),
  getContextWindow: () => windowNow.value,
  getModelOutputCap: () => 4096,
  getProviderCeilingTokens: () => null,
}));
// Both spies are vitest autospies over the real exports: a factory mock cannot reach the recall lane here,
// because loading real embeddings evaluates the lane inside it and vitest's cycle guard blocks the return.
vi.mock('../../memory/vector-search.js', { spy: true });
vi.mock('../../memory/embeddings.js', { spy: true });

import { runMigrations } from '../../db/migrations.js';
import { createEntry } from '../../vault/store.js';
import { insertMessage } from '../../memory/message-store.js';
import { assembleContext } from '../../memory/assembler.js';
import { openTurnContext, endTurnContext } from '../../agent/turn-context.js';
import { callUtteranceText } from '../../tools/inbound-fences.js';
import { vectorSearchMany } from '../../memory/vector-search.js';
import { generateEmbedding } from '../../memory/embeddings.js';

const AGENT = 'agent-call';
const MODEL = 'model-call';
const windowNow = { value: 200000 };
const CONTEXT_WINDOW = windowNow.value;
const COORDINATOR = '+15550001111';
const MATTER = 'matter:spring campaign shoot';
const PERMIT = 'Film permit for the spring campaign shoot: 20 March at the pier; a date change costs $2,400.';
const LOCATION = 'Location booking for the campaign shoot: the pier is held all day.';
const TALENT = 'Talent contract: two actors, one day only.';
let tmpDir: string;

/** The word stub scores one number per word here: 1 when the text holds the word, else 0. */
const WORDS = ['permit', 'shoot', 'campaign', 'march', 'booking', 'talent', 'dentist', 'hoa', 'fence', 'lawyer'];

const searchSpy = vi.mocked(vectorSearchMany);
const embedSpy = vi.mocked(generateEmbedding);

const db = (): Database.Database => mockDb.current!;

function seedModel(): void {
  const d = db();
  d.prepare("INSERT INTO providers (id, name, type, auth_type, base_url) VALUES ('p','P','openai-compatible','api_key','http://localhost:8000/v1')").run();
  d.prepare(
    `INSERT INTO models (id, provider_id, api_model_id, name, context_window, max_output_tokens, capabilities, is_enabled)
     VALUES (?, 'p', 'ds4-local', 'DS4', ?, 4096, '["tools","thinking"]', 1)`,
  ).run(MODEL, CONTEXT_WINDOW);
  d.prepare("INSERT INTO agents (id, name, status, model_id, config) VALUES (?, ?, 'idle', ?, '{}')").run(AGENT, 'Host', MODEL);
}

beforeEach(async () => {
  tmpDir = fs.mkdtempSync(path.join((process.env.DOJO_TEST_HOME_ROOT || os.tmpdir()), 'dojo-call-turn-'));
  mockDb.current = new Database(path.join(tmpDir, 'dojo.db'));
  mockDb.current.pragma('foreign_keys = ON');
  runMigrations();
  vi.stubGlobal('fetch', async (_url: string, init: { body: string }) => {
    const text = String(JSON.parse(init.body).prompt).toLowerCase();
    const embedding = [...WORDS.map((w) => (text.includes(w) ? 1 : 0)), 0.01];
    return { ok: true, status: 200, json: async () => ({ embedding }), text: async () => '' } as unknown as Response;
  });
  seedModel();
  db().prepare("INSERT INTO config (key, value) VALUES ('embedding_config', ?)")
    .run(JSON.stringify({ provider: 'ollama', model: 'word-embedder' }));
  db().prepare('INSERT INTO config (key, value) VALUES (?, ?)').run('twilio_voice_approved_callers', JSON.stringify([
    { address: COORDINATOR, name: 'Coordinator', is_primary: false, sharing_level: 'dont_overshare' },
  ]));
  await createEntry({ agentId: AGENT, type: 'fact', content: PERMIT, tags: [MATTER] });
  await createEntry({ agentId: AGENT, type: 'fact', content: LOCATION, tags: [MATTER] });
  await createEntry({ agentId: AGENT, type: 'fact', content: TALENT, tags: [MATTER] });
  searchSpy.mockClear();
  embedSpy.mockClear();
});

afterEach(() => {
  vi.unstubAllGlobals();
  endTurnContext(AGENT);
  mockDb.current?.close();
  mockDb.current = null;
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

/** A call as the voice door stores it: the fenced utterance, the call's own lines after it. */
const callRow = (utterance: string): string => insertMessage({
  agentId: AGENT, role: 'user', channel: 'phone', senderId: COORDINATOR, authorized: true,
  content: '[SOURCE: PHONE CALL FROM Coordinator]\n\n'
    + callUtteranceText(COORDINATOR, 'Coordinator', utterance)
    + '\n\nCall SID: CA1\nTo: +15550003333\nDirection: inbound\nTheir Name: Coordinator\nPurpose: \nCallback: +15550003333',
}).id;

// Every case says its own words: the lane hands back its earlier blocks for 60 seconds when the agent, the
// vault choice, the conversation and the query text are the same (recallCache in memory/recall-lane.ts), so a
// repeated text would skip the search the spies watch and return the first case's blocks.
const callTurn = async (rowId: string): Promise<string> => {
  const ctx = openTurnContext(AGENT);
  ctx.address = { kind: 'person', isOwner: false, senderId: COORDINATOR, inboundChannel: 'phone', name: 'Coordinator' } as never;
  ctx.root = { kind: 'ask', id: rowId, sourceMessageId: rowId, conversationId: null };
  const text = (await assembleContext(AGENT, MODEL)).recallLane ?? '';
  endTurnContext(AGENT);
  return text;
};

describe('a live call waits for no embedder', () => {
  it('a call turn asks nothing of the embedder and scores no stored vectors', async () => {
    const rowId = callRow('the client wants the shoot moved up to the twelfth');
    // Whatever the seeding left queued, the turn itself must ask for nothing.
    searchSpy.mockClear();
    embedSpy.mockClear();
    const block = await callTurn(rowId);
    expect(block).toBe('');
    expect(embedSpy).not.toHaveBeenCalled();
    expect(searchSpy).not.toHaveBeenCalled();
  });

  it('an embedder that never answers costs a call turn nothing', async () => {
    // The embedder takes the request and never answers it: a call turn that asked nothing never waits.
    vi.stubGlobal('fetch', (_u: string, init: { signal: AbortSignal }) =>
      new Promise((_res, rej) => init.signal.addEventListener('abort', () => rej(new Error('aborted')))));
    const rowId = callRow('the client wants the shoot moved up to the twelfth case five');
    const started = Date.now();
    const block = await callTurn(rowId);
    expect(Date.now() - started).toBeLessThan(1000);
    expect(block).toBe('');
  }, 10_000);

  it('a dashboard turn keeps the ordinary recall: one ask of the embedder, no shorter deadline, the wide window', async () => {
    const rowId = insertMessage({ agentId: AGENT, role: 'user', channel: 'dashboard', content: 'the shoot moved up to the twelfth case three dashboard' }).id;
    const ctx = openTurnContext(AGENT);
    ctx.address = { kind: 'person', isOwner: true, inboundChannel: 'dashboard' } as never;
    ctx.root = { kind: 'ask', id: rowId, sourceMessageId: rowId, conversationId: null };
    const block = (await assembleContext(AGENT, MODEL)).recallLane ?? '';
    endTurnContext(AGENT);

    const asked = embedSpy.mock.calls.filter(([text]) => text.includes('case three dashboard'));
    expect(asked).toHaveLength(1);
    expect(asked[0][1]?.timeoutMs).toBeUndefined();
    expect(searchSpy.mock.calls.at(-1)![2].candidateRows).toBeUndefined();
    expect(block).toContain('Film permit');
  });
});
