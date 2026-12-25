// A job sent on the thread of a finished one is a new task, and the finished job's result is not taken as its answer.
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../../db/connection.js', async () => (await import('./helpers/agent-requests.js')).connectionMock());
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: async () => 'ran', isRunning: () => false }) }));

import { runMigrations } from '../../db/migrations.js';
import { deliverA2AMessage, sweepExpiredJoins } from '../a2a-transport.js';
import { sendToAgent } from '../tools/cat/agents.js';
import { decide } from '../../work/done/decide.js';
import { freshAgentsDb, testDb, askerDelegates, pieceState, ASKER, HELPER } from './helpers/agent-requests.js';

const THREAD = 'thread-job-three';
const firstJob = () => (testDb().prepare('SELECT id FROM work WHERE a2a_thread_id = ? ORDER BY opened_at, rowid').get(THREAD) as { id: string }).id;
const approve = () => expect(decide({ workId: firstJob(), deciderAgentId: null, verdict: 'approve', reason: 'good' }).kind).toBe('decided');
const lookAgain = async (): Promise<void> => {
  testDb().prepare('UPDATE work SET ttl_at = 1 WHERE ttl_at IS NOT NULL').run();
  await sweepExpiredJoins();
};
const tasks = () => testDb().prepare("SELECT state FROM work WHERE kind = 'task' AND a2a_thread_id = ? ORDER BY opened_at, rowid")
  .all(THREAD) as Array<{ state: string }>;

beforeEach(async () => {
  freshAgentsDb(runMigrations);
  await deliverA2AMessage({ intent: 'ASSIGN', threadId: THREAD, requiresResponse: true, payload: 'research the vendors', toAgent: HELPER, fromAgent: ASKER });
  await sendToAgent(HELPER, { agent: ASKER, intent: 'COMPLETE', payload: 'The research is in the shared folder.', threadId: THREAD, requiresResponse: false });
});

describe('a new job on a finished thread', () => {
  it('opens its own task and waits for its own result', async () => {
    approve();
    const ask = await askerDelegates('ASSIGN', THREAD);
    expect(tasks()).toHaveLength(2);
    expect(tasks()[1].state).not.toBe('done');
    await lookAgain();
    expect(pieceState(ask)).toBe('open');
  });

  it('is its own job too when sent before the first result was approved', async () => {
    const ask = await askerDelegates('ASSIGN', THREAD);
    approve();
    expect(tasks()).toHaveLength(2);
    await lookAgain();
    expect(pieceState(ask)).toBe('open');
  });
});
