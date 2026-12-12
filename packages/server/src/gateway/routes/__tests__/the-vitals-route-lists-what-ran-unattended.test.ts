// The Vitals route answers with the work an agent did in the last 7 days that the owner did not
// start at the dashboard: newest first, at most 200. The 7 days live in the route, not the query.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb: { current: Database.Database | null } = { current: null };
vi.mock('../../../db/connection.js', () => ({
  getDb: () => mockDb.current!,
  getReadOnlyDb: () => mockDb.current!,
  closeDb: vi.fn(),
  getDbPath: () => ':memory:',
}));
vi.mock('../../ws.js', () => ({ broadcast: vi.fn(), stampPersistedRow: (e: unknown) => e }));

import { runMigrations } from '../../../db/migrations.js';
import { sqlTime } from '../../../inspect/__tests__/seed.js';
import { systemRouter } from '../system.js';

const DAY = 86_400_000;

/** An answered schedule-shaped turn that started the given ms ago, exit reason 'answered'. */
function seedTurn(turnNumber: number, startedAt: number): void {
  mockDb.current!.prepare(`INSERT INTO turns (agent_id, turn_number, kind, root_kind, root_id,
      source_message_id, started_at, ended_at, exit_reason, answered, effectful_calls)
    VALUES ('worker', ?, 'occurrence', 'occurrence', NULL, NULL, ?, ?, 'answered', 1, 0)`)
    .run(turnNumber, sqlTime(startedAt), sqlTime(startedAt + 60_000));
}

beforeEach(() => {
  mockDb.current?.close();
  mockDb.current = new Database(':memory:');
  runMigrations();
});
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

describe('the Vitals route lists what ran unattended', () => {
  it('answers with exactly the turns from the last 7 days', async () => {
    const now = Date.now();
    seedTurn(1, now - 8 * DAY);
    seedTurn(2, now - DAY);
    const res = await systemRouter.request('/system/unattended');
    expect(res.status).toBe(200);
    const body = await res.json() as { ok: boolean; data?: { turns: { turnNumber: number }[] } };
    expect(body.ok).toBe(true);
    expect(body.data?.turns.map((t) => t.turnNumber)).toEqual([2]);
  });

  it('answers 500 with ok false when the read fails', async () => {
    mockDb.current!.close();
    const closed = await systemRouter.request('/system/unattended');
    expect(closed.status).toBe(500);
    expect(((await closed.json()) as { ok: boolean }).ok).toBe(false);

    mockDb.current = new Database(':memory:');
    runMigrations();
    mockDb.current.prepare('DROP TABLE turns').run();
    const dropped = await systemRouter.request('/system/unattended');
    expect(dropped.status).toBe(500);
    expect(((await dropped.json()) as { ok: boolean }).ok).toBe(false);
  });
});