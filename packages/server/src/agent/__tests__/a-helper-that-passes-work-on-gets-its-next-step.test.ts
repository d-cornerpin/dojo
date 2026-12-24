// A send to a third agent does not end a helper's turn on the request it serves: it can name that send as its hand-off
// on the first thread in the same turn, or stop, and then nothing steers it and its own request still waits for the answer.
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../../db/connection.js', async () => (await import('../v2/__tests__/helpers/reply-sender.js')).connectionMock());
vi.mock('../../services/imessage-bridge.js', async (orig) => (await import('../v2/__tests__/helpers/reply-sender.js')).bridgeMock(await orig()));
vi.mock('../v2/loop.js', () => ({ runV2Turn: async () => {} }));
vi.mock('../access/engine-route.js', () => ({ engineMayRouteTo: () => true, engineRouteRefusalReason: () => 'no grant' }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../memory/embeddings.js', () => ({ generateEmbedding: async () => new Float32Array(8), queueEmbedding: () => {} }));

import { getAgentRuntime } from '../runtime.js';
import { turnContext } from '../turn-context.js';
import { testDb } from '../v2/__tests__/helpers/reply-sender.js';
import { endTurn, steered } from '../v2/steps/post-call-classify/__tests__/post-call-kit.js';
import { AGENT, ASK, BOT, DOORMAN, agentTurnOnItsRequest, assign, jobOf, ownerAsks, piecesUnder, respond, turnEnds, world } from './helpers/hand-on-world.js';

vi.spyOn(getAgentRuntime(), 'handleMessage').mockResolvedValue('ran' as never);

/** Doorman, in its turn on the job the main agent gave it, passes the work on to Tally. */
async function passedOn() {
  ownerAsks('Get the picnic food priced.');
  await respond(AGENT, [assign(DOORMAN, 'Price the picnic food.')], { reply: 'Doorman is on it.' });
  turnEnds(AGENT);
  const thread = agentTurnOnItsRequest(DOORMAN);
  const out = await respond(DOORMAN, [assign(BOT, 'Price the picnic food.')]);
  return { thread, out };
}
const sends = (): number => (testDb().prepare("SELECT COUNT(*) AS n FROM messages WHERE source_agent_id = ?").get(DOORMAN) as { n: number }).n;

beforeEach(() => { world(); });

describe('a helper that passes work on gets its next step', () => {
  it('hands off in the same turn, with the thread id its send returned, and that reply ends the turn', async () => {
    const { thread, out } = await passedOn();
    expect(out).toMatchObject({ directive: 'proceed' });
    const said = (out as { turnToolResults: Array<{ content: string }> }).turnToolResults[0]!.content;
    expect(said).toMatch(new RegExp(`first reply to "[^"]+" with thread_id="${thread}" and hands_off_thread="[^"]+"\\. Then end your turn now`));
    const returned = /on thread (\S{8})/.exec(said)![1]!;
    expect(await respond(DOORMAN, [['send_to_agent', { agent: 'Agent-Main', intent: 'ANSWER', thread_id: thread, payload: 'Tally has it now.', hands_off_thread: returned }]]))
      .toMatchObject({ directive: 'exit', reason: 'a2a-reply-sent' });
    expect(piecesUnder(ASK)).toMatchObject([{ state: 'open', assignee_agent: BOT }]);
  });

  it.each(['', 'Tally is pricing the food; I will report back.'])('ends quietly after "%s", with its own request still open', async (last) => {
    const { thread, out } = await passedOn();
    const before = sends();
    const end = await endTurn(last, [], undefined, {}, {
      agentId: DOORMAN, turnNumber: 1, db: testDb(), turnCtx: turnContext(DOORMAN), chosenConvKey: null, hasUnansweredUser: false, isA2ATurn: true, mostRecentIsA2A: true,
      counterparty: { kind: 'agent', name: 'Librarian', relation: 'agent', channel: 'a2a', senderId: 'Librarian', threadId: thread, senderIsAgent: false },
      unrepliedAssign: turnContext(DOORMAN)!.servedRequest, a2aReplyContext: { intent: 'ASSIGN', threadShort: thread.slice(0, 8), fromName: 'Librarian' },
      a2aReplyAssignMessageId: turnContext(DOORMAN)!.servedRequest!.messageId, inboundChannel: 'a2a',
    }, { ...out.state, toolCallsExecutedThisTurn: 1 });
    expect(end.directive).toBe('exit');
    expect([steered(end), sends()]).toEqual([[], before]);
    expect([jobOf(DOORMAN).state, piecesUnder(ASK).map((p) => p.state)]).toEqual(['claimed', ['open']]);
  });

  it('the fourth message to the same third agent in one turn is stopped', async () => {
    await passedOn();
    const note = (n: number): Promise<unknown> => respond(DOORMAN, [['send_to_agent', { agent: 'Tally', intent: 'QUESTION', payload: `Any news on item ${n}?` }]]);
    await note(1); await note(2);
    const before = sends();
    await note(3);
    expect(sends()).toBe(before);
  });
});
