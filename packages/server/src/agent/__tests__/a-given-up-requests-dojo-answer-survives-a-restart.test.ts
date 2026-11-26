// When a helper answers a request the Dojo gave up on, too old to put back to the agent, the Dojo's own relay of the
// answer is saved as a waiting reply in the same step: a Dojo stopped right after it still sends it once it starts again.
import { describe, it, expect, beforeEach, vi } from 'vitest';

const down = vi.hoisted(() => ({ now: false }));
vi.mock('../../db/connection.js', async () => (await import('../v2/__tests__/helpers/reply-sender.js')).connectionMock());
vi.mock('../../services/imessage-bridge.js', async (orig) => (await import('../v2/__tests__/helpers/reply-sender.js')).bridgeMock(await orig()));
vi.mock('../runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: async () => {} }) }));
vi.mock('../access/engine-route.js', () => ({ engineMayRouteTo: () => true, engineRouteRefusalReason: () => 'no grant' }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../memory/embeddings.js', () => ({ generateEmbedding: async () => new Float32Array(8), queueEmbedding: () => {} }));
// The Dojo stops right after the step commits: nothing after it ever finishes.
vi.mock('../v2/channel-sender.js', async (orig) => {
  const real = await orig<typeof import('../v2/channel-sender.js')>();
  return { ...real, pillLabel: (...a: Parameters<typeof real.pillLabel>) => (down.now ? new Promise<string>(() => {}) : real.pillLabel(...a)) };
});

import { sweepExpiredJoins } from '../a2a-transport.js';
import { deliverDueReplies } from '../v2/channel-sender.js';
import { delegatedTextRequest, helperAnswers, requestState, served, textsSent } from './helpers/text-relay.js';

beforeEach(() => { down.now = false; delegatedTextRequest(); });

describe("a given-up request's Dojo answer survives a restart", () => {
  it('the relay saved with the late answer goes out at start', async () => {
    served();
    vi.setSystemTime(Date.now() + 3 * 3_600_000);
    await sweepExpiredJoins();
    await deliverDueReplies(Date.now());
    expect([requestState(), textsSent()]).toEqual(['failed', [expect.any(String)]]);
    vi.setSystemTime(Date.now() + 24 * 3_600_000);
    down.now = true;
    await helperAnswers('The venue is free on the 14th.');
    down.now = false;
    await deliverDueReplies(Date.now());
    expect(textsSent()).toHaveLength(2);
    expect(textsSent()[1]).toContain('The venue is free on the 14th.');
  });
});
