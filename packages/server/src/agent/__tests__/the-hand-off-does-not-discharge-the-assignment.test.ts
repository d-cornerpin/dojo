// UX-REPAIR ROUND 11 · T43 leg (c), THROUGH THE DOOR — the transport half.
//
// The spine half (`repointJoinPieceToHandOff` and every refusal it makes) is
// `work/__tests__/a-hand-off-repoints-the-join-edge.test.ts`. This file drives the REAL
// `deliverA2AMessage` and pins the three things only the transport can answer:
//
//   1. the DECLARATION — `send_to_agent` advertises `hands_off_thread`, optional, so a model
//      that passes it is not met with the engine's unknown-argument warning (which is what
//      W30 measured when it tried the undeclared form);
//   2. the DECISION MOMENT — the ASSIGN footer, the one text the assignee reads while
//      deciding what to do with the work, says the affordance exists;
//   3. the REPLY that does NOT settle — herald's hand-off note leaves her piece outstanding
//      and moves the edge onto courier's thread, while a plain ANSWER on the same shape settles
//      it exactly as it does today (the 341-case flow, byte-identical).

import { describe, it, expect, beforeEach, vi } from 'vitest';
import Database from 'better-sqlite3';

// Same measured reason as the sibling join tests: the first clause in a file that imports
// `a2a-transport.js` pays the migration chain plus that module's whole import graph.
vi.setConfig({ testTimeout: 20_000 });

const mockDb: { current: Database.Database | null } = { current: null };

vi.mock('../../db/connection.js', async () => {
  const os = await import('node:os');
  const path = await import('node:path');
  return {
    getDb: () => {
      if (!mockDb.current) throw new Error('test DB not initialized');
      return mockDb.current;
    },
    closeDb: vi.fn(),
    getDbPath: () => path.join((process.env.DOJO_TEST_HOME_ROOT || os.tmpdir()), 'dojo-a2a-handoff-test', 'dojo.db'),
  };
});

const broadcast = vi.hoisted(() => vi.fn());
vi.mock('../../gateway/ws.js', () => ({ broadcast }));
vi.mock('../../memory/embeddings.js', () => ({
  generateEmbedding: vi.fn(async () => {
    const v = new Float32Array(8);
    for (let i = 0; i < 8; i++) v[i] = i + 1;
    return v;
  }),
  queueEmbedding: vi.fn(),
}));
vi.mock('../../config/platform.js', () => ({
  isPrimaryAgent: () => false, isPMAgent: () => false, isHealerAgent: () => false,
  isDreamerAgent: () => false, isSystemServiceAgent: () => false, getOwnerName: () => 'Owner', getPrimaryAgentId: () => 'primary',
}));
const handleMessage = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('../runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage }) }));
vi.mock('../../memory/conversations.js', () => ({
  resolveOrCreateConversation: vi.fn(() => 'conv-1'),
}));

/** Every inbound body the transport composed, in order — this is where the footer lives. */
const persistedBodies = vi.hoisted(() => [] as string[]);
vi.mock('../../memory/message-store.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../memory/message-store.js')>()),
  insertMessageIfAbsent: vi.fn((m: { content?: string }) => {
    persistedBodies.push(m.content ?? '');
    return {
      seq: persistedBodies.length, id: 'stub', lane: 'a2a', displayKind: 'a2a',
      displayTier: 'agent-only', tokenCount: 1,
      createdAt: '2026-08-15 00:00:00', sentAt: Date.now(),
    };
  }),
}));

/** The assignee's Key-1 close request. A hand-off must NOT file one — the work is not done.
 *  Mocked WITHOUT `importOriginal`: `tracker/tools.js` drags in the Google auth graph, which
 *  reaches back into `gateway/ws.js` while this file's own mock of it is still initializing.
 *  `a2a-transport.ts` imports exactly one name from this module, dynamically, so a bare
 *  factory is the whole contract. */
const fileAssignDeliverableCloseRequest = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('../../tracker/tools.js', () => ({ fileAssignDeliverableCloseRequest }));

import { runMigrations } from '../../db/migrations.js';
import {
  openAsk, claimAsk, openDelegationJoin, findJoinChildByThread, joinState, THREAD_HOP_CAP,
} from '../../work/store.js';
import { writeAssignee } from '../../work/row-authority.js';
import { deliverA2AMessage } from '../a2a-transport.js';
// `agent/tools/definitions.ts` is deliberately NOT imported here: it pulls the Google and
// Microsoft definition modules, whose graph reaches `gateway/ws.js` while this file's mock of
// it is still initializing. The declaration clauses live beside the declaration, in
// `agent/tools/__tests__/the-hand-off-argument-is-declared.test.ts`.

const OWNER_AGENT = 'harnessbot';
const PUNTER = 'herald';
const DOER = 'courier';
const T_ASSIGN = 'thread-aaaaaaaa-1111';
const T_HANDOFF = 'thread-bbbbbbbb-2222';

const workRow = (id: string): Record<string, unknown> =>
  mockDb.current!.prepare('SELECT * FROM work WHERE id = ?').get(id) as Record<string, unknown>;

async function deliver(over: Record<string, unknown>) {
  return deliverA2AMessage({
    intent: 'ANSWER' as never,
    threadId: T_ASSIGN,
    requiresResponse: false,
    payload: `I have passed this to Courier, he has the web tools for it.`,
    toAgent: OWNER_AGENT,
    fromAgent: PUNTER,
    ...over,
  } as never);
}

/** The state the incident opens in: HarnessBot's ask, delegated to herald on T_ASSIGN. */
function seedJoin(opts: { hopCount?: number } = {}): { parent: string; childId: string } {
  mockDb.current!.prepare(
    `INSERT INTO messages (id, agent_id, role, content, lane, channel, conversation_id, created_at, seq)
     VALUES ('m-ask', ?, 'user', 'compare the two options for me', 'owner', 'dashboard', 'conv-1', ?, NULL)`,
  ).run(OWNER_AGENT, Date.now());
  const parent = openAsk({
    agentId: OWNER_AGENT, messageId: 'm-ask', conversationId: 'conv-1', requesterId: 'owner',
    openedAt: Date.now(), title: 'compare the two options',
  });
  claimAsk(parent, OWNER_AGENT);
  openDelegationJoin({
    parentWorkId: parent, agentId: OWNER_AGENT, replyConversationId: 'conv-1',
    ttlAt: Date.now() + 60 * 60_000,
    threads: [{ threadId: T_ASSIGN, assigneeAgent: PUNTER, intent: 'ASSIGN', hopCount: opts.hopCount ?? 1 }],
  });
  // ⚠ t109 FIX ROUND 1 — THE DELIVERY CLOCK IS PART OF THE FIXTURE NOW. The hop cap ages
  // against `a2a_threads.updated_at`, the only column no non-delivery writer touches (the
  // argument is at `work/store.ts`'s `threadHopCountInWindow`). A spine row carrying a hop
  // count with NO thread row is a state production cannot reach — `ensureThread` runs at the
  // top of every delivery and the purge spares any thread with a live `work` row — so without
  // this row the fixture asserted the cap against a clock that said "never delivered", the
  // count aged to zero, and the HOP CAP clause below passed or failed for the wrong reason.
  // `datetime('now')`: this thread was just delivered on, which is what a hop count means.
  mockDb.current!.prepare(
    `INSERT OR REPLACE INTO a2a_threads (thread_id, hop_count, last_sender, created_at, updated_at)
     VALUES (?, ?, ?, datetime('now'), datetime('now'))`,
  ).run(T_ASSIGN, opts.hopCount ?? 1, OWNER_AGENT);
  return { parent, childId: findJoinChildByThread(OWNER_AGENT, T_ASSIGN)!.id };
}

/** Herald's own ASSIGN to courier — the send whose thread id the hand-off argument names. It is
 *  seeded directly because this fixture stubs the message writer. */
function seedHandOffSend(over: Record<string, unknown> = {}): void {
  const r = {
    id: `m-${Math.random().toString(36).slice(2)}`, agent_id: DOER, role: 'user',
    content: `[A2A:ASSIGN thread:bbbbbbbb from:Herald] please research the two options`,
    lane: 'a2a', source_agent_id: PUNTER, a2a_thread_id: T_HANDOFF, a2a_intent: 'ASSIGN',
    created_at: Date.now(), ...over,
  };
  const cols = Object.keys(r);
  mockDb.current!.prepare(
    `INSERT INTO messages (${cols.join(', ')}) VALUES (${cols.map((c) => '@' + c).join(', ')})`,
  ).run(r);
}

beforeEach(() => {
  persistedBodies.length = 0;
  handleMessage.mockClear();
  fileAssignDeliverableCloseRequest.mockClear();
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  mockDb.current = db;
  runMigrations();
  db.pragma('foreign_keys = ON');
  db.prepare(
    `INSERT INTO agents (id, name, status, session_started_at)
     VALUES (?, 'HarnessBot', 'idle', '1970-01-01'), (?, 'Herald', 'idle', '1970-01-01'),
            (?, 'Courier', 'idle', '1970-01-01')`,
  ).run(OWNER_AGENT, PUNTER, DOER);
  db.prepare(
    `INSERT INTO conversations (id, agent_id, channel, counterparty_id)
     VALUES ('conv-1', ?, 'dashboard', 'owner')`,
  ).run(OWNER_AGENT);
});

// ════════════════════════════════════════════════════════════════════════════════
// 1 — THE DECISION MOMENT: the ASSIGN footer
// ════════════════════════════════════════════════════════════════════════════════

describe('the assign-thread footer advertises the affordance', () => {
  it('an ASSIGN tells its receiver how to hand the work on', async () => {
    const r = await deliver({
      intent: 'ASSIGN', threadId: '', toAgent: PUNTER, fromAgent: OWNER_AGENT,
      requiresResponse: true, payload: 'research the two options and report back',
    });
    expect(r.delivered).toBe(true);
    const body = persistedBodies.at(-1)!;
    expect(body).toContain('hands_off_thread');
    expect(body).toContain('FAIL');
    // The pre-existing footer is untouched, in the same message.
    expect(body).toContain('Reply on this thread, use send_to_agent with thread_id=');
  });

  it('CONTROL — a closed-thread ANSWER footer is untouched, byte for byte', async () => {
    const r = await deliver({
      intent: 'ANSWER', threadId: '', toAgent: PUNTER, fromAgent: OWNER_AGENT,
      requiresResponse: false, payload: 'here you go',
    });
    expect(r.delivered).toBe(true);
    const body = persistedBodies.at(-1)!;
    expect(body).toContain('Closed, use the content above (do NOT reply on this thread).');
    expect(body).not.toContain('hands_off_thread');
  });
});

// ════════════════════════════════════════════════════════════════════════════════
// 2 — THE REPLY THAT DOES NOT SETTLE
// ════════════════════════════════════════════════════════════════════════════════

describe('a declared hand-off does not discharge the assignment', () => {
  it('the short id the send returned moves the edge, though the helper\'s send opened a piece under its job', async () => {
    const { parent, childId } = seedJoin();
    seedHandOffSend();
    mockDb.current!.prepare(`INSERT INTO work (id, kind, agent_id, requester, root_kind, root_id, state, intent, wakes, closes_thread, title, a2a_thread_id, opened_at, updated_at)
      VALUES ('job-herald', 'task', ?, 'agent', 'tracker', 'job-herald', 'claimed', 'ASSIGN', 0, 0, 'compare', ?, ?, ?)`).run(PUNTER, T_ASSIGN, Date.now(), Date.now());
    openDelegationJoin({ parentWorkId: 'job-herald', agentId: PUNTER, replyConversationId: null, ttlAt: Date.now() + 60_000,
      threads: [{ threadId: T_HANDOFF, assigneeAgent: DOER, intent: 'ASSIGN' }] });

    const r = await deliver({ handsOffThread: T_HANDOFF.slice(0, 8) });

    expect(r.delivered).toBe(true);
    expect(r.handOff?.applied).toBe(true);
    const after = workRow(childId);
    expect(after.state).toBe('open');
    expect(after.root_id).toBe(T_HANDOFF);
    expect(after.assignee_agent).toBe(DOER);
    expect(after.agent_id).toBe(PUNTER);
    // The countdown never moved: the join still owes one piece.
    expect(joinState(parent)!.landed).toBe(0);
    expect(joinState(parent)!.complete).toBe(false);
    // …and the punter's own assignment task is NOT filed for close-out.
    expect(fileAssignDeliverableCloseRequest).not.toHaveBeenCalled();
  });

  it('the sender is TOLD what happened, at the moment it happened', async () => {
    seedJoin();
    seedHandOffSend();
    const r = await deliver({ handsOffThread: T_HANDOFF });
    expect(r.handOff?.message).toBeTruthy();
    expect(r.handOff!.message).toContain('Courier');
  });

  it('CONTROL — the SAME reply without the argument settles the piece, exactly as today', async () => {
    const { parent, childId } = seedJoin();
    seedHandOffSend();

    const r = await deliver({});

    expect(r.delivered).toBe(true);
    expect(r.handOff).toBeUndefined();
    expect(workRow(childId).state).toBe('done');
    expect(joinState(parent)!.landed).toBe(1);
    expect(joinState(parent)!.complete).toBe(true);
  });

  it('CONTROL — the FAIL path is untouched by the argument being present', async () => {
    const { parent, childId } = seedJoin();
    seedHandOffSend();
    const r = await deliver({ intent: 'FAIL', payload: 'I cannot do this one.' });
    expect(r.delivered).toBe(true);
    expect(workRow(childId).state).toBe('failed');
    expect(joinState(parent)!.complete).toBe(true);
  });

  it('HOP CAP — past the cap the chain stops and the refusal names FAIL', async () => {
    // CAP - 1, not CAP: at the cap the TRANSPORT's own gate refuses the message outright
    // (HOP_LIMIT_EXCEEDED) and there is no reply to hand off. The interesting state is the
    // last deliverable hop — this delivery bumps the count to the cap, so the hand-off would
    // be hop CAP + 1 and the chain stops.
    const { childId } = seedJoin({ hopCount: THREAD_HOP_CAP - 1 });
    seedHandOffSend();

    const r = await deliver({ handsOffThread: T_HANDOFF });

    expect(r.handOff?.applied).toBe(false);
    expect(r.handOff!.message).toContain('FAIL');
    // The refusal is not a hold: the reply still lands, and the piece settles as it would
    // have without the argument. A refused hand-off must not strand the owner's ask.
    expect(workRow(childId).root_id).toBe(T_ASSIGN);
    expect(workRow(childId).state).toBe('done');
  });

  it('A THREAD THE SENDER NEVER SENT ON is refused — the edge cannot be aimed anywhere', async () => {
    const { childId } = seedJoin();
    // No `seedHandOffSend()`: herald never opened T_HANDOFF.
    const r = await deliver({ handsOffThread: T_HANDOFF });
    expect(r.handOff?.applied).toBe(false);
    expect(workRow(childId).root_id).toBe(T_ASSIGN);
  });

  it('A NON-ASSIGNEE passing the argument changes nothing', async () => {
    const { childId } = seedJoin();
    seedHandOffSend({ source_agent_id: DOER, a2a_thread_id: 'thread-dddddddd-4444' });
    const r = await deliver({ handsOffThread: 'thread-dddddddd-4444', fromAgent: DOER });
    expect(r.handOff?.applied).toBe(false);
    expect(workRow(childId).root_id).toBe(T_ASSIGN);
  });

  it('an answer from an agent the piece was not given to, a FAIL too, leaves it open; the assignee\'s own answer still lands', async () => {
    const { parent, childId } = seedJoin();
    expect((await deliver({ fromAgent: DOER, requiresResponse: true, payload: 'Option B is cheaper.' })).delivered).toBe(true);
    await deliver({ fromAgent: DOER, intent: 'FAIL', payload: 'I cannot do it.' });
    expect(workRow(childId)).toMatchObject({ state: 'open', result_delivery_id: null, notes: null });
    expect(handleMessage, 'it reaches the asker as a plain message').toHaveBeenCalled();
    await deliver({ payload: 'Option A, by a mile.' });
    expect(workRow(childId)).toMatchObject({ state: 'done', notes: 'Option A, by a mile.' });
    expect(joinState(parent)!.complete).toBe(true);
  });

  it('a job moved to another agent is answered by its new holder, also after its request failed', async () => {
    for (const failed of [false, true]) {
      mockDb.current!.exec("DELETE FROM work_events; DELETE FROM work WHERE root_kind = 'a2a_thread'; DELETE FROM work; DELETE FROM messages");
      const { parent, childId } = seedJoin();
      mockDb.current!.prepare(`INSERT INTO work (id, kind, agent_id, assignee_agent, requester, root_kind, root_id, state, intent, wakes, closes_thread, title, a2a_thread_id, opened_at, updated_at)
        VALUES ('job', 'task', @a, @a, 'agent', 'tracker', 'job', 'claimed', 'ASSIGN', 0, 0, 'compare', @t, @n, @n)`).run({ a: PUNTER, t: T_ASSIGN, n: Date.now() });
      writeAssignee('job', { agentId: DOER });
      if (failed) mockDb.current!.prepare("UPDATE work SET state = 'failed', closed_at = ? WHERE id IN (?, ?)").run(Date.now(), parent, childId);
      await deliver({ fromAgent: DOER, intent: 'COMPLETE', payload: 'Option A, by a mile.' });
      expect(workRow(childId)).toMatchObject({ state: 'done', notes: 'Option A, by a mile.' });
      expect(joinState(parent)!.complete).toBe(true);
    }
  });

  it('with NO join at all the argument is a no-op that says so, and the reply stands', async () => {
    seedHandOffSend();
    const r = await deliver({ handsOffThread: T_HANDOFF });
    expect(r.delivered).toBe(true);
    expect(r.handOff?.applied).toBe(false);
    expect(r.handOff!.message).toBeTruthy();
  });
});
