// Stop reaches work a helper hands on while it serves a plain question: the hand-on opens under the question's piece,
// so the owner's Stop ends the second helper's job too. While the work is live, the second helper's answer lands on
// its own piece and wakes the first helper; the owner's request counts nothing down.
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../../db/connection.js', async () => (await import('../v2/__tests__/helpers/reply-sender.js')).connectionMock());
vi.mock('../../services/imessage-bridge.js', async (orig) => (await import('../v2/__tests__/helpers/reply-sender.js')).bridgeMock(await orig()));
vi.mock('../v2/loop.js', () => ({ runV2Turn: async () => {} }));
vi.mock('../access/engine-route.js', () => ({ engineMayRouteTo: () => true, engineRouteRefusalReason: () => 'no grant' }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../memory/embeddings.js', () => ({ generateEmbedding: async () => new Float32Array(8), queueEmbedding: () => {} }));

import { stopByOwner, getAgentRuntime } from '../runtime.js';
import { deliverA2AMessage } from '../a2a-transport.js';
import { isStopFenced } from '../shared-state.js';
import { testDb } from '../v2/__tests__/helpers/reply-sender.js';
import { endedBy, settled } from './helpers/call-off-world.js';
import { AGENT, ASK, BOT, DOORMAN, agentTurnOnItsRequest, assign, jobOf, ownerAsks, piecesUnder, respond, turnEnds, world } from './helpers/hand-on-world.js';

const wake = vi.spyOn(getAgentRuntime(), 'handleMessage').mockResolvedValue('ran' as never);

/** The owner's request, the main agent's question to Doorman, and Doorman's hand-on to Tally; returns the question's piece. */
async function handedOnAfterAQuestion(): Promise<string> {
  ownerAsks('Find out which lake near us has a picnic area.');
  await respond(AGENT, [['send_to_agent', { agent: 'Doorman', intent: 'QUESTION', payload: 'Which lake near us has a picnic area?' }]], { reply: 'Asking Doorman.' });
  turnEnds(AGENT);
  agentTurnOnItsRequest(DOORMAN);
  expect(await respond(DOORMAN, [assign(BOT, 'Check which lakes near us have picnic areas.')])).toMatchObject({ directive: 'proceed' });
  turnEnds(DOORMAN);
  wake.mockClear();
  return (testDb().prepare("SELECT id FROM work WHERE root_kind = 'a2a_thread' AND assignee_agent = ?").get(DOORMAN) as { id: string }).id;
}

beforeEach(() => { world(); wake.mockClear(); });

describe('stop reaches work handed on after a question', () => {
  it("the owner's Stop ends the second helper's job and stops it", async () => {
    const question = await handedOnAfterAQuestion();
    expect(piecesUnder(question)).toMatchObject([{ state: 'open', assignee_agent: BOT }]);
    agentTurnOnItsRequest(BOT);
    expect(stopByOwner(AGENT)).toMatchObject({ ended: 1 });
    await settled();
    expect([endedBy(ASK)?.state, endedBy(jobOf(BOT).id)?.state, isStopFenced(BOT)]).toEqual(['abandoned', 'abandoned', true]);
  });

  it("while live, the second helper's answer lands on its piece and wakes the first helper", async () => {
    const question = await handedOnAfterAQuestion();
    const thread = (testDb().prepare('SELECT root_id AS t FROM work WHERE parent_id = ?').get(question) as { t: string }).t;
    expect(await deliverA2AMessage({ intent: 'COMPLETE', threadId: thread, requiresResponse: true, payload: 'Pine Lake has one.', toAgent: DOORMAN, fromAgent: BOT } as never))
      .toMatchObject({ delivered: true });
    await settled();
    expect(piecesUnder(question).map((p) => p.state)).toEqual(['done']);
    expect(wake.mock.calls.map((c) => c[0])).toContain(DOORMAN);
    expect(testDb().prepare('SELECT remaining_children AS left FROM work WHERE id = ?').get(ASK)).toEqual({ left: 1 });
  });
});
