// Calling off a helper's piece writes the request's "no answer" notice in the same step as the call-off:
// a step that throws leaves neither, and a Dojo stopped right after the commit still has both.
import { describe, it, expect, beforeEach, vi } from 'vitest';

const down = vi.hoisted(() => ({ now: false }));
vi.mock('../../db/connection.js', async () => (await import('../../agent/v2/__tests__/helpers/reply-sender.js')).connectionMock());
vi.mock('../../services/imessage-bridge.js', async (orig) => (await import('../../agent/v2/__tests__/helpers/reply-sender.js')).bridgeMock(await orig()));
vi.mock('../../agent/runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: async () => {} }) }));
vi.mock('../../agent/access/engine-route.js', () => ({ engineMayRouteTo: () => true, engineRouteRefusalReason: () => 'no grant' }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../memory/embeddings.js', () => ({ generateEmbedding: async () => new Float32Array(8), queueEmbedding: () => {} }));
// The Dojo stops right after the step commits: no after-commit effect ever runs.
vi.mock('../../db/unit.js', async (orig) => {
  const real = await orig<typeof import('../../db/unit.js')>();
  return { ...real, afterCommit: (e: () => void) => { if (!down.now) real.afterCommit(e); } };
});

import { withUnit } from '../../db/unit.js';
import { callOff } from '../call-off.js';
import { testDb, AGENT } from '../../agent/v2/__tests__/helpers/reply-sender.js';
import { delegatedTextRequest, failedNotices, requestState } from '../../agent/__tests__/helpers/text-relay.js';

const piece = (): { id: string; state: string } =>
  testDb().prepare("SELECT id, state FROM work WHERE root_kind = 'a2a_thread'").get() as { id: string; state: string };

beforeEach(() => { down.now = false; delegatedTextRequest(); });

describe('a call-off and its notice are one step', () => {
  it('a step that throws after the call-off leaves neither the call-off nor the notice', () => {
    const id = piece().id;
    expect(() => withUnit(() => { callOff(id, { deciderAgentId: AGENT }, 'not needed'); throw new Error('stop'); })).toThrow('stop');
    expect(piece().state).not.toBe('abandoned');
    expect(failedNotices()).toBe(0);
  });

  it('a Dojo stopped right after the commit keeps both', () => {
    down.now = true;
    callOff(piece().id, { deciderAgentId: AGENT }, 'not needed');
    expect(piece().state).toBe('abandoned');
    expect(requestState()).toBe('failed');
    expect(failedNotices()).toBe(1);
  });
});
