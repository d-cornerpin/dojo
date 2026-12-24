// The owner calls off a request's one-time task: the task that repeats and the one he put on hold, of the same request, live on.
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../db/connection.js', async () => (await import('../v2/__tests__/helpers/reply-sender.js')).connectionMock());
vi.mock('../../services/imessage-bridge.js', async (orig) => (await import('../v2/__tests__/helpers/reply-sender.js')).bridgeMock(await orig()));
vi.mock('../v2/loop.js', () => ({ runV2Turn: async () => {} }));
vi.mock('../access/engine-route.js', () => ({ engineMayRouteTo: () => true, engineRouteRefusalReason: () => 'no grant' }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../memory/embeddings.js', () => ({ generateEmbedding: async () => new Float32Array(8), queueEmbedding: () => {} }));

import { getAgentRuntime } from '../runtime.js';
vi.spyOn(getAgentRuntime(), 'handleMessage').mockResolvedValue('ran' as never);

import { setHold } from '../../work/done/hold.js';
import { testDb } from '../v2/__tests__/helpers/reply-sender.js';
import { boardCancel, boardDelete, delegated, settled, stateOf, task, ASK } from './helpers/call-off-world.js';

describe("calling off one task of a request leaves the request's other tasks", () => {
  it.each([
    ['repeats', (id: string) => { testDb().prepare("UPDATE work SET repeat_interval = 1, repeat_unit = 'weeks' WHERE id = ?").run(id); }],
    ['the owner put on hold', (id: string) => { expect(setHold(id, 'paused', 'not this week', 'owner').ok).toBe(true); }],
  ])('the other one %s', async (_name, put) => {
    delegated();
    const once = task('card-once');
    put(task('card-kept'));
    expect(await boardCancel('task-helper-1')).toBe(200);   // the helper's piece ends: the request goes on with its two tasks
    await settled();
    expect(await boardDelete(once)).toBe(200);
    await settled();
    expect(stateOf('card-kept')).toBe('claimed');
    expect(stateOf(ASK)).not.toBe('abandoned');
  });
});
