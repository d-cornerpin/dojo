// A look's page and working rows are not part of the conversation: the main view's readers
// (the tail, the unsummarised walk, the in-view id set and the recall lane) never hold a row
// whose `origin_intent` is 'look' or 'look_work'. A look's own view reads its page by id,
// through a reader this filter does not touch, and holds its rules, its page and its pinned
// memories beside it, and nothing of the conversation.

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
import { renderRecallLane, renderRecalledBlock } from '../recall-lane.js';
import { insertEngineEventIfAbsent } from '../message-store.js';
import { assembleContext } from '../assembler.js';
import { openTurnContext, endTurnContext } from '../../agent/turn-context.js';
import { settleLook } from '../../services/look/look.js';

const AGENT = 'agent-look-view';
const MODEL = 'model-look-view';
const DAY_ONE = Date.parse('2026-08-30T18:00:00Z');
const PINNED_WORDS = 'PINNED-WORDS: text the owner before calling.';
const LOOK_RULES_TAIL = 'If nothing is worth doing, end with [no-reply].';

type Assembled = Awaited<ReturnType<typeof assembleContext>>;
type View = Assembled['messages'];
const textOf = (v: View): string => v.map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))).join('\n');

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

/** A pinned memory of this agent's, as the board view reads it. */
function seedVault(): void {
  mockDb.current!.prepare(
    `INSERT INTO vault_entries (id, agent_id, type, content, confidence, is_permanent, is_pinned, is_obsolete, created_at, updated_at)
     VALUES ('pin-look-view', ?, 'note', ?, 1.0, 1, 1, 0, datetime('now'), datetime('now'))`,
  ).run(AGENT, PINNED_WORDS);
}

/** A conversation the owner is partway through and a pinned memory: what a look must not pick up. */
function seedLookWorld(): void {
  row('user', 'book the dentist', 1);
  seedVault();
}

/** A look page, as the reaper writes it; its row id. */
function seedLookPage(what = 'what changed'): string {
  const page = insertEngineEventIfAbsent({
    agentId: AGENT, content: `[SOURCE: LOOK] PAGE-WORDS ${what}`, originIntent: 'look', work: null,
  });
  if (!page) throw new Error('the look page was not written');
  return page.id;
}

/** The look's own turn: the page is its trigger, the way the look's turn runs. */
function openLookTurn(pageId: string): void {
  const ctx = openTurnContext(AGENT);
  ctx.turnNumber = 9;
  ctx.triggerMessageId = pageId;
}

function assembled(pageId: string): Promise<Assembled> {
  openLookTurn(pageId);
  return assembleContext(AGENT, MODEL, {
    latestUserSource: null, isEngineTurn: true, engineIntent: 'look', engineEventKeepFullId: pageId,
  });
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
  endTurnContext(AGENT);
  vi.useRealTimers();
  mockDb.current?.close();
  mockDb.current = null;
});

/** The recall block for two hits: a look's working row and an ordinary row beside it. */
function recallBlockOfALookWorkingHit(): string | null {
  const lookWorking = row('assistant', 'He is at the dentist until three, LOOKWORDS.', 1);
  mockDb.current!.prepare("UPDATE messages SET origin_intent = 'look_work' WHERE id = ?").run(lookWorking);
  const ordinary = row('assistant', 'The dentist moved to Friday, PLAINWORDS.', 1);
  const render = renderRecallLane({
    agentId: AGENT, includeVault: false, excludeIds: new Set(),
    msgHits: [{ sourceId: lookWorking }, { sourceId: ordinary }],
    vaultHits: [], alreadyAnsweredAskIds: new Set(),
  });
  return render === null ? null : renderRecalledBlock(render.payload!);
}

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

  it('recall does not hold the look working row it was given as a hit', () => {
    expect(recallBlockOfALookWorkingHit()!).not.toContain('LOOKWORDS');
  });

  it('recall still holds the ordinary row it was given beside it', () => {
    expect(recallBlockOfALookWorkingHit()!).toContain('PLAINWORDS');
  });

  it("the look's view holds its rules, its page and its pinned memory", async () => {
    seedLookWorld();
    const seen = textOf((await assembled(seedLookPage())).messages);
    expect(seen).toContain('[LOOKS:');
    expect(seen).toContain('PAGE-WORDS');
    expect(seen, 'the pinned memory').toContain(PINNED_WORDS);
  });

  it("the look's rules say nobody on the page is waiting, and name the draft to prepare", async () => {
    seedLookWorld();
    expect(textOf((await assembled(seedLookPage())).messages))
      .toContain('Nobody on this page is waiting on you: prepare a draft for anyone who should hear back');
  });

  it("the look's view holds none of the conversation and no recall lane", async () => {
    seedLookWorld();
    const ctx = await assembled(seedLookPage());
    expect(textOf(ctx.messages)).not.toContain('book the dentist');
    expect(ctx.recallLane ?? '', 'no recall lane').toBe('');
  });

  it("the look's rules come before its page", async () => {
    seedLookWorld();
    const seen = textOf((await assembled(seedLookPage())).messages);
    expect(seen.indexOf('[LOOKS:')).toBeGreaterThanOrEqual(0);
    expect(seen.indexOf('[LOOKS:')).toBeLessThan(seen.indexOf('PAGE-WORDS'));
  });

  it('the same agent with no look intent is still assembled as a conversation', async () => {
    seedLookWorld();
    seedLookPage();
    const seen = textOf((await assembleContext(AGENT, MODEL)).messages);
    expect(seen, 'the conversation').toContain('book the dentist');
    expect(seen).not.toContain('[LOOKS:');
  });

  it("a settled look's turn leaves neither its page nor its answer in the main view", async () => {
    seedLookWorld();
    const pageId = seedLookPage();
    mockDb.current!.prepare(
      `INSERT INTO turns (agent_id, turn_number, exit_reason, ended_at, answered) VALUES (?, 9, 'no_reply_intended', datetime('now'), 0)`,
    ).run(AGENT);
    row('assistant', 'ALL-TAKEN-CARE-OF', 9);
    expect(textOf((await assembleContext(AGENT, MODEL)).messages), 'the answer is in the main view before the settle').toContain('ALL-TAKEN-CARE-OF');
    settleLook(AGENT, 9, pageId);
    const seen = textOf((await assembleContext(AGENT, MODEL)).messages);
    expect(seen, 'the conversation').toContain('book the dentist');
    expect(seen).not.toContain('PAGE-WORDS');
    expect(seen).not.toContain('ALL-TAKEN-CARE-OF');
  });

  it('two looks of different pages send the same text up to their rules', async () => {
    seedLookWorld();
    const before = textOf((await assembled(seedLookPage('what the mail brought'))).messages);
    endTurnContext(AGENT);
    const after = textOf((await assembled(seedLookPage('what the calendar holds'))).messages);
    expect(after, 'the rules are in the later look too').toContain(LOOK_RULES_TAIL);
    const through = (t: string): string => t.slice(0, t.indexOf(LOOK_RULES_TAIL) + LOOK_RULES_TAIL.length);
    expect(through(after), "a later look's cached part").toBe(through(before));
  });
});
