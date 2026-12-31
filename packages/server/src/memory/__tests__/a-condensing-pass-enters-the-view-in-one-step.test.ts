// The notes of one condensing pass enter the agent's view together, when the pass ends: while it runs
// the view is what it was before it, a pass cut short keeps the notes it finished, and no message is ever in neither
// the view nor a note. Through the real `checkAndCompact` and the real assembler on a migrated database; only the model that writes is scripted.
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
vi.mock('../../agent/v2/loop.js', () => ({ runV2Turn: vi.fn(async () => undefined) }));
vi.mock('../../tools/tool-docs.js', () => ({ measureAgentToolPayloadTokens: async () => 1000 }));
vi.mock('../../agent/local-model-fit.js', async (orig) => ({ ...(await orig<object>()), freeWriterWindowTokens: async () => Number.MAX_SAFE_INTEGER }));
/** What the writer does before it answers; it may refuse by returning ''. */
type Answer = (input: string, modelId: string) => Promise<string>;
const writer = vi.hoisted(() => ({ calls: 0, answer: null as unknown }));
vi.mock('../../agent/model.js', () => ({
  effectiveContextWindow: (w: number) => w, resolveNumCtx: () => ({ effective: null }),
  callModel: async (p: { modelId: string; messages: Array<{ content: string }> }) => {
    writer.calls++;
    return { content: await (writer.answer as Answer)(p.messages[0].content, p.modelId), toolCalls: [], usage: {}, stopReason: 'stop' };
  },
  getContextWindow: () => 32_000, getModelOutputCap: () => 4096, getProviderCeilingTokens: () => null,
}));

import { runMigrations } from '../../db/migrations.js';
import { insertMessage } from '../message-store.js';
import { assembleContext } from '../assembler.js';
import { checkAndCompact, type CompactionResult } from '../compaction.js';
import { replaceUncondensedPlaceholders } from '../out-of-view.js';
import { __resetSummaryWriterHealthForTests } from '../writer.js';
import { __resetBrakesForTests } from '../compaction-brakes.js';
import { __resetEstimateCacheForTests } from '../assembled-estimate-cache.js';
import { stoppedAgents } from '../../agent/shared-state.js';
import { stopAgent } from '../../agent/runtime.js';
import { STANDARD_WRITER_MODEL } from '../../services/local-standard.js';
import { longTalk } from './helpers/long-talk.js';

const AGENT = 'agent-one-step';
const OWN = 'model-own';
const T0 = Date.UTC(2026, 9, 1, 15, 0, 0);
const TOPICS = ['fence', 'car', 'school'];
const OLD_ROWS = 12;
const db = (): Database.Database => mockDb.current!;

/** Twelve older rows, three conversations taking turns, then six newer ones that stay in the live view. */
function freshBox(): void {
  mockDb.current?.close();
  mockDb.current = new Database(':memory:');
  __resetSummaryWriterHealthForTests(); __resetBrakesForTests(); __resetEstimateCacheForTests(); stoppedAgents.clear();
  runMigrations();
  db().prepare("INSERT INTO providers (id, name, type, auth_type, base_url) VALUES ('p-own', 'Own', 'openai-compatible', 'api_key', 'http://127.0.0.1:1/v1')").run();
  db().prepare(`INSERT INTO models (id, provider_id, api_model_id, name, context_window, max_output_tokens, capabilities, is_enabled, input_cost_per_m, output_cost_per_m)
    VALUES (?, 'p-own', 'own', 'Own', 32000, 4096, '["text","tools"]', 1, 1, 1)`).run(OWN);
  db().prepare("INSERT INTO agents (id, name, status, model_id, config) VALUES (?, 'Depot Keeper', 'idle', ?, '{}')").run(AGENT, OWN);
  for (let i = 0; i < OLD_ROWS + 6; i++) {
    const topic = i < OLD_ROWS ? TOPICS[i % 3] : 'today';
    const user = i < OLD_ROWS ? i % 6 < 3 : i % 2 === 0;
    const row = insertMessage({ agentId: AGENT, role: user ? 'user' : 'assistant', lane: 'owner', conversationId: `conv-${topic}`,
      senderId: user ? 'owner' : null, turnNumber: i + 1, content: longTalk(`[row ${i + 1}] about the ${topic}.`) });
    db().prepare('UPDATE messages SET created_at = ? WHERE seq = ?').run(T0 + i * 60_000, row.seq);
  }
}

const noteOn = (input: string): string => `Note on the ${TOPICS.find((t) => input.includes(`about the ${t}`))}: it was agreed.`;
const condense = (abortSignal?: AbortSignal): Promise<CompactionResult> => {
  const throughSeq = (db().prepare('SELECT seq FROM messages WHERE content LIKE ?').get(`[row ${OLD_ROWS}]%`) as { seq: number }).seq;
  return checkAndCompact(AGENT, OWN, 32_000, { leaving: { cause: 'full', throughSeq, rowsLeaving: OLD_ROWS }, abortSignal });
};
const view = async (): Promise<string> => { const v = await assembleContext(AGENT, OWN); return JSON.stringify([v.systemPrompt, v.messages]); };
/** A note's id is drawn when it is stored; everything else in the view comes from the conversation. */
const withoutIds = (shown: string): string => shown.replace(/sum_[0-9a-f-]{36}/g, 'sum_x');
const notes = (): Array<{ kind: string; content: string }> =>
  db().prepare('SELECT kind, content FROM summaries ORDER BY earliest_at').all() as Array<{ kind: string; content: string }>;
/** Rows neither in `shown` nor covered by a note that is itself in it. */
function lostRows(shown: string): string[] {
  const rows = db().prepare("SELECT id, content FROM messages WHERE content LIKE '[row %'").all() as Array<{ id: string; content: string }>;
  const covers = db().prepare('SELECT s.content FROM summary_messages sm JOIN summaries s ON s.id = sm.summary_id WHERE sm.message_id = ?').pluck();
  return rows.map((r) => ({ id: r.id, marker: /^\[row \d+\]/.exec(r.content)![0] }))
    .filter((r) => !shown.includes(r.marker) && !(covers.all(r.id) as string[]).some((c) => shown.includes(c.slice(0, 40)))).map((r) => r.marker);
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: T0 + 3_600_000 });
  Object.assign(writer, { calls: 0, answer: async (input: string) => noteOn(input) });
  freshBox();
});
afterEach(() => { vi.useRealTimers(); stoppedAgents.clear(); mockDb.current?.close(); mockDb.current = null; });

/** Answers as the writer does, keeping the view each call was made under. */
function watchViews(answer: Answer): string[] {
  const seen: string[] = [];
  writer.answer = async (input: string, modelId: string) => { seen.push(await view()); return answer(input, modelId); };
  return seen;
}

describe('the notes of one condensing pass enter the view in one step', () => {
  it('the view is byte for byte the same until the pass ends, then holds every note', async () => {
    const before = await view();
    expect(lostRows(before)).toEqual([]);
    const during = watchViews(async (input) => noteOn(input));
    expect((await condense()).leafCreated).toBe(3);
    expect(during).toEqual([before, before, before]);
    const after = await view();
    for (const t of TOPICS) expect(after).toContain(`Note on the ${t}`);
    expect(after).not.toContain('[row 1]');
    expect(lostRows(after)).toEqual([]);
  });

  it('a second writer takes what the first would not: the first one\'s notes wait for it', async () => {
    db().prepare("INSERT INTO providers (id, name, type, auth_type, base_url) VALUES ('p-small', 'Small', 'ollama', 'none', 'http://127.0.0.1:1')").run();
    db().prepare(`INSERT INTO models (id, provider_id, api_model_id, name, context_window, max_output_tokens, capabilities, is_enabled, input_cost_per_m, output_cost_per_m)
      VALUES ('model-small', 'p-small', ?, 'Small', 32000, 4096, '["text","tools"]', 1, 0, 0)`).run(STANDARD_WRITER_MODEL.tag);
    const before = await view();
    const asked: string[] = [];
    const during = watchViews(async (input, modelId) => {
      asked.push(`${modelId}: ${noteOn(input)}`);
      return modelId === OWN && input.includes('about the fence') ? '' : noteOn(input);
    });
    expect((await condense()).leafCreated).toBe(3);
    expect(asked.filter((a) => a.startsWith('model-small')), 'only the refused span is asked again').toEqual(['model-small: Note on the fence: it was agreed.']);
    expect(new Set(during)).toEqual(new Set([before]));
    expect(notes().map((s) => s.kind)).toEqual(['leaf', 'leaf', 'leaf']);
    expect(lostRows(await view())).toEqual([]);
  });

  it('the same conversation gives the same view', async () => {
    await condense();
    const first = withoutIds(await view());
    freshBox();
    await condense();
    expect(withoutIds(await view())).toBe(first);
  });
});

describe('a pass that does not reach its end', () => {
  it('the owner presses Stop: the finished notes are kept, and only the piece that was cut is written later', async () => {
    const before = await view();
    const during = watchViews(async (input) => {
      if (writer.calls === 3) { stopAgent(AGENT); throw new Error('the call was cut'); }
      return noteOn(input);
    });
    expect((await condense()).leafCreated).toBe(2);
    expect(during).toEqual([before, before, before]);
    expect(notes().map((s) => s.kind).sort()).toEqual(['leaf', 'leaf', 'uncondensed']);
    expect(lostRows(await view())).toEqual([]);

    stoppedAgents.clear();
    Object.assign(writer, { calls: 0, answer: async (input: string) => noteOn(input) });
    await replaceUncondensedPlaceholders(AGENT);
    expect(writer.calls, 'no finished piece is asked for twice').toBe(1);
    expect(notes().map((s) => s.kind)).toEqual(['leaf', 'leaf', 'leaf']);
  });

  it('the owner presses Stop before any note is finished: the view is as it was', async () => {
    const before = await view();
    writer.answer = async () => { stopAgent(AGENT); throw new Error('the call was cut'); };
    expect((await condense()).leafCreated).toBe(0);
    expect(await view()).toBe(before);
    expect(notes()).toEqual([]);
  });

  it('the store fails in the middle of the one step: nothing of the pass is in the view', async () => {
    const before = await view();
    db().exec("CREATE TRIGGER no_cover BEFORE UPDATE OF kind ON summaries BEGIN SELECT RAISE(ABORT, 'disk full'); END");
    writer.answer = async (input: string) => (input.includes('about the fence') ? '' : noteOn(input));
    await expect(condense()).rejects.toThrow('disk full');
    expect(await view()).toBe(before);
  });

  it('its time runs out after two notes: both are kept and a short note stands for the rest', async () => {
    const limit = new AbortController();
    writer.answer = async (input: string) => {
      if (writer.calls === 3) { limit.abort(); throw new Error('the call was cut'); }
      return noteOn(input);
    };
    expect((await condense(limit.signal)).leafCreated).toBe(2);
    expect(notes().map((s) => s.kind).sort()).toEqual(['leaf', 'leaf', 'uncondensed']);
    expect(lostRows(await view())).toEqual([]);
  });

  it('one note that cannot be stored does not lose the others', async () => {
    db().exec("CREATE TRIGGER no_car BEFORE INSERT ON summaries WHEN NEW.content LIKE 'Note on the car%' BEGIN SELECT RAISE(ABORT, 'refused'); END");
    expect((await condense()).leafCreated).toBe(2);
    expect(notes().map((s) => s.kind).sort()).toEqual(['leaf', 'leaf', 'uncondensed']);
    expect(lostRows(await view())).toEqual([]);
  });
});
