// t149 F3 — THE OWNER'S STOP DURING A BACKGROUND SUMMARY IS NOT A SUMMARY WRITER'S FAILURE.
//
// Live (walk, L140-10/L140-18): Stop pressed while a placeholder replacement was mid-call. Stop
// reaches every provider call the agent has in flight through the registry (T83 — owner ruling 9,
// "stop stops everything"), so the summary's call was cut, correctly. But the summary code knew only
// the CALLER's signal, which Stop never touches, so it read the cut as the writer failing: it marked
// that writer "not answering", walked on to the next, which the stop fence refused at the door, marked
// that one too — every enabled model, a dozen log lines — and then filed a "compaction is failing"
// defect. After the stop nothing could write a summary until a person happened to speak.
//
// THE DOORS: the real `stopAgent`, the real `callModel` (registry, fence, ollama transport) against
// a stub endpoint that hangs the first writer, the real placeholder replacement.
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => {
    if (!mockDb.current) throw new Error('test DB not initialized');
    return mockDb.current;
  },
  closeDb: vi.fn(),
  getDbPath: () => ':memory:',
}));
vi.mock('../embeddings.js', () => ({
  generateEmbedding: async () => new Float32Array([1, 0, 0, 0]),
  queueEmbedding: () => { /* not exercised */ },
  storeEmbedding: async () => { /* not exercised */ },
  refreshEmbedding: () => { /* not exercised */ },
}));
const owner = vi.hoisted(() => ({ cards: [] as Array<{ type?: string; code?: string }> }));
vi.mock('../../gateway/ws.js', () => ({
  broadcast: (e: { type?: string; code?: string }) => { owner.cards.push(e); },
  stampPersistedRow: (e: unknown) => e,
}));
vi.mock('../../vault/archive.js', () => ({
  archiveMessagesBeforeCompaction: vi.fn(() => 'archive-1'),
  isDreamerIgnored: vi.fn(() => false),
  getArchiveHighWaterMark: vi.fn(() => null),
}));
vi.mock('../../agent/v2/loop.js', () => ({ runV2Turn: vi.fn(async () => undefined) }));
vi.mock('../../tools/tool-docs.js', () => ({ measureAgentToolPayloadTokens: async () => 1000 }));
// The REAL callModel, only watched: which writers were actually asked.
const dialed = vi.hoisted(() => ({ models: [] as string[] }));
vi.mock('../../agent/model.js', async () => {
  const actual = await vi.importActual<typeof import('../../agent/model.js')>('../../agent/model.js');
  return {
    ...actual,
    callModel: (p: Parameters<typeof actual.callModel>[0]) => { dialed.models.push(p.modelId); return actual.callModel(p); },
  };
});

import { replaceUncondensedPlaceholders, writeUncondensedPlaceholders } from '../out-of-view.js';
import { checkAndCompact, leavingViewPass } from '../compaction.js';
import { compactionIsBraked } from '../compaction-brakes.js';
import { eligibleSummaryWriters, summaryWriterCandidates, __resetSummaryWriterHealthForTests } from '../writer.js';
import { insertMessage } from '../message-store.js';
import { runMigrations } from '../../db/migrations.js';
import { STANDARD_WRITER_MODEL } from '../../services/local-standard.js';
import { stoppedAgents, stopFencedRuns, activeAbortControllers, backgroundDrains } from '../../agent/shared-state.js';
import { clearClientCache } from '../../agent/model.js';
import { __resetBrakesForTests } from '../compaction-brakes.js';
import { __resetBreakersForTests } from '../../providers/billing-breaker.js';
import { stopAgent } from '../../agent/runtime.js';
import { longTalk } from './helpers/long-talk.js';

// t268 round 5: whether the small writer fits the box's memory is not this file's question.
vi.mock('../../agent/local-model-fit.js', async (orig) => ({ ...(await orig<object>()), freeWriterWindowTokens: async () => Number.MAX_SAFE_INTEGER }));

const AGENT = 'agent-t149-stop';
const OWN = 'model-t149-own';
/** t268 round 5 (edited): after the agent's own model, the one fallback is the Dojo's small local writer — SECOND.
 *  THIRD is an enabled model nobody chose for summaries: it is never in the order. */
const SECOND = 'model-t149-second';
const THIRD = 'model-t149-third';
const db = (): Database.Database => mockDb.current!;

let server: http.Server;
let stubUrl = '';
/** 'hang' leaves the call in flight (headers, then silence); 'answer' replies with a summary. */
let ownMode: 'hang' | 'answer' = 'hang';
let openResponses: http.ServerResponse[] = [];
let wire: string[] = [];
/** Resolves when the first writer's call reaches the stub; the suite's hang detector bounds the wait. */
let ownArrived: Promise<void> = Promise.resolve();
let markOwnArrived = (): void => {};

beforeAll(async () => {
  server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += String(c); });
    req.on('end', () => {
      const model = (JSON.parse(raw || '{}') as { model?: string }).model ?? '';
      wire.push(model);
      if (model === 'own') markOwnArrived();
      res.writeHead(200, { 'content-type': 'application/x-ndjson' });
      if (model === 'own' && ownMode === 'hang') { openResponses.push(res); return; }
      res.write(`${JSON.stringify({ message: { role: 'assistant', content: 'The crew counted the depot and filed the manifests.' } })}\n`);
      res.end(`${JSON.stringify({ done: true, done_reason: 'stop', prompt_eval_count: 30, eval_count: 12 })}\n`);
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  stubUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  for (const r of openResponses) { try { r.end(); } catch { /* gone */ } }
  await new Promise<void>((r) => server.close(() => r()));
});

beforeEach(() => {
  clearClientCache();
  ownMode = 'hang'; openResponses = []; wire = [];
  ownArrived = new Promise((r) => { markOwnArrived = r; });
  dialed.models.length = 0; owner.cards.length = 0;
  backgroundDrains.clear(); stoppedAgents.clear(); stopFencedRuns.clear(); activeAbortControllers.clear();
  __resetBrakesForTests(); __resetBreakersForTests(); __resetSummaryWriterHealthForTests();
  mockDb.current = new Database(':memory:');
  runMigrations();
  const prov = db().prepare("INSERT INTO providers (id, name, type, base_url, auth_type, is_validated) VALUES (?, ?, 'ollama', ?, 'none', 1)");
  for (const p of ['p-dojo', 'p-own', 'p-third']) prov.run(p, p, stubUrl);   // p-dojo: the box's own local Ollama (listed first)
  const model = db().prepare(
    `INSERT INTO models (id, provider_id, api_model_id, name, context_window, max_output_tokens, capabilities, is_enabled, input_cost_per_m, output_cost_per_m)
     VALUES (?, ?, ?, ?, 32000, 4096, '["text","tools"]', 1, ?, 0)`,
  );
  model.run(OWN, 'p-own', 'own', 'Own', 3);
  model.run(SECOND, 'p-dojo', STANDARD_WRITER_MODEL.tag, 'Second', 0.1);   // the small writer, on this box's local Ollama
  model.run(THIRD, 'p-third', 'third', 'Third', 0.2);
  db().prepare("INSERT INTO agents (id, name, status, model_id, config) VALUES (?, 'Depot Reader', 'idle', ?, '{}')").run(AGENT, OWN);
  for (let t = 1; t <= 8; t++) {
    insertMessage({ agentId: AGENT, role: 'user', lane: 'owner', senderId: 'owner', content: `[u${t}] Which bay is the next crate for?`, turnNumber: t });
    insertMessage({ agentId: AGENT, role: 'assistant', lane: 'owner', content: longTalk(`[a${t}] Bay four, beside the ramp.`), turnNumber: t });
  }
  const through = (db().prepare('SELECT MAX(seq) AS s FROM messages WHERE agent_id = ?').get(AGENT) as { s: number }).s;
  expect(writeUncondensedPlaceholders(AGENT, through), 'precondition: rows under placeholder notes').toBeGreaterThan(0);
});
afterEach(() => {
  for (const set of activeAbortControllers.values()) for (const c of set) c.abort();   // nothing in flight outlives the database
  for (const r of openResponses) { try { r.end(); } catch { /* gone */ } }
  stoppedAgents.clear(); stopFencedRuns.clear(); activeAbortControllers.clear();
  mockDb.current?.close();
  mockDb.current = null;
});

const placeholders = (): number =>
  (db().prepare("SELECT COUNT(*) AS n FROM summaries WHERE agent_id = ? AND kind = 'uncondensed'").get(AGENT) as { n: number }).n;
const untilInFlight = (): Promise<void> => ownArrived;

describe('t149 F3 — Stop during a background summary', () => {
  it('cuts the call, marks no writer failed, walks no further and files no defect; the replacement resumes on its own later path', async () => {
    const run = replaceUncondensedPlaceholders(AGENT);
    await untilInFlight();

    stopAgent(AGENT);                                   // the owner presses Stop — the real door
    await run;

    // The stop cut the in-flight call and nothing after it was asked.
    expect(dialed.models, 'after the cut call, no other writer was walked to').toEqual([OWN]);
    // No writer is marked: every candidate is still eligible, for this agent and for others.
    const all = summaryWriterCandidates(OWN);
    expect(all).toEqual([OWN, SECOND]);
    expect(eligibleSummaryWriters(OWN, AGENT)).toEqual(all);
    expect(eligibleSummaryWriters(OWN, 'another-agent')).toEqual(all);
    // No "compaction is failing" card: the owner stopping the agent is not a defect.
    expect(owner.cards.filter((c) => c.code === 'COMPACTION_FAILING')).toEqual([]);
    expect(placeholders(), 'the notes stand; nothing was lost').toBeGreaterThan(0);

    // LATER: a person speaks (lifts the stop), the very same replacement runs and the first
    // writer is used again — nothing waited for a reset.
    stoppedAgents.delete(AGENT); stopFencedRuns.delete(AGENT);
    ownMode = 'answer';
    await replaceUncondensedPlaceholders(AGENT);
    expect(dialed.models.slice(1)[0]).toBe(OWN);
    expect(placeholders(), 'the notes were replaced by real summaries').toBe(0);
  });

  it('CONTROL: a writer that genuinely fails (answers 500) is still passed over', async () => {
    // The stub answers 'own' with an empty body: a real writer failure, no Stop involved.
    ownMode = 'answer';
    const failing = http.createServer((_req, res) => { res.writeHead(500); res.end('boom'); });
    await new Promise<void>((r) => failing.listen(0, '127.0.0.1', r));
    db().prepare('UPDATE providers SET base_url = ? WHERE id = ?').run(`http://127.0.0.1:${(failing.address() as AddressInfo).port}`, 'p-own');
    clearClientCache();
    try {
      await replaceUncondensedPlaceholders(AGENT);
    } finally { await new Promise<void>((r) => failing.close(() => r())); }
    expect(eligibleSummaryWriters(OWN, AGENT)).not.toContain(OWN);
    expect(placeholders(), 'the next writer replaced the note').toBe(0);
  });
});

describe('t149 round 4 — a pass the owner\'s Stop ended is not an outcome', () => {
  /** A conversation long enough that a window of 8,000 has rows outside its newest 24. */
  function longConversation(): void {
    for (let t = 9; t <= 40; t++) {
      insertMessage({ agentId: AGENT, role: 'user', lane: 'owner', senderId: 'owner', content: `[u${t}] Which bay is the next crate for?`, turnNumber: t });
      insertMessage({ agentId: AGENT, role: 'assistant', lane: 'owner', content: longTalk(`[a${t}] Bay four, beside the ramp.`), turnNumber: t });
    }
  }
  const stopDuring = async (pass: () => Promise<unknown>): Promise<void> => {
    const run = pass();
    await untilInFlight();
    stopAgent(AGENT);
    await run;
  };

  it('Stop during the pressure pass arms no low-yield brake and no defect; writer health is untouched and the next pass runs at once', async () => {
    longConversation();
    await stopDuring(() => checkAndCompact(AGENT, OWN, 8_000, { force: true }));
    expect(compactionIsBraked(AGENT, true), 'no 15-minute wait behind a Stop').toBe(false);
    expect(compactionIsBraked(AGENT, false)).toBe(false);
    expect(owner.cards.filter((c) => c.code === 'COMPACTION_FAILING')).toEqual([]);
    const all = summaryWriterCandidates(OWN);
    expect(eligibleSummaryWriters(OWN, AGENT), 'no writer marked').toEqual(all);
    // The person speaks again (the stop is lifted) and the very next pass writes.
    stoppedAgents.delete(AGENT); stopFencedRuns.delete(AGENT);
    ownMode = 'answer';
    const next = await checkAndCompact(AGENT, OWN, 8_000, { force: true });
    expect(next.leafCreated, 'the next pass ran').toBeGreaterThan(0);
  });

  it('Stop during a leaving-view pass: the same', async () => {
    longConversation();
    const through = (db().prepare('SELECT MAX(seq) AS s FROM messages WHERE agent_id = ?').get(AGENT) as { s: number }).s - 64;
    await stopDuring(() => checkAndCompact(AGENT, OWN, 128_000, { leaving: { cause: 'ceiling', throughSeq: through, rowsLeaving: 30 } }));
    expect(compactionIsBraked(AGENT, false), 'no routine brake behind a Stop').toBe(false);
    expect(owner.cards.filter((c) => c.code === 'COMPACTION_FAILING')).toEqual([]);
    expect(eligibleSummaryWriters(OWN, AGENT)).toEqual(summaryWriterCandidates(OWN));
  });
});
