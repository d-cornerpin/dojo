// A helper that says FAIL again, after its request already failed, has answered nothing: the request stays failed and
// the agent gets the failure as an ordinary report, with no order to send the person an "Update:".
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../../db/connection.js', async () => (await import('../v2/__tests__/helpers/reply-sender.js')).connectionMock());
vi.mock('../../services/imessage-bridge.js', async (orig) => (await import('../v2/__tests__/helpers/reply-sender.js')).bridgeMock(await orig()));
vi.mock('../runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: async () => {} }) }));
vi.mock('../access/engine-route.js', () => ({ engineMayRouteTo: () => true, engineRouteRefusalReason: () => 'no grant' }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../memory/embeddings.js', () => ({ generateEmbedding: async () => new Float32Array(8), queueEmbedding: () => {} }));

import { deliverA2AMessage } from '../a2a-transport.js';
import { newestPutBack } from '../../work/ask-settlement.js';
import { testDb, AGENT } from '../v2/__tests__/helpers/reply-sender.js';
import { delegatedTextRequest, requestState, ASK, HELPER, THREAD } from './helpers/text-relay.js';

const fail = (payload: string) => deliverA2AMessage({ intent: 'FAIL', threadId: THREAD, requiresResponse: true, payload, toAgent: AGENT, fromAgent: HELPER });

beforeEach(() => delegatedTextRequest());

describe('a second FAIL is no late answer', () => {
  it('leaves the failed request failed and reaches the agent as itself', async () => {
    await fail('I cannot reach the venue.');
    expect(requestState()).toBe('failed');
    const again = await fail('I still cannot reach it.');
    expect([requestState(), newestPutBack(ASK)]).toEqual(['failed', null]);
    expect(testDb().prepare('SELECT a2a_requires_response AS wakes FROM messages WHERE id = ?').get(again.messageId)).toEqual({ wakes: 1 });
  });
});
