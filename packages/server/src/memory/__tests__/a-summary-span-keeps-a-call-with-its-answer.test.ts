// A summary span keeps a call with its answer.
// The chunk cut is by size alone today, so a chunk can end on the row where the agent called a tool and the next
// start on the row holding the answer: the two halves then land in two different summaries. A tool answer row
// always travels with the chunk its call is in, however large that makes the chunk.
//
// A tool call and its answer are one span the summary pass must keep whole: a person's message stored
// between them may not let a view boundary cut between the call, the message and the answer. `groupTail`
// answers which rows stay together, and every boundary (`measureView`) rides its group edges.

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
  generateEmbedding: async () => new Float32Array([1, 0, 0, 0]),
  queueEmbedding: () => { /* not exercised */ },
  storeEmbedding: async () => { /* not exercised */ },
  refreshEmbedding: () => { /* not exercised */ },
}));
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => { /* not exercised */ } }));
vi.mock('../../tools/tool-docs.js', () => ({ measureAgentToolPayloadTokens: async () => 1000 }));

// The summariser's model call answers a short fixed summary; its size is never the reason a span is refused.
// The rest of the module is real, so window reads follow the seeded model row.
vi.mock('../../agent/model.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../agent/model.js')>()),
  callModel: async () => ({ content: 'a short fixed summary of the span', toolCalls: [], usage: {} }),
  getModelOutputCap: () => 4096,
}));

import { insertMessage } from '../message-store.js';
import { runMigrations } from '../../db/migrations.js';
import { chunkMessages, runLeafCompaction } from '../compaction.js';
import { measureView } from '../assembler.js';
import { freshTailHorizon, groupTail, splitIndexAtGroupEdge, tailTrimBlockGroups } from '../tail-horizon.js';
import { contextWindowPolicy } from '../budget.js';
import type { Message } from '@dojo/shared';

const AGENT = 'agent-pair';
const MODEL = 'writer-pair';
const db = (): Database.Database => mockDb.current!;

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  db().prepare("INSERT INTO providers (id, name, type, auth_type, base_url) VALUES ('p','P','openai-compatible','api_key','http://x')").run();
  db().prepare(
    `INSERT INTO models (id, provider_id, api_model_id, name, context_window, max_output_tokens, capabilities)
     VALUES (?, 'p', 'wp', 'Writer Pair', 128000, 4096, '["tools"]')`,
  ).run(MODEL);
  db().prepare("INSERT INTO agents (id, name, status, model_id, config) VALUES (?, 'Pair Tester', 'idle', ?, '{}')").run(AGENT, MODEL);
});
afterEach(() => {
  mockDb.current?.close();
  mockDb.current = null;
});

const use = (name: string, input: Record<string, unknown>, id = 'toolu_1'): string =>
  JSON.stringify([{ type: 'tool_use', id, name, input }]);
const result = (body: string, id = 'toolu_1', is_error = false): string =>
  JSON.stringify([{ type: 'tool_result', tool_use_id: id, content: body, ...(is_error ? { is_error } : {}) }]);
const held = (id: string, role: Message['role'], content: string): Message => ({
  id, agentId: AGENT, role, content,
  tokenCount: 60, modelId: null, cost: null, latencyMs: null, createdAt: '2026-10-15 07:44:37',
} as Message);

// More rows than the window's smallest fresh-tail cap, so the horizon's bounded read moves the front.
const POLICY = contextWindowPolicy(32_000, { toolPayloadTokens: 1000, maxOutputTokens: 4096 });
const BLOCK = tailTrimBlockGroups(POLICY.freshTailCount);

/** Store 60 rows at 400 tokens each: alternating plain rows, with a call, a person's message stored
 *  while the tool ran and the matching answer at `trioStart`, `trioStart + 1`, `trioStart + 2`
 *  (0-based). Returns the three trio seqs. */
const storeSixty = (trioStart: number): { call: number; person: number; answer: number } => {
  const seqs: number[] = [];
  for (let k = 0; k < 60; k++) {
    const row = k === trioStart
      ? insertMessage({ agentId: AGENT, role: 'assistant', lane: 'owner', content: use('supplier_quote', { item: 'boiler' }) })
      : k === trioStart + 1
        ? insertMessage({ agentId: AGENT, role: 'user', lane: 'owner', content: 'And the roof, while you are at it.' })
        : k === trioStart + 2
          ? insertMessage({ agentId: AGENT, role: 'tool', lane: 'owner', content: result('The boiler quote is 900.') })
          : insertMessage({ agentId: AGENT, role: k % 2 === 0 ? 'user' : 'assistant', lane: 'owner',
              content: `Yard log ${k}: crate, bay, weight, seal.` });
    seqs.push(row.seq);
  }
  db().prepare('UPDATE messages SET token_count = 400').run();
  return { call: seqs[trioStart], person: seqs[trioStart + 1], answer: seqs[trioStart + 2] };
};

describe('a summary span keeps a call with its answer', () => {
  it('a chunk is never cut between a call and its answer', () => {
    const chunks = chunkMessages([
      held('m1', 'user', 'How much is the boiler quote?'),
      held('m2', 'assistant', use('supplier_quote', { item: 'boiler' })),
      held('m3', 'tool', result('The boiler quote is 900.')),
    ], 100);
    expect(chunks.map((c) => c.map((m) => m.role))).toEqual([['user'], ['assistant', 'tool']]);
  });

  it("a chunk is never cut before a person's message stored while the tool ran", () => {
    const chunks = chunkMessages([
      held('p1', 'assistant', use('supplier_quote', { item: 'boiler' })),
      held('p2', 'user', 'And the roof, while you are at it.'),
      held('p3', 'tool', result('The boiler quote is 900.')),
    ], 100);
    expect(chunks.map((c) => c.map((m) => m.role))).toEqual([['assistant', 'user', 'tool']]);
  });

  it('a span too big for its writer is split between two row groups, never between a call and its answer', () => {
    const rows = [
      held('s1', 'user', 'How much is the boiler quote?'),
      held('s2', 'assistant', use('supplier_quote', { item: 'boiler' })),
      held('s3', 'tool', result('The boiler quote is 900.')),
      held('s4', 'assistant', 'The quote came in at 900.'),
    ];
    const at = splitIndexAtGroupEdge(rows);
    expect([rows.slice(0, at).map((m) => m.id), rows.slice(at).map((m) => m.id)]).toEqual([['s1'], ['s2', 's3', 's4']]);
    expect(splitIndexAtGroupEdge(rows.slice(1, 3)), 'one group is split in the plain middle').toBe(1);
  });

  it('after a summary pass a call and its answer are under the same summary', async () => {
    const ask = insertMessage({ agentId: AGENT, role: 'user', lane: 'owner', content: 'How much is the boiler quote?' });
    const call = insertMessage({ agentId: AGENT, role: 'assistant', lane: 'owner', content: use('supplier_quote', { item: 'boiler' }) });
    const answer = insertMessage({ agentId: AGENT, role: 'tool', lane: 'owner', content: result('The boiler quote is 900.') });
    insertMessage({ agentId: AGENT, role: 'assistant', lane: 'owner', content: 'The quote came in at 900.' });
    // The cut must fall where the test wants it whatever the chunk size is; the texts stay short, so the
    // writer is never refused for size.
    db().prepare('UPDATE messages SET token_count = 20000 WHERE id IN (?, ?, ?)').run(ask.id, call.id, answer.id);
    const { seq } = db().prepare('SELECT seq FROM messages WHERE id = ?').get(answer.id) as { seq: number };
    await runLeafCompaction(AGENT, MODEL, undefined, { floorRows: 1, throughSeq: seq });
    const summaryIdOf = (messageId: string): string | undefined =>
      (db().prepare('SELECT summary_id FROM summary_messages WHERE message_id = ?').get(messageId) as
        { summary_id: string } | undefined)?.summary_id;
    expect(summaryIdOf(call.id)).toBeTruthy();
    expect(summaryIdOf(answer.id)).toBeTruthy();
    expect(summaryIdOf(answer.id)).toBe(summaryIdOf(call.id));
  });

  it("groupTail keeps a person's message stored while the tool ran inside the call's group", () => {
    const groups = groupTail([
      held('g1', 'user', 'How much is the boiler quote?'),
      held('g2', 'assistant', use('supplier_quote', { item: 'boiler' })),
      held('g3', 'user', 'And the roof, while you are at it.'),
      held('g4', 'tool', result('The boiler quote is 900.')),
      held('g5', 'assistant', 'The quote came in at 900.'),
    ]);
    expect(groups.map((g) => g.messages.length)).toEqual([1, 3, 1]);
  });

  it('a call with no answer before the next assistant row stays a group of one', () => {
    const groups = groupTail([
      held('h1', 'assistant', use('supplier_quote', { item: 'boiler' })),
      held('h2', 'user', 'Any news on the quote?'),
      held('h3', 'assistant', 'Not yet.'),
    ]);
    expect(groups.map((g) => g.messages.length)).toEqual([1, 1, 1]);
  });

  it("a person's message stored while the tool ran stays with the call and its answer", async () => {
    // At most 20 rows, under the tail's smallest row cap (24): the tail front then reads every row at every
    // window, so a boundary can only fall where `groupTail` put a group edge.
    const fill = (n: number, first: number): void => {
      for (let k = 0; k < n; k++) {
        insertMessage({ agentId: AGENT, role: k % 2 === 0 ? 'user' : 'assistant', lane: 'owner',
          content: `Yard log ${first + k}: crate, bay, weight, seal.` });
      }
    };
    fill(7, 1);
    insertMessage({ agentId: AGENT, role: 'user', lane: 'owner', content: 'How much is the boiler quote?' });
    const call = insertMessage({ agentId: AGENT, role: 'assistant', lane: 'owner', content: use('supplier_quote', { item: 'boiler' }) });
    const person = insertMessage({ agentId: AGENT, role: 'user', lane: 'owner', content: 'And the roof, while you are at it.' });
    const answer = insertMessage({ agentId: AGENT, role: 'tool', lane: 'owner', content: result('The boiler quote is 900.') });
    insertMessage({ agentId: AGENT, role: 'assistant', lane: 'owner', content: 'The quote came in at 900.' });
    fill(8, 20);
    db().prepare('UPDATE messages SET token_count = 400').run();
    for (let w = 4_000; w <= 40_000; w += 1_000) {
      // A window whose room cannot even hold the system prompt assembles no view at all, boundaries included.
      const view = await measureView(AGENT, MODEL, { contextWindow: w }).catch(() => null);
      if (!view) continue;
      expect([call.seq, person.seq], `window ${w}: the view left on the call or the stored message`)
        .not.toContain(view.leavingThroughSeq);
      expect([person.seq, answer.seq], `window ${w}: the protected part started on the stored message or the answer`)
        .not.toContain(view.protectedFromSeq);
    }
  });

  it("the tail front never starts on the person's row stored while the tool ran", () => {
    const { call, person, answer } = storeSixty(2 * BLOCK - 1);
    for (let coverTokens = 400; coverTokens <= 24_000; coverTokens += 400) {
      const horizon = freshTailHorizon(AGENT, POLICY, coverTokens);
      expect([person, answer], `cover ${coverTokens}: the front landed on the stored message or the answer, call ${call} left out`)
        .not.toContain(horizon.keepFromSeq);
    }
  });

  it('the tail front never starts on an answer whose call it would leave out', () => {
    const { call, person, answer } = storeSixty(2 * BLOCK - 2);
    for (let coverTokens = 400; coverTokens <= 24_000; coverTokens += 400) {
      const horizon = freshTailHorizon(AGENT, POLICY, coverTokens);
      expect([person, answer], `cover ${coverTokens}: the front landed on the stored message or the answer, call ${call} left out`)
        .not.toContain(horizon.keepFromSeq);
    }
  });

  it('a window longer than 200 rows reads the whole span', () => {
    insertMessage({ agentId: AGENT, role: 'assistant', lane: 'owner', content: use('supplier_quote', { item: 'boiler' }) });
    let candidate = 0;
    for (let k = 0; k < 250; k++) {
      const row = insertMessage({ agentId: AGENT, role: 'user', lane: 'owner', content: `Yard log ${k}: crate, bay, weight, seal.` });
      if (k === 199) candidate = row.seq;
    }
    insertMessage({ agentId: AGENT, role: 'tool', lane: 'owner', content: result('The boiler quote is 900.') });
    for (let k = 0; k < 68; k++) {
      insertMessage({ agentId: AGENT, role: k % 2 === 0 ? 'user' : 'assistant', lane: 'owner',
        content: `Yard log ${250 + k}: crate, bay, weight, seal.` });
    }
    db().prepare('UPDATE messages SET token_count = 400').run();
    // 320 rows of 400 tokens: reading the newest 110 covers 44,000, so the candidate is the 201st row
    // past the boundary, more than the 200 rows the front may read to find its group.
    const horizon = freshTailHorizon(AGENT, POLICY, 44_000);
    expect(horizon.keepFromSeq).not.toBe(candidate);
    expect(horizon.unreadRows).toBe(0);
    expect(horizon.keepFromSeq).toBe(horizon.anchorSeq + 1);
  });

  it('a front that lands on a plain row stays there', () => {
    const { person, answer } = storeSixty(2 * BLOCK - 1);
    // Reading the newest 21 rows covers 8,400 tokens and the 20 older rows are left out (OFFSET 20), so the front is a plain row with no call open.
    const plain = (db().prepare('SELECT seq FROM messages ORDER BY seq LIMIT 1 OFFSET 20').get() as { seq: number }).seq;
    const horizon = freshTailHorizon(AGENT, POLICY, 8_400);
    expect(horizon.keepFromSeq).toBe(plain);
    expect(horizon.keepFromSeq).not.toBe(person);
    expect(horizon.keepFromSeq).not.toBe(answer);
  });

  it('the 60-row tail: no view boundary parts the call, the stored message and the answer', async () => {
    const { call, person, answer } = storeSixty(2 * BLOCK - 1);
    for (let w = 4_000; w <= 40_000; w += 1_000) {
      // A window whose room cannot even hold the system prompt assembles no view at all, boundaries included.
      const view = await measureView(AGENT, MODEL, { contextWindow: w }).catch(() => null);
      if (!view) continue;
      expect([call, person], `window ${w}: the view left on the call or the stored message`)
        .not.toContain(view.leavingThroughSeq);
      expect([person, answer], `window ${w}: the protected part started on the stored message or the answer`)
        .not.toContain(view.protectedFromSeq);
    }
  });
});
