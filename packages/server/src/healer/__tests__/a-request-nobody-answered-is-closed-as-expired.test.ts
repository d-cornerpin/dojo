// A request that ran out of time without the owner's answer is closed as expired, never as resolved:
// both age caps of the daily run, and the one-hour clock of a texted request.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import Database from 'better-sqlite3';

vi.setConfig({ testTimeout: 30_000 });
const { mockDb } = vi.hoisted(() => ({ mockDb: { current: null as Database.Database | null } }));
vi.mock('../../db/connection.js', async () => {
  const actual = await vi.importActual<typeof import('../../db/connection.js')>('../../db/connection.js');
  return { ...actual, getDb: () => mockDb.current! };
});
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => undefined, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../agent/runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: async () => undefined }) }));

import { runMigrations } from '../../db/migrations.js';
import { clearPlatformConfigCache } from '../../config/platform.js';
import { runHealingCycle } from '../healer-agent.js';
import { sweepStaleApprovals } from '../../agent/destructive-gate.js';

const status = (id: string) => mockDb.current!.prepare('SELECT status FROM healer_proposals WHERE id = ?').pluck().get(id);
const waiting = (id: string, days: number, token: string | null, surface: string | null) =>
  mockDb.current!.prepare(`INSERT INTO healer_proposals (id, category, severity, title, description, proposed_fix, status, approval_token, surface, created_at)
    VALUES (?, 'cleanup', 'warning', 't', 'd', 'f', 'pending', ?, ?, datetime('now', ?))`).run(id, token, surface, `-${days} days`);

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  const db = mockDb.current;
  db.prepare("INSERT INTO agents (id, name, status, classification) VALUES ('main', 'main', 'idle', 'sensei'), ('healer', 'Healer', 'idle', 'sensei')").run();
  for (const [k, v] of [['primary_agent_id', 'main'], ['healer_agent_id', 'healer'], ['healer_mode', 'active'], ['setup_completed', 'true']]) {
    db.prepare('INSERT OR REPLACE INTO config (key, value) VALUES (?, ?)').run(k, v);
  }
  clearPlatformConfigCache();
});

describe('a request nobody answered is closed as expired', () => {
  it('a suggested fix and a held change older than two weeks', async () => {
    waiting('fix', 15, null, null);
    waiting('held', 15, 'tok-1', 'vitals');
    await runHealingCycle();
    expect([status('fix'), status('held')]).toEqual(['expired', 'expired']);
  });

  it('a texted request older than an hour', async () => {
    waiting('texted', 1, 'tok-2', 'imessage');
    await sweepStaleApprovals();
    expect(status('texted')).toBe('expired');
  });
});
