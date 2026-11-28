// A request stood down with its helper's answer in hand has that answer's relay saved in the same step: a Dojo stopped
// right after the stand-down commits still sends it once it starts again.
import { describe, it, expect, beforeEach, vi } from 'vitest';

const down = vi.hoisted(() => ({ now: false }));
vi.mock('../../db/connection.js', async () => (await import('../v2/__tests__/helpers/reply-sender.js')).connectionMock());
vi.mock('../../services/imessage-bridge.js', async (orig) => (await import('../v2/__tests__/helpers/reply-sender.js')).bridgeMock(await orig()));
vi.mock('../runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: async () => {} }) }));
vi.mock('../access/engine-route.js', () => ({ engineMayRouteTo: () => true, engineRouteRefusalReason: () => 'no grant' }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../memory/embeddings.js', () => ({ generateEmbedding: async () => new Float32Array(8), queueEmbedding: () => {} }));
// The Dojo stops right after the step commits: no after-commit effect ever runs.
vi.mock('../../db/unit.js', async (orig) => {
  const real = await orig<typeof import('../../db/unit.js')>();
  return { ...real, afterCommit: (e: () => void) => { if (!down.now) real.afterCommit(e); } };
});

import { deliverDueReplies } from '../v2/channel-sender.js';
import { agentStaysSilent, delegatedTextRequest, helperAnswers, relayed, relayRows, textsSent } from './helpers/text-relay.js';

beforeEach(() => { down.now = false; delegatedTextRequest(); });

describe('a stood-down request relays its pieces in the same step', () => {
  it('the relay saved with the stand-down goes out at start', async () => {
    await helperAnswers('The venue is free on the 14th.');
    down.now = true;
    await agentStaysSilent();
    expect(relayRows().filter((r) => r.tool === 'a2a-join-relay')).toHaveLength(1);
    down.now = false;
    await deliverDueReplies(Date.now());
    expect(textsSent()).toEqual([relayed('The venue is free on the 14th.')]);
  });
});
