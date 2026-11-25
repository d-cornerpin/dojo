// A request from another Dojo box whose agent chose silence still gets the helper's answer owed to it: the silent
// turn does not settle that request as answered by silence; it is stood down and the answer alone is sent. A mail
// sender, whose silence is allowed too, is never sent the helper's raw answer by the Dojo itself.
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../db/connection.js', async () => (await import('../v2/__tests__/helpers/reply-sender.js')).connectionMock());
vi.mock('../../services/imessage-bridge.js', async (orig) => (await import('../v2/__tests__/helpers/reply-sender.js')).bridgeMock(await orig()));
vi.mock('../runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: async () => {} }) }));
vi.mock('../access/engine-route.js', () => ({ engineMayRouteTo: () => true, engineRouteRefusalReason: () => 'no grant' }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../memory/embeddings.js', () => ({ generateEmbedding: async () => new Float32Array(8), queueEmbedding: () => {} }));

import { claimAsk, stampClaimingTurn } from '../../work/store.js';
import { newestPutBack, recordPiecesShown, settleAsksAtTurnFinalize } from '../../work/ask-settlement.js';
import { deliverDueReplies } from '../v2/channel-sender.js';
import { testDb, AGENT } from '../v2/__tests__/helpers/reply-sender.js';
import { turnRow } from '../v2/__tests__/helpers/live-turn.js';
import { delegatedTextRequest, helperAnswers, relayRows, requestState, textsSent, ASK } from './helpers/text-relay.js';

/** The helper answered; the agent's next turn is shown it and writes nothing, where silence is an allowed answer. */
async function silentAfterTheAnswer(peerBox: boolean): Promise<void> {
  delegatedTextRequest({ senderIsAgent: peerBox });
  await helperAnswers('The venue is free on the 14th.');
  claimAsk(ASK, AGENT);
  stampClaimingTurn(ASK, 2);
  recordPiecesShown(ASK, AGENT, 2, newestPutBack(ASK)!.id);
  turnRow(AGENT, 2, null);   // on the test's clock, which stands still while the store's own clock runs on
  testDb().prepare("UPDATE turns SET answered = 0, exit_reason = 'no_reply_intended' WHERE agent_id = ? AND turn_number = 2").run(AGENT);
  settleAsksAtTurnFinalize({ agentId: AGENT, turnNumber: 2, silenceAllowed: true, peerBox });
}

describe('a peer box\'s request gets the helper\'s answer', () => {
  it('the agent stays silent toward the peer box, and the helper\'s answer still goes, once', async () => {
    await silentAfterTheAnswer(true);
    expect(requestState()).toBe('blocked');
    await vi.dynamicImportSettled();
    for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
    await deliverDueReplies(Date.now());
    expect(textsSent()).toEqual(['The venue is free on the 14th.']);
    expect(requestState()).toBe('done');
  });

  it('a request where silence is allowed, not from a peer box, gets no relay', async () => {
    await silentAfterTheAnswer(false);
    expect(requestState()).toBe('abandoned');
    await vi.dynamicImportSettled();
    await deliverDueReplies(Date.now());
    expect(textsSent()).toEqual([]);
    expect(relayRows()).toEqual([]);
  });
});
