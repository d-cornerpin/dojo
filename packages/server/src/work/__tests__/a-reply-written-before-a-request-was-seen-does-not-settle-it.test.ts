// A reply settles a request only when the request was in that turn's view before the reply was written: picked up,
// or shown mid-turn and answered after it. A reply written before a mid-turn request was seen leaves it open.
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../../db/connection.js', async () => (await import('../../agent/v2/__tests__/helpers/reply-sender.js')).connectionMock());
vi.mock('../../services/imessage-bridge.js', async (orig) => (await import('../../agent/v2/__tests__/helpers/reply-sender.js')).bridgeMock(await orig()));
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {} }));
vi.mock('../../agent/runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: async () => 'ran' }) }));

import { runMigrations } from '../../db/migrations.js';
import { freshReplyDb, testDb, AGENT } from '../../agent/v2/__tests__/helpers/reply-sender.js';
import { recordOwedInterruptSubjects, settleAsksAtTurnFinalize } from '../ask-settlement.js';
import { contactAsks, servedBy, askOf, CONV } from './helpers/a-request-handed-back.js';

const seqOf = (id: string): number => (testDb().prepare('SELECT seq FROM messages WHERE id = ?').get(id) as { seq: number }).seq;
const turnPickedUpAt = (pickupSeq: number): void => {
  testDb().prepare(`INSERT INTO turns (agent_id, turn_number, started_at, ended_at, exit_reason, answered, pickup_seq)
    VALUES (?, 1, datetime('now'), datetime('now'), 'answered', 1, ?)`).run(AGENT, pickupSeq);
};
const reply = (id: string): void => {
  testDb().prepare(`INSERT INTO deliveries (id, agent_id, turn_number, tool, channel, conversation_id, outcome)
    VALUES (?, ?, 1, 'dashboard', 'dashboard', ?, 'delivered')`).run(id, AGENT, CONV);
};

beforeEach(() => { freshReplyDb(runMigrations); });

describe('a reply written before a request was seen does not settle it', () => {
  it('a mid-turn request the turn replied before seeing stays open', () => {
    contactAsks('m-0');
    turnPickedUpAt(seqOf('m-0'));
    reply('d-early');
    contactAsks('m-1');
    settleAsksAtTurnFinalize({ agentId: AGENT, turnNumber: 1, assembled: [{ workId: 'ask:m-1', rowid: seqOf('m-1') }] });
    expect(askOf('m-1').state).not.toBe('done');
  });

  it('control: the same request shown mid-turn and answered after it is settled by that answer', () => {
    contactAsks('m-0');
    turnPickedUpAt(seqOf('m-0'));
    reply('d-early');
    contactAsks('m-1');
    recordOwedInterruptSubjects(AGENT, ['m-1'], 1);
    reply('d-after');
    settleAsksAtTurnFinalize({ agentId: AGENT, turnNumber: 1, assembled: [{ workId: 'ask:m-1', rowid: seqOf('m-1') }] });
    expect(testDb().prepare('SELECT state, result_delivery_id AS d FROM work WHERE id = ?').get('ask:m-1')).toEqual({ state: 'done', d: 'd-after' });
  });

  it('control: a request picked up by the turn is settled by its reply', () => {
    contactAsks('m-1');
    turnPickedUpAt(seqOf('m-1'));
    servedBy('m-1', 1);
    reply('d-answer');
    settleAsksAtTurnFinalize({ agentId: AGENT, turnNumber: 1 });
    expect(askOf('m-1').state).toBe('done');
  });
});
