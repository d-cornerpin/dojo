// New Session is a clean start: a job parked in the old session loses its due, so nothing is owed for it after. It is
// not a recovery: a reset heals a paused agent's status, but only a completed turn proves it works again, so the
// Healer's attempt count stands.
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../../db/connection.js', async () => (await import('./helpers/agent-requests.js')).connectionMock());
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: async () => 'ran' }) }));
vi.mock('../../vault/archive.js', () => ({ archiveAgentConversation: () => null }));

import { runMigrations } from '../../db/migrations.js';
import { resetSession } from '../reset-session.js';
import { pendingWakeups, queuedRunWaiters } from '../shared-state.js';
import { nextOwed, dueOf } from '../v2/owed.js';
import { freshAgentsDb, testDb, ASKER, HELPER } from './helpers/agent-requests.js';
import { ownerAsks, stretch, rowOf, tasksOf } from './helpers/long-job.js';

beforeEach(() => { freshAgentsDb(runMigrations); });

describe('a reset session is a clean start, not a recovery', () => {
  it('after New Session nothing is owed for the old job', async () => {
    await ownerAsks('m-1');
    await stretch('parks');
    const [task] = tasksOf('m-1');
    expect(nextOwed(HELPER).map((i) => i.kind)).toEqual(['job']);
    expect((await resetSession(HELPER, { callerAgentId: null, ownerRequested: true })).ok).toBe(true);
    expect(rowOf(task).due).toBeNull();
    expect(nextOwed(HELPER)).toEqual([]);
    expect(dueOf(HELPER).now).toBe(false);
  });

  it('whoever waits for its queued turn hears at once that no turn runs', async () => {
    const heard: string[] = [];
    pendingWakeups.add(HELPER);
    queuedRunWaiters.set(HELPER, [(o) => heard.push(o)]);
    await resetSession(HELPER, { callerAgentId: null, ownerRequested: true });
    expect([pendingWakeups.has(HELPER), heard]).toEqual([false, ['not-run']]);
  });

  it('a promise with a time keeps its time', async () => {
    const at = Date.now() + 2 * 86_400_000;
    testDb().prepare(`INSERT INTO work (id, kind, agent_id, requester, requester_id, root_kind, root_id, state, intent, wakes,
        closes_thread, title, next_attempt_at, opened_at, updated_at)
      VALUES ('cmt:test', 'commitment', ?, 'agent', ?, 'commitment', 'turn:1', 'open', 'commitment', 0, 0, 'call back', ?, ?, ?)`)
      .run(HELPER, HELPER, at, Date.now(), Date.now());
    expect((await resetSession(HELPER, { callerAgentId: null, ownerRequested: true })).ok).toBe(true);
    expect(testDb().prepare('SELECT next_attempt_at AS due FROM work WHERE id = ?').get('cmt:test')).toEqual({ due: at });
  });

  it('another agent resets a paused agent: it goes idle and its attempts stand', async () => {
    testDb().prepare("UPDATE agents SET status = 'paused', recovery_attempts = 3 WHERE id = ?").run(HELPER);
    const r = await resetSession(HELPER, { callerAgentId: ASKER });
    expect(r.ok && r.healed).toBe(true);
    const row = testDb().prepare('SELECT status, recovery_attempts AS attempts FROM agents WHERE id = ?').get(HELPER);
    expect(row).toEqual({ status: 'idle', attempts: 3 });
  });
});
