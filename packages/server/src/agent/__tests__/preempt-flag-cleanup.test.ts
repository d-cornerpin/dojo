// A run can end normally with its preempt flag still up (the abort landed mid-stream and the call returned).
// The queued run that follows must not find it.

import { describe, it, expect, vi } from 'vitest';
import Database from 'better-sqlite3';
import { runMigrations } from '../../db/migrations.js';
import { pendingWakeups, preemptedAgents } from '../shared-state.js';
import { getAgentRuntime } from '../runtime.js';

const mockDb: { current: Database.Database | null } = { current: null };

vi.mock('../../db/connection.js', () => ({ getDb: () => mockDb.current }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => undefined }));

const flagAtStart: boolean[] = [];
vi.mock('../v2/loop.js', () => ({
  runV2Turn: async () => {
    flagAtStart.push(preemptedAgents.has(AGENT));
    if (flagAtStart.length > 1) return;
    preemptedAgents.add(AGENT);
    pendingWakeups.add(AGENT);
  },
}));

const AGENT = 'preempted-agent';

describe('preempt flag cleanup', () => {
  it('the queued run starts with no preempt flag left from the run before', async () => {
    mockDb.current = new Database(':memory:');
    runMigrations();
    mockDb.current.prepare("INSERT INTO agents (id, name, status) VALUES (?, 'Fixture', 'idle')").run(AGENT);
    vi.useFakeTimers();

    await getAgentRuntime().handleMessage(AGENT, 'hello');
    await vi.advanceTimersByTimeAsync(600); // past the queued-wakeup delay

    expect(flagAtStart).toEqual([false, false]);
    vi.useRealTimers();
    mockDb.current.close();
  });
});
