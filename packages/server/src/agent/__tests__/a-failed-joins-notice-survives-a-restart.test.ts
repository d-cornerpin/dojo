// When a request fails because its helper never answered, the Dojo's notice to the person is saved as a waiting reply
// in the same step that fails it: a Dojo stopped right after it still sends the notice once it starts again.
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
import { delegatedTextRequest, requestState, served, textsSent } from './helpers/text-relay.js';

beforeEach(() => { down.now = false; delegatedTextRequest(); });

describe("a failed join's notice survives a restart", () => {
  it('the notice saved with the failure goes out at start', async () => {
    served();
    vi.setSystemTime(Date.now() + 3 * 3_600_000);
    down.now = true;
    await sweepExpiredJoins();
    expect(requestState()).toBe('failed');
    down.now = false;
    await deliverDueReplies(Date.now());
    expect(textsSent()).toHaveLength(1);
  });
});
