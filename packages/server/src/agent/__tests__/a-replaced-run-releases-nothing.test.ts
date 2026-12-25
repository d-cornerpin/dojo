// A stopped run that hangs past its allowance is given up on and a new run starts. When the old one then returns,
// the lock, the Stop control and the waiting wake stay the new run's.
import { describe, it, expect, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb: { current: Database.Database | null } = { current: null };
const turns: Array<() => void> = [];
vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });

vi.mock('../../db/connection.js', async () => {
  const p = await import('node:path');
  const o = await import('node:os');
  return {
    getDb: () => mockDb.current!,
    closeDb: vi.fn(),
    getDbPath: () => p.join((process.env.DOJO_TEST_HOME_ROOT || o.tmpdir()), 'dojo-replaced-run', 'dojo.db'),
  };
});
vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn() }));
vi.mock('../v2/loop.js', () => ({ runV2Turn: vi.fn(() => new Promise<void>((done) => { turns.push(done); })) }));

import { runMigrations } from '../../db/migrations.js';
import * as rt from '../runtime.js';
import { activeRuns, isStopFenced, stopFencedRuns, stoppedAgents } from '../shared-state.js';
import { STOPPED_RUN_UNWIND_MINUTES } from '../stuck-thresholds.js';

const AGENT = 'courier';

describe('a run that was given up on and replaced', () => {
  it('releases nothing of its replacement when it returns', async () => {
    mockDb.current = new Database(':memory:');
    runMigrations();
    mockDb.current.prepare("INSERT INTO agents (id, name, status) VALUES (?, 'Courier', 'idle')").run(AGENT);
    rt.startRuntimeSweeps();
    const runtime = rt.getAgentRuntime();

    const old = runtime.handleMessage(AGENT, '');
    await vi.waitFor(() => expect(turns).toHaveLength(1));
    stoppedAgents.add(AGENT);
    stopFencedRuns.set(AGENT, Date.now());
    await vi.advanceTimersByTimeAsync((STOPPED_RUN_UNWIND_MINUTES + 5) * 60_000);
    expect(activeRuns.has(AGENT), 'the sweep gave the old run up').toBe(false);

    void runtime.handleMessage(AGENT, '');
    await vi.waitFor(() => expect(turns).toHaveLength(2));
    stoppedAgents.add(AGENT);
    stopFencedRuns.set(AGENT, Date.now());
    turns[0]!();
    await old;

    expect(activeRuns.has(AGENT), 'the new run still holds the lock').toBe(true);
    expect(isStopFenced(AGENT), 'its Stop still stands').toBe(true);
    expect(await runtime.handleMessage(AGENT, ''), 'no third run beside it').toBe('queued');
  });
});
