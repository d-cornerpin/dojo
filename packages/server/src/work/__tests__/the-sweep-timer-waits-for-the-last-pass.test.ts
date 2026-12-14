// The reaper timer never starts a pass while the pass it started last is still running.
import { describe, it, expect, vi, beforeAll, afterEach } from 'vitest';

const gate = vi.hoisted(() => ({ calls: 0, release: (): void => {} }));

vi.mock('../../db/connection.js', () => ({ getDb: () => { throw new Error('no database in this test'); }, closeDb: vi.fn() }));
vi.mock('../../agent/destructive-gate.js', () => ({
  sweepStaleApprovals: () => {
    gate.calls += 1;
    return new Promise<void>((resolve) => { gate.release = () => resolve(); });
  },
}));

import { startReaper, stopReaper } from '../work-reaper.js';

const TICK = 30_000;

describe('the sweep timer waits for the last pass', () => {
  beforeAll(async () => {
    // Load the modules the other kinds import inside a pass up front: then a pass settles on microtasks
    // alone, so the fake-timer advances below decide the clock, not module I/O.
    await Promise.all([
      import('../../scheduler/runner.js'),
      import('../done/effects.js'),
      import('../done/ladder.js'),
      import('../../agent/a2a-transport.js'),
    ]);
  });

  afterEach(() => {
    stopReaper();
    vi.useRealTimers();
  });

  it('a slow pass skips its slots, and the next pass starts at the first slot after it ends', async () => {
    vi.useFakeTimers();
    startReaper();
    await vi.advanceTimersByTimeAsync(TICK);
    expect(gate.calls).toBe(1);
    await vi.advanceTimersByTimeAsync(TICK);
    expect(gate.calls).toBe(1);
    await vi.advanceTimersByTimeAsync(TICK);
    expect(gate.calls).toBe(1);
    gate.release();
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(TICK);
    expect(gate.calls).toBe(2);
  });
});
