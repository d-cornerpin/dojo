// A silent turn on a reply the decision model only half thinks asks nothing ("Not that, the other one.") leaves the
// person's ask owed, so it is served again; only a sure "asks nothing" settles it.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb: { current: Database.Database | null } = { current: null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
  closeDb: vi.fn(),
  getDbPath: () => ':memory:',
}));
vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn(), stampPersistedRow: (e: unknown) => e }));

import { runMigrations } from '../../db/migrations.js';
import '../../agent/decision-ask.js';
import { __forgetResidencyForTests } from '../../agent/decide.js';
import { installDecisionModel, scriptDecisions, yes } from '../../agent/__tests__/decision-fake.js';
import { inboundAsksNothing, inboundIsWork } from '../../agent/v2/classifiers/inbound-routing.js';
import { askIdForMessage, claimAsk, stampClaimingTurn } from '../store.js';
import { settleAsksAtTurnFinalize } from '../ask-settlement.js';
import { insertMessage } from '../../memory/message-store.js';

const AGENT = 'asker';
const CONV = 'conv-dashboard';
const db = (): Database.Database => mockDb.current!;

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  installDecisionModel(db());
  __forgetResidencyForTests();
  db().prepare("INSERT INTO agents (id, name, classification, status) VALUES (?, 'A', 'sensei', 'idle')").run(AGENT);
  db().prepare(
    "INSERT INTO conversations (id, agent_id, channel, provider, counterparty_id) VALUES (?, ?, 'dashboard', 'dashboard', 'owner')",
  ).run(CONV, AGENT);
  insertMessage({ id: 'offer', agentId: AGENT, role: 'assistant', content: 'The patio at 6 or the booth at 7. I will take the patio unless you say otherwise.', conversationId: CONV } as never);
});
afterEach(() => { vi.unstubAllGlobals(); mockDb.current?.close(); mockDb.current = null; });

/** One turn on the person's reply that the agent ends in silence, with the decision model scoring "asks nothing" at
 *  `declined`; settled the way the turn's teardown settles it. */
async function silentTurnOn(text: string, declined: number): Promise<string> {
  scriptDecisions((name) => yes(name === 'declined' ? declined : 0.1));
  insertMessage({
    id: 'm1', agentId: AGENT, role: 'user', content: text, conversationId: CONV,
    channel: 'dashboard', senderId: 'owner', displayKind: 'user-text', lane: 'owner',
  } as never);
  const workId = askIdForMessage('m1');
  claimAsk(workId, AGENT);
  stampClaimingTurn(workId, 1);
  db().prepare(
    "INSERT INTO turns (agent_id, turn_number, started_at, ended_at, exit_reason, answered) VALUES (?, 1, datetime('now'), datetime('now'), 'no_reply_intended', 0)",
  ).run(AGENT);
  const turnCtx = { root: { kind: 'ask' as const, id: 'm1', sourceMessageId: 'm1', conversationId: CONV } };
  await inboundIsWork(turnCtx, AGENT, text);
  const askedNothing = await inboundAsksNothing(turnCtx) ? workId : null;
  settleAsksAtTurnFinalize({ agentId: AGENT, turnNumber: 1, askedNothing });
  return (db().prepare('SELECT state FROM work WHERE id = ?').get(workId) as { state: string }).state;
}

describe('only a sure "asks nothing" lets a silent turn settle the reply', () => {
  it('a reply scored just over the middle is still owed and re-opened', async () => {
    expect(await silentTurnOn('Not that, the other one.', 0.58)).toBe('open');
  });

  it('a plain thanks the model is sure of is settled', async () => {
    expect(await silentTurnOn('ok thanks', 0.9)).toBe('abandoned');
  });
});
