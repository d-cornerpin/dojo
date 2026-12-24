// No ask outlives its turn still `claimed`: every turn that finalizes leaves it done, open,
// blocked on delegated work, or claimed only while its reply is still on its way.

import { describe, it, expect, beforeEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb: { current: Database.Database | null } = { current: null };

vi.mock('../../db/connection.js', async () => {
  const os = await import('node:os');
  const p = await import('node:path');
  return {
    getDb: () => {
      if (!mockDb.current) throw new Error('test DB not initialized');
      return mockDb.current;
    },
    closeDb: vi.fn(),
    getDbPath: () => p.join((process.env.DOJO_TEST_HOME_ROOT || os.tmpdir()), 'dojo-ask-done-census', 'dojo.db'),
  };
});

import { runMigrations } from '../../db/migrations.js';
import { askIdForMessage, claimAsk, stampClaimingTurn, openDelegationJoin } from '../store.js';
import { settleAsksAtTurnFinalize } from '../ask-settlement.js';
import { insertMessage } from '../../memory/message-store.js';
import { turnRow, pickedUp } from '../../agent/v2/__tests__/helpers/live-turn.js';
// ════════════════════════════════════════════════════════════════════════════════
// NO ASK SURVIVES ITS TURN'S FINALIZE STILL `claimed`
// ════════════════════════════════════════════════════════════════════════════════

const AGENT = 'courier';
const CONV = 'conv-1';

const ownerInbound = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  agentId: AGENT, role: 'user', content: 'can you check the roof quote?',
  lane: 'owner', channel: 'dashboard', senderId: 'owner', authorized: true,
  conversationId: CONV,
  inboundMeta: JSON.stringify({ channel: 'dashboard', relation: 'owner' }),
  ...over,
});

describe('no `claimed` ask outlives its turn', () => {
  beforeEach(() => {
    const db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    mockDb.current = db;
    runMigrations();
    db.pragma('foreign_keys = ON');
    db.prepare(`INSERT INTO agents (id, name, status, session_started_at) VALUES (?, 'Courier', 'idle', '1970-01-01')`).run(AGENT);
    db.prepare(`INSERT INTO conversations (id, agent_id, channel, counterparty_id) VALUES ('conv-1', ?, 'dashboard', 'owner')`).run(AGENT);
  });

  it('three turns, three endings, ZERO claimed survivors', () => {
    const db = mockDb.current!;
    vi.useFakeTimers({ toFake: ['Date'] });   // one turn after another, as an agent's turns run
    const claim = (id: string, turn: number): void => {
      vi.setSystemTime(Date.now() + 5_000);
      turnRow(AGENT, turn, null);
      insertMessage(ownerInbound({ id }) as never);
      claimAsk(askIdForMessage(id), AGENT);
      stampClaimingTurn(askIdForMessage(id), turn);
      pickedUp(AGENT, turn);
    };
    // turn 1 — answered
    claim('m-answered', 1);
    db.prepare(
      `INSERT INTO deliveries (id, agent_id, turn_number, tool, channel, conversation_id, outcome, created_at)
       VALUES ('d-1', ?, 1, 'auto-route', 'dashboard', ?, 'delivered', datetime('now','+5 seconds'))`,
    ).run(AGENT, CONV);
    // turn 2 — said nothing at all
    claim('m-silent', 2);
    // turn 3 — delegated
    claim('m-delegated', 3);
    openDelegationJoin({
      agentId: AGENT, parentWorkId: askIdForMessage('m-delegated'),
      threads: [{ threadId: 'th-1', assigneeAgent: 'peer' }],
      replyConversationId: CONV, ttlAt: Date.now() + 600_000,
    });

    for (const turn of [1, 2, 3]) settleAsksAtTurnFinalize({ agentId: AGENT, turnNumber: turn });

    const survivors = db.prepare(
      `SELECT id, claimed_by_turn FROM work
        WHERE kind = 'ask' AND state = 'claimed' AND claimed_by_turn IN (1,2,3)`,
    ).all() as Array<{ id: string; claimed_by_turn: number }>;
    expect(survivors, 'a claimed ask whose turn has finalized, with no reply on its way, is the fossil').toEqual([]);

    const state = (id: string): string => (db.prepare('SELECT state FROM work WHERE id = ?')
      .get(askIdForMessage(id)) as { state: string }).state;
    expect(state('m-answered')).toBe('done');
    expect(state('m-silent'), 'no evidence means the owner is served again, never parked').toBe('open');
    expect(state('m-delegated'), 'delegated work outstanding means held, and visibly owed').toBe('blocked');
    vi.useRealTimers();
  });

  it('the one exception: an ask whose reply is still on its way stays claimed with its turn', () => {
    const db = mockDb.current!;
    insertMessage(ownerInbound({ id: 'm-in-flight' }) as never);
    claimAsk(askIdForMessage('m-in-flight'), AGENT);
    turnRow(AGENT, 4, null);
    stampClaimingTurn(askIdForMessage('m-in-flight'), 4);
    pickedUp(AGENT, 4);
    db.prepare(
      `INSERT INTO deliveries (id, agent_id, turn_number, tool, channel, conversation_id, outcome, payload_json, next_attempt_at)
       VALUES ('d-q', ?, 4, 'auto-route', 'imessage', ?, 'pending', '{"text":"on its way"}', 0)`,
    ).run(AGENT, CONV);
    settleAsksAtTurnFinalize({ agentId: AGENT, turnNumber: 4 });
    const state = (db.prepare('SELECT state FROM work WHERE id = ?').get(askIdForMessage('m-in-flight')) as { state: string }).state;
    expect(state).toBe('claimed');
  });

  it('every ending is NON-TERMINAL or delivery-backed — nothing is quietly written off', () => {
    const db = mockDb.current!;
    insertMessage(ownerInbound({ id: 'm-silent' }) as never);
    claimAsk(askIdForMessage('m-silent'), AGENT);
    turnRow(AGENT, 9, null);
    stampClaimingTurn(askIdForMessage('m-silent'), 9);
    pickedUp(AGENT, 9);
    settleAsksAtTurnFinalize({ agentId: AGENT, turnNumber: 9 });
    const closedWithout = db.prepare(
      `SELECT count(*) AS c FROM work
        WHERE kind = 'ask' AND state IN ('done','failed','abandoned') AND result_delivery_id IS NULL`,
    ).get() as { c: number };
    expect(closedWithout.c).toBe(0);
  });
});
