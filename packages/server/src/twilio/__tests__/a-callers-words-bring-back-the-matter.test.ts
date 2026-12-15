// ════════════════════════════════════════════════════════════════════════════════════
// A live phone call must not sit in silence while a local embedder wakes up.
//
// The recall lane of a call turn scores a smaller window of stored vectors and asks the embedder for the
// question under a shorter deadline, so a cold or busy embedder costs the caller a moment instead of the
// default half minute. The vault and its matter siblings are read as on any turn, and what was said on the
// call still brings back the matter; a dashboard turn keeps the wide window and the default deadline.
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
const OWNER = '+15550009999';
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

describe('the recall lane of a live call', () => {
  it("the caller's words still bring back the matter", async () => {
    const block = await callTurn(callRow('the client wants the shoot moved up to the twelfth'));
    expect(block).toContain('Film permit');
    expect(block).toContain('Location booking');
    expect(block).toContain('Talent contract');
  });

  it('a live call scores a smaller window of the stored vectors', async () => {
    await callTurn(callRow('the client wants the shoot moved up to the twelfth case two'));
    expect(searchSpy.mock.calls.at(-1)![2].candidateRows).toBe(20_000);
  });

  it('a live call asks the embedder with a shorter deadline; a dashboard turn keeps the default one', async () => {
    await callTurn(callRow('the client wants the shoot moved up to the twelfth case three'));
    const askedOnCall = embedSpy.mock.calls.filter(([text]) => text.includes('case three'));
    expect(askedOnCall).toHaveLength(1);
    expect(askedOnCall[0][1]).toMatchObject({ timeoutMs: 1500 });

    const rowId = insertMessage({ agentId: AGENT, role: 'user', channel: 'dashboard', content: 'the shoot moved up to the twelfth case three dashboard' }).id;
    const ctx = openTurnContext(AGENT);
    ctx.address = { kind: 'person', isOwner: true, inboundChannel: 'dashboard' } as never;
    ctx.root = { kind: 'ask', id: rowId, sourceMessageId: rowId, conversationId: null };
    await assembleContext(AGENT, MODEL);
    endTurnContext(AGENT);

    const askedOnDashboard = embedSpy.mock.calls.filter(([text]) => text.includes('case three dashboard'));
    expect(askedOnDashboard).toHaveLength(1);
    expect(askedOnDashboard[0][1]?.timeoutMs).toBeUndefined();
    expect(searchSpy.mock.calls.at(-1)![2].candidateRows).toBeUndefined();
  });

  it('an outbound call to the owner is searched by its purpose and still brings the matter back', async () => {
    const rowId = insertMessage({
      agentId: AGENT, role: 'user', channel: 'phone', senderId: OWNER, authorized: true,
      content: '[SOURCE: PHONE CALL FROM Owner]\n\nHello?\n\nCall SID: CA1\nTo: +15550009999\n'
        + 'Direction: outbound\nTheir Name: Owner\nPurpose: permit decision\nCallback: +15550003333',
    }).id;
    const ctx = openTurnContext(AGENT);
    ctx.address = { kind: 'person', isOwner: true, inboundChannel: 'phone' } as never;
    ctx.root = { kind: 'ask', id: rowId, sourceMessageId: rowId, conversationId: null };
    const block = (await assembleContext(AGENT, MODEL)).recallLane ?? '';
    endTurnContext(AGENT);
    expect(block).toContain('Film permit');
  });

  it('an embedder that does not answer leaves the caller waiting seconds, not the default half minute', async () => {
    // The embedder takes the request and never answers it: only the abort ends the wait.
    vi.stubGlobal('fetch', (_u: string, init: { signal: AbortSignal }) =>
      new Promise((_res, rej) => init.signal.addEventListener('abort', () => rej(new Error('aborted')))));
    const rowId = callRow('the client wants the shoot moved up to the twelfth case five');
    const started = Date.now();
    const block = await callTurn(rowId);
    expect(Date.now() - started).toBeLessThan(3000);
    expect(block).not.toContain('Film permit');
  }, 10_000);
});
