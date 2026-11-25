// A gap between two ticks of one running Dojo means the Mac slept: the owner is told once, in plain words, on a
// notice that leaves by itself. The first tick of a start, however long the start took, tells nothing, and a
// gap the monotonic clock also saw (a blocked loop, a debugger pause) is not a sleep.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const { mockDb, frames } = vi.hoisted(() => ({ mockDb: { current: null as Database.Database | null }, frames: [] as Array<{ error: string; cardClass: string; severity: string }> }));
vi.mock('../../db/connection.js', async () => {
  const actual = await vi.importActual<typeof import('../../db/connection.js')>('../../db/connection.js');
  return { ...actual, getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; } };
});
vi.mock('../../gateway/ws.js', () => ({ broadcast: (f: { type: string; error: string; cardClass: string; severity: string }) => { if (f.type === 'chat:error') frames.push(f); }, stampPersistedRow: (e: unknown) => e }));

import { runMigrations } from '../../db/migrations.js';
import { runSchedulerTick } from '../clock.js';

const told = (): string[] => (mockDb.current!.prepare("SELECT value FROM healer_state WHERE scope = 'owner_told' AND key = 'slept'").all() as Array<{ value: string }>).map((r) => r.value);
const tickAt = async (ms: number): Promise<void> => { vi.setSystemTime(ms); await runSchedulerTick(async () => {}); };
const busyFor = async (ms: number): Promise<void> => { vi.advanceTimersByTime(ms); await runSchedulerTick(async () => {}); };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'hrtime'] });
  mockDb.current = new Database(':memory:');
  runMigrations();
  frames.length = 0;
});

describe('a long first start after an update makes no slept card', () => {
  it('the first tick tells nothing, ticks 30 s apart tell nothing, a two-hour gap tells once', async () => {
    const t0 = Date.parse('2026-11-20T08:00:00Z');
    await tickAt(t0);
    await tickAt(t0 + 30_000);
    expect(told()).toEqual([]);
    await tickAt(t0 + 30_000 + 2 * 3600_000);
    expect(told()).toHaveLength(1);
    expect(told()[0]).toMatch(/^The Mac was asleep from .+ to .+\./);
    expect(frames.map((f) => [f.cardClass, f.severity])).toEqual([['informational', 'warning']]);
    await tickAt(t0 + 60_000 + 2 * 3600_000);
    expect(told()).toHaveLength(1);
    await tickAt(t0 + 90_000 + 4 * 3600_000);
    expect(told()).toHaveLength(1);
  });

  it('a two-hour gap on both clocks tells nothing', async () => {
    await busyFor(0);
    mockDb.current!.prepare("DELETE FROM healer_state").run(); // the clock's last tick was the previous case's
    await busyFor(2 * 3600_000);
    expect(told()).toEqual([]);
  });
});
