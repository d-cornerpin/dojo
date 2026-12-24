// A helper's time runs out when its time is up, however long it was given: nobody is asked about a month-long
// extension at once, and its creator is asked at the first check after the month has passed.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb: { current: Database.Database | null } = { current: null };
vi.mock('../../db/connection.js', () => ({ getDb: () => mockDb.current!, closeDb: vi.fn(), getDbPath: () => ':memory:' }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: async () => 'ran' }) }));

import { runMigrations } from '../../db/migrations.js';
import { applySpawnTimeoutDecision, checkTimeouts } from '../spawner.js';

const asked = (): number => mockDb.current!.prepare("SELECT COUNT(*) FROM messages WHERE origin_intent = 'spawn_timeout_decision'").pluck().get() as number;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  mockDb.current = new Database(':memory:');
  runMigrations();
  mockDb.current.prepare("INSERT INTO agents (id, name, status) VALUES ('agent-main', 'Main', 'idle')").run();
  mockDb.current.prepare(`INSERT INTO agents (id, name, status, parent_agent, created_by, classification, timeout_at)
    VALUES ('agent-helper', 'Helper', 'idle', 'agent-main', 'agent-main', 'apprentice', datetime('now', '+1 minute'))`).run();
});
afterEach(() => { vi.useRealTimers(); mockDb.current?.close(); mockDb.current = null; });

describe('a helper given a month', () => {
  it('is asked about once the month is over, not before', async () => {
    const r = await applySpawnTimeoutDecision({ callerAgentId: 'agent-main', agentId: 'agent-helper', action: 'extend', extendMinutes: 43_200 });
    expect(r.ok, r.message).toBe(true);
    vi.advanceTimersByTime(60_000);
    checkTimeouts();
    expect(asked()).toBe(0);
    mockDb.current!.prepare("UPDATE agents SET timeout_at = datetime('now', '-1 second') WHERE id = 'agent-helper'").run();
    checkTimeouts();
    checkTimeouts();
    expect(asked()).toBe(1);
  });
});
