// A promise marked kept before the reply has left closes when the turn's reply is delivered to its
// conversation, and stays owed when the turn delivers nothing.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb: { current: Database.Database | null } = { current: null };
vi.mock('../../../../../db/connection.js', () => ({ getDb: () => mockDb.current, closeDb: vi.fn() }));
vi.mock('../../../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

import { runMigrations } from '../../../../../db/migrations.js';
import { finalizeTurnRecord } from '../finalize-record.js';
import { initState } from '../../../state.js';
import type { TeardownContext } from '../index.js';
import { openCommitment } from '../../../../../work/store.js';
import { openTurnContext, endTurnContext } from '../../../../turn-context.js';
import { trackerHandlers } from '../../../../tools/cat/tracker.js';

const AGENT = 'agent-promise';
const CONV = 'conv-1';
const TURN = 7;
const db = (): Database.Database => mockDb.current!;

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations(db());
  db().prepare("INSERT INTO agents (id, name, status) VALUES (?, 'A', 'idle')").run(AGENT);
  db().prepare("INSERT INTO conversations (id, agent_id, channel, counterparty_id) VALUES (?, ?, 'dashboard', 'owner')").run(CONV, AGENT);
  db().prepare(
    `INSERT INTO turns (agent_id, turn_number, kind, subject_kind, conv_key, answered, effectful_calls, started_at)
     VALUES (?, ?, 'user', 'conv', 'owner', 0, 0, datetime('now'))`,
  ).run(AGENT, TURN);
});
afterEach(() => { endTurnContext(AGENT); mockDb.current?.close(); mockDb.current = null; });

/** A promise from an earlier turn, marked kept before this turn has sent anything; then the turn ends. */
async function markKeptThenEnd(replyDelivered: boolean): Promise<string> {
  const id = openCommitment({ agentId: AGENT, description: 'send the list', conversationId: CONV, turnNumber: 1, sourceMessageId: null })!;
  const turnCtx = openTurnContext(AGENT);
  turnCtx.turnNumber = TURN;
  const out = await trackerHandlers['work_close_request:commitment']!({ agentId: AGENT, args: { id, disposition: 'kept' } } as never);
  expect(out.isError).toBe(false);
  if (replyDelivered) {
    db().prepare(
      `INSERT INTO deliveries (id, agent_id, turn_number, tool, channel, conversation_id, outcome, created_at)
       VALUES ('d1', ?, ?, 'dashboard', 'dashboard', ?, 'delivered', datetime('now'))`,
    ).run(AGENT, TURN, CONV);
  }
  const state = initState({
    agentId: AGENT, contextWindow: 200_000, isAutoRouted: false, configuredModelId: 'model-1', turnNumber: TURN,
    lastUserMessageContent: null, lastUserMessageId: null, inboundChannel: 'dashboard', inboundContext: null,
  });
  await finalizeTurnRecord(state, {
    agentId: AGENT, turnCtx, turnNumber: TURN, db: db(), chosenConvKey: 'owner', chosenConversationId: CONV,
    terminalAnswerRowId: null, triggerWorkId: null, toolPhaseEndedByRepeats: false,
    counterparty: { kind: 'user', name: 'the owner', relation: 'owner', channel: 'dashboard' },
    isA2ATurn: false, isEngineTurn: false, turnStartedAt: new Date().toISOString(),
  } as unknown as TeardownContext);
  return (db().prepare('SELECT state FROM work WHERE id = ?').get(id) as { state: string }).state;
}

describe('a promise marked kept before anything was delivered', () => {
  it('closes on the reply the turn delivers', async () => {
    expect(await markKeptThenEnd(true)).toBe('done');
  });

  it('stays owed after a turn that delivers nothing', async () => {
    expect(await markKeptThenEnd(false)).toBe('open');
  });
});
