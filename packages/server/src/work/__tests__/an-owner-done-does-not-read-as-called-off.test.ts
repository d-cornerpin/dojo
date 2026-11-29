// The owner's "done" on a helper's board job ends the pieces it handed on, but they read as ended by the Dojo, not as
// called off by the owner.
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../../db/connection.js', async () => (await import('../../agent/v2/__tests__/helpers/reply-sender.js')).connectionMock());
vi.mock('../../services/imessage-bridge.js', async (orig) => (await import('../../agent/v2/__tests__/helpers/reply-sender.js')).bridgeMock(await orig()));
vi.mock('../../agent/v2/loop.js', () => ({ runV2Turn: async () => {} }));
vi.mock('../../agent/access/engine-route.js', () => ({ engineMayRouteTo: () => true, engineRouteRefusalReason: () => 'no grant' }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../memory/embeddings.js', () => ({ generateEmbedding: async () => new Float32Array(8), queueEmbedding: () => {} }));

import { trackerRouter } from '../../gateway/routes/tracker.js';
import { standing } from '../../agent/v2/work-lineage.js';
import { settled } from '../../agent/__tests__/helpers/call-off-world.js';
import { AGENT, BOT, DOORMAN, agentTurnOnItsRequest, assign, jobOf, ownerAsks, piecesUnder, respond, turnEnds, world } from '../../agent/__tests__/helpers/hand-on-world.js';

beforeEach(() => world());

describe('an owner done does not read as called off', () => {
  it("the handed-on piece ends, and not as the owner's", async () => {
    ownerAsks('Get a helper to plan a picnic menu, and have it get its own helper to price the food.');
    await respond(AGENT, [assign(DOORMAN, 'Plan a picnic menu; get your own helper to price the food.')], { reply: 'Doorman is on it.' });
    turnEnds(AGENT);
    agentTurnOnItsRequest(DOORMAN);
    await respond(DOORMAN, [assign(BOT, 'Price the food on this picnic menu.')]);
    turnEnds(DOORMAN);
    const [piece] = piecesUnder(jobOf(DOORMAN).id);
    expect((await trackerRouter.request(`/tasks/${jobOf(DOORMAN).id}/decision`, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ verdict: 'owner_done', reason: 'Good enough' }) })).status).toBe(200);
    await settled();
    expect(standing(piece!.id)).toBe('ended');
  });
});
