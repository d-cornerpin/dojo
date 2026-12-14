// A sweep that can wait on the network is started and not awaited: the sweeps after it still run, and it never
// runs beside itself.
import { describe, it, expect, vi } from 'vitest';

const gate = vi.hoisted(() => ({ calls: 0, release: (): void => {} }));

vi.mock('../../db/connection.js', () => ({ getDb: () => { throw new Error('no database in this test'); }, closeDb: vi.fn() }));
vi.mock('../../scheduler/runner.js', () => ({
  cleanupOrphanedRuns: () => {},
  cleanupStaleRuns: () => {},
  resumeExpiredPauses: () => {},
  closeRunsThatDelivered: () => {
    gate.calls += 1;
    return new Promise<number>((resolve) => { gate.release = () => resolve(0); });
  },
}));

import { runReaperTick, type ReaperTickReport } from '../work-reaper.js';

const SLOW = 'steered-run-delivery-close';
// A kind was reached when it ran or failed (the others fail on the missing database, which is fine here).
const reached = (r: ReaperTickReport, id: string): boolean => r.ran.includes(id) || r.failed.some((f) => f.id === id);

describe('a slow sweep does not hold up the others', () => {
  it('the first tick returns while the slow sweep still runs, and the sweeps after it are reached', async () => {
    const first = await runReaperTick();
    expect(first.ran).toContain(SLOW);
    expect(reached(first, 'join-ttl')).toBe(true);
    expect(reached(first, 'dead-a2a-threads')).toBe(true);
  });

  it('the slow sweep is skipped while it runs, and runs again once it has ended', async () => {
    await vi.waitFor(() => expect(gate.calls).toBe(1));
    const second = await runReaperTick();
    expect(second.skipped).toContain(SLOW);
    await new Promise((r) => setTimeout(r, 0));
    expect(gate.calls).toBe(1);
    gate.release();
    await new Promise((r) => setTimeout(r, 0));
    const third = await runReaperTick();
    expect(third.ran).toContain(SLOW);
    await vi.waitFor(() => expect(gate.calls).toBe(2));
  });
});
