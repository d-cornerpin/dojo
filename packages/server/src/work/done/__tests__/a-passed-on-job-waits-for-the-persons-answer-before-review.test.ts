// A job a helper passes on to a second helper is held from review while the person's request it serves is still
// owed, as the first helper's own job is: the hold walks up from the job to the request at the top.
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../../../db/connection.js', async () => (await import('../../../agent/__tests__/helpers/agent-requests.js')).connectionMock());
vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../../agent/runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: async () => 'ran' }) }));

import { runMigrations } from '../../../db/migrations.js';
import { deliverA2AMessage } from '../../../agent/a2a-transport.js';
import { openDelegationJoin, repointJoinPieceToHandOff } from '../../store.js';
import { questionsHoldUntil } from '../who-decides.js';
import { freshAgentsDb, askerDelegates, testDb, HELPER, ASKER2 } from '../../../agent/__tests__/helpers/agent-requests.js';

const jobOf = (agentId: string, thread: string): string => (testDb().prepare(
  "SELECT id FROM work WHERE kind = 'task' AND agent_id = ? AND a2a_thread_id = ?").get(agentId, thread) as { id: string }).id;
beforeEach(() => freshAgentsDb(runMigrations));

describe("a passed-on job waits for the person's answer before review", () => {
  it('the second helper\'s job is held while the request is owed', async () => {
    const ask = await askerDelegates('ASSIGN', 'thread-first-0001');
    const first = jobOf(HELPER, 'thread-first-0001');
    expect((await deliverA2AMessage({ intent: 'ASSIGN', threadId: 'thread-second-001', requiresResponse: true, payload: 'count the boxes', toAgent: ASKER2, fromAgent: HELPER })).delivered).toBe(true);
    openDelegationJoin({ parentWorkId: first, agentId: HELPER, replyConversationId: null, ttlAt: Date.now() + 3_600_000,
      threads: [{ threadId: 'thread-second-001', assigneeAgent: ASKER2, intent: 'ASSIGN', hopCount: 1 }] });
    const second = jobOf(ASKER2, 'thread-second-001');

    expect(questionsHoldUntil(first)).toBe(Infinity);
    expect(questionsHoldUntil(second)).toBe(Infinity);
    testDb().prepare("UPDATE work SET state = 'abandoned', closed_at = ? WHERE id = ?").run(Date.now(), ask);
    expect(questionsHoldUntil(second)).toBe(0);
  });

  it('the first helper\'s job is still held after its piece is handed off to the second helper', async () => {
    const ask = await askerDelegates('ASSIGN', 'thread-first-0001');
    const first = jobOf(HELPER, 'thread-first-0001');
    repointJoinPieceToHandOff({ childId: `piece:${ask}:thread-first-0001`, handOffSender: HELPER, newThreadId: 'thread-second-001', newAssignee: ASKER2 });
    expect(questionsHoldUntil(first)).toBe(Infinity);
  });
});
