// A helper that hands its whole job on and says so with `hands_off_thread` is done with it: its own job ends, naming
// who has the work now and with nothing to review, while the job of the agent that has the work goes on.
import { it, expect, beforeEach, vi } from 'vitest';

vi.mock('../../db/connection.js', async () => (await import('../v2/__tests__/helpers/reply-sender.js')).connectionMock());
vi.mock('../../services/imessage-bridge.js', async (orig) => (await import('../v2/__tests__/helpers/reply-sender.js')).bridgeMock(await orig()));
vi.mock('../v2/loop.js', () => ({ runV2Turn: async () => {} }));
vi.mock('../access/engine-route.js', () => ({ engineMayRouteTo: () => true, engineRouteRefusalReason: () => 'no grant' }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../memory/embeddings.js', () => ({ generateEmbedding: async () => new Float32Array(8), queueEmbedding: () => {} }));

import { getAgentRuntime } from '../runtime.js';
import { isStopFenced } from '../shared-state.js';
import { testDb } from '../v2/__tests__/helpers/reply-sender.js';
import { settled } from './helpers/call-off-world.js';
import { AGENT, ASK, BOT, DOORMAN, agentTurnOnItsRequest, assign, jobOf, ownerAsks, piecesUnder, respond, turnEnds, world } from './helpers/hand-on-world.js';

const wake = vi.spyOn(getAgentRuntime(), 'handleMessage').mockResolvedValue('ran' as never);
beforeEach(() => { world(); wake.mockClear(); });

it('the helper that passed the job on holds it no more; the second agent does, and its answer closes the piece', async () => {
  ownerAsks('Get the picnic food priced.');
  await respond(AGENT, [assign(DOORMAN, 'Price the picnic food.')], { reply: 'Doorman is on it.' });
  turnEnds(AGENT);
  const thread = agentTurnOnItsRequest(DOORMAN);
  await respond(DOORMAN, [assign(BOT, 'Price the picnic food.')]);
  const onward = (testDb().prepare('SELECT a2a_thread_id AS t FROM work WHERE id = ?').get(jobOf(BOT).id) as { t: string }).t;
  agentTurnOnItsRequest(BOT);
  await respond(DOORMAN, [['send_to_agent', { agent: AGENT, intent: 'ANSWER', thread_id: thread, payload: 'Tally has it now.', hands_off_thread: onward.slice(0, 8) }]]);
  turnEnds(DOORMAN);
  await settled();

  expect([jobOf(DOORMAN).state, jobOf(BOT).state, isStopFenced(BOT)]).toEqual(['abandoned', 'claimed', false]);
  expect(testDb().prepare("SELECT json_extract(payload, '$.reason') AS reason FROM work_events WHERE work_id = ? AND kind = 'decided'").get(jobOf(DOORMAN).id))
    .toEqual({ reason: 'handed on to Tally, who does the work now' });
  expect(piecesUnder(ASK)).toMatchObject([{ state: 'open', assignee_agent: BOT }]);

  await respond(BOT, [['send_to_agent', { agent: DOORMAN, intent: 'DELIVERABLE', thread_id: onward, payload: 'About forty dollars.' }]]);
  await settled();
  expect(piecesUnder(ASK).map((p) => p.state)).toEqual(['done']);
});
