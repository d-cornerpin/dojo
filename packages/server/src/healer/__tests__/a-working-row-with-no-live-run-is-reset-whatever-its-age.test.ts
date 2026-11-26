// A `working` row with no run live in this process is reset at the next 5-minute sweep, however fresh; a live run
// is never reset, however old its row; a row that is paused or in error when the sweep reads it is left as it is.
import { describe, it, expect, beforeEach, afterAll, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb: { current: Database.Database | null } = { current: null };
// The sweep's interval is armed when `runtime.js` is imported, so the clock is faked first.
vi.hoisted(() => { vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] }); });
vi.mock('../../db/connection.js', async () => {
  const os = await import('node:os');
  const p = await import('node:path');
  return {
    getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
    closeDb: vi.fn(),
    getDbPath: () => p.join((process.env.DOJO_TEST_HOME_ROOT || os.tmpdir()), 'dojo-stale-row-test', 'dojo.db'),
  };
});
vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn() }));
vi.mock('../../agent/v2/loop.js', () => ({ runV2Turn: vi.fn(async () => undefined) }));

import { runMigrations } from '../../db/migrations.js';
import { activeRuns } from '../../agent/shared-state.js';
import * as rt from '../../agent/runtime.js';

const AGENT = 'helper-one';
const DREAMER = 'dreamer';
const db = (): Database.Database => mockDb.current!;
const setRow = (id: string, status: string, minutesAgo: number): void => {
  db().prepare(`UPDATE agents SET status = ?, updated_at = datetime('now', '-${minutesAgo} minutes') WHERE id = ?`).run(status, id);
};
const statusOf = (id: string): string => (db().prepare('SELECT status FROM agents WHERE id = ?').get(id) as { status: string }).status;
const sweep = (): Promise<unknown> => vi.advanceTimersByTimeAsync(5 * 60 * 1000 + 10);

afterAll(() => { vi.useRealTimers(); });
beforeEach(() => {
  activeRuns.clear();
  mockDb.current = new Database(':memory:');
  runMigrations();
  db().prepare("INSERT INTO agents (id, name, status) VALUES (?, 'Helper One', 'idle'), (?, 'Dreamer', 'idle')").run(AGENT, DREAMER);
  vi.spyOn(rt.getAgentRuntime(), 'handleMessage').mockResolvedValue(undefined as never);
});

describe('a working row with no live run is reset whatever its age', () => {
  it('a row set working a moment ago, with no live run, is reset at the next sweep', async () => {
    setRow(AGENT, 'working', 0);
    await sweep();
    expect(statusOf(AGENT)).toBe('idle');
  });

  it('a row that has said working for weeks, with no live run, is reset at the next sweep', async () => {
    setRow(AGENT, 'working', 60 * 24 * 30);
    await sweep();
    expect(statusOf(AGENT)).toBe('idle');
  });

  it('an agent with a live run is never reset, however old its row', async () => {
    setRow(AGENT, 'working', 60 * 24 * 3);
    activeRuns.add(AGENT);
    await sweep();
    expect(statusOf(AGENT)).toBe('working');
  });

  it('a row that is paused or in error when the sweep reads it stays as it is', async () => {
    setRow(AGENT, 'paused', 60 * 24);
    setRow(DREAMER, 'error', 60 * 24);
    await sweep();
    expect(statusOf(AGENT)).toBe('paused');
    expect(statusOf(DREAMER)).toBe('error');
  });

  it('the Dreamer is reset by the same sweep, however fresh its row; a live Dreamer run is kept', async () => {
    setRow(DREAMER, 'working', 0);
    await sweep();
    expect(statusOf(DREAMER)).toBe('idle');
    setRow(DREAMER, 'working', 60 * 24 * 3);
    activeRuns.add(DREAMER);
    await sweep();
    expect(statusOf(DREAMER)).toBe('working');
  });
});
