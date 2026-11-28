// A helper's final reply that names no thread, sent after its request from this asker was called off, is refused as
// ended and wakes nobody; while the helper works a board task for the asker, the reply still reaches it.
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../../db/connection.js', async () => (await import('../v2/__tests__/helpers/reply-sender.js')).connectionMock());
vi.mock('../../services/imessage-bridge.js', async (orig) => (await import('../v2/__tests__/helpers/reply-sender.js')).bridgeMock(await orig()));
vi.mock('../v2/loop.js', () => ({ runV2Turn: async () => {} }));
vi.mock('../access/engine-route.js', () => ({ engineMayRouteTo: () => true, engineRouteRefusalReason: () => 'no grant' }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../memory/embeddings.js', () => ({ generateEmbedding: async () => new Float32Array(8), queueEmbedding: () => {} }));

import { stopByOwner, getAgentRuntime } from '../runtime.js';
import { deliverA2AMessage } from '../a2a-transport.js';
import { testDb, AGENT } from '../v2/__tests__/helpers/reply-sender.js';
import { delegatedTextRequest, HELPER } from './helpers/text-relay.js';

const handleMessage = vi.spyOn(getAgentRuntime(), 'handleMessage').mockResolvedValue('ran' as never);
const threadless = () => deliverA2AMessage({ intent: 'DELIVERABLE', threadId: '', requiresResponse: true, payload: 'The venue is free on the 14th.', toAgent: AGENT, fromAgent: HELPER } as never);
beforeEach(() => { handleMessage.mockClear(); delegatedTextRequest(); stopByOwner(AGENT); });

describe('a reply to a called-off request wakes no helper', () => {
  it('the threadless reply is refused as ended and wakes nobody', async () => {
    expect(await threadless()).toMatchObject({ delivered: false, reason: 'REQUEST_ENDED' });
    expect(handleMessage).not.toHaveBeenCalled();
  });

  it('board work the helper holds for the asker still reaches it', async () => {
    testDb().prepare(`INSERT INTO work (id, kind, agent_id, requester, requester_id, root_kind, root_id, state, intent, wakes, closes_thread, title, opened_at, updated_at)
      VALUES ('task-board', 'task', ?, 'agent', ?, 'tracker', 'task-board', 'claimed', 'ASSIGN', 0, 0, 'Book the venue', ?, ?)`).run(HELPER, AGENT, Date.now(), Date.now());
    expect(await threadless()).toMatchObject({ delivered: true });
    expect(handleMessage).toHaveBeenCalled();
  });
});
