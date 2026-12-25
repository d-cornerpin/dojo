// Before a routine is saved the form asks what it would do: the route answers with the runs a Save
// would give, worked out by the function the runner uses, and writes nothing.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';
import os from 'node:os';
import { join } from 'node:path';

vi.mock('../../../logger.js', () => ({
  createLogger: () => ({
    info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), trace: vi.fn(),
  }),
  setLogBroadcast: vi.fn(),
  readLogEntries: vi.fn().mockResolvedValue([]),
}));

// In-memory DB: each test gets a fresh one, so "no row was created" and "the other fields were
// not written" are read straight off the work table.
const mockDb = { current: null as Database.Database | null };

vi.mock('../../../db/connection.js', () => ({
  getDb: () => mockDb.current,
  getDbPath: () => join(process.env.DOJO_TEST_HOME_ROOT || os.tmpdir(), 'dojo-sched-preview', 'platform.db'),
  closeDb: () => { mockDb.current?.close(); mockDb.current = null; },
}));

vi.mock('../../../gateway/ws.js', () => ({
  broadcast: vi.fn(),
  stampPersistedRow: (e: unknown) => e,
}));

// The create door reads the primary agent id; give it one so a valid create can resolve its
// creator. The rest of the platform surface is the real one.
vi.mock('../../../config/platform.js', async (orig) => ({
  ...(await orig<typeof import('../../../config/platform.js')>()),
  getPrimaryAgentId: () => 'primary',
}));

import { runMigrations } from '../../../db/migrations.js';
import { seedTrackerTask } from '../../../work/__tests__/work-fixture.js';
import { trackerRouter } from '../tracker.js';

function db(): Database.Database {
  if (!mockDb.current) throw new Error('db not initialised');
  return mockDb.current;
}

const json = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

async function preview(body: Record<string, unknown>): Promise<{ ok: boolean; data?: { runs: string[] }; error?: string }> {
  const res = await trackerRouter.request('/tasks/schedule-preview', json('POST', body));
  return res.json() as never;
}

/** A Saturday 09:00 (local), far enough ahead that nothing here is ever in the past. */
function nextSaturday(): Date {
  const d = new Date(2099, 0, 1, 9, 0, 0);
  while (d.getDay() !== 6) d.setDate(d.getDate() + 1);
  return d;
}

describe('a schedule preview lists the runs a save would give', () => {
  beforeEach(() => {
    mockDb.current = new Database(':memory:');
    mockDb.current.pragma('foreign_keys = ON');
    runMigrations(mockDb.current);
  });

  afterEach(() => {
    mockDb.current?.close();
    mockDb.current = null;
  });

  it('a weekdays rule started on a Saturday shows Monday, Tuesday, Wednesday, and writes nothing', async () => {
    const start = nextSaturday().toISOString();
    const res = await preview({ scheduled_start: start, repeat_unit: 'weekdays', repeat_interval: 1, anchor_time: start });
    expect(res.data?.runs.map((at) => new Date(at).getDay())).toEqual([1, 2, 3]);
    expect((db().prepare('SELECT COUNT(*) AS n FROM work').get() as { n: number }).n).toBe(0);
  });

  it('a stored routine counts the runs it has had against "after 3 runs"', async () => {
    const start = nextSaturday().getTime();
    seedTrackerTask(db(), { id: 'r1', status: 'on_deck', scheduled_start: start, repeat_interval: 1, repeat_unit: 'days', attempts: 2, last_run_at: start });
    const res = await preview({
      taskId: 'r1', scheduled_start: new Date(start).toISOString(), repeat_interval: 1, repeat_unit: 'days',
      repeat_end_type: 'after_count', repeat_end_value: '3',
    });
    expect(res.data?.runs).toEqual([new Date(start + 86_400_000).toISOString()]);
  });

  it('a rule that cannot run answers with why, not with an empty list', async () => {
    const res = await preview({ scheduled_start: nextSaturday().toISOString(), repeat_unit: 'days', repeat_interval: 0 });
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/whole number/);
  });
});
