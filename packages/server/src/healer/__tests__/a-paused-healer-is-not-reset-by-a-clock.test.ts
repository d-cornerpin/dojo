// No clock sets a paused Healer back to idle, and the Healer in error is set back only by the one 30-minute rule of
// the frequent sweep, as every agent is. Driven through the self-watchdog and the frequent auto-fix sweep.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb: { current: Database.Database | null } = { current: null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
  closeDb: vi.fn(),
}));
vi.mock('../../agent/runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: vi.fn(async () => undefined) }) }));
vi.mock('../../services/imessage-bridge.js', () => ({ sendAlert: vi.fn() }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn() }));

import { runMigrations } from '../../db/migrations.js';
import { runHealerSelfWatchdog } from '../healer-agent.js';
import { runFrequentAutoFixes } from '../auto-fix.js';

const db = (): Database.Database => mockDb.current!;
const healerAt = (status: string, minutesAgo: number): void => {
  db().prepare(`UPDATE agents SET status = ?, last_error = 'repeated errors', updated_at = datetime('now', '-${minutesAgo} minutes') WHERE id = 'healer'`).run(status);
};
const status = (): string => (db().prepare("SELECT status FROM agents WHERE id = 'healer'").get() as { status: string }).status;

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  db().prepare("INSERT INTO agents (id, name, status) VALUES ('healer', 'Healer', 'idle')").run();
  for (const [k, v] of [['healer_agent_id', 'healer'], ['setup_completed', 'true']]) {
    db().prepare('INSERT OR REPLACE INTO config (key, value) VALUES (?, ?)').run(k, v);
  }
});
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

describe('a paused healer is not reset by a clock', () => {
  it('a paused Healer stays paused through both sweeps', () => {
    healerAt('paused', 120);
    runHealerSelfWatchdog();
    runFrequentAutoFixes();
    expect(status()).toBe('paused');
  });

  it('a Healer in error is left alone until it has been in error for 30 minutes, then set back to idle', () => {
    healerAt('error', 5);
    runHealerSelfWatchdog();
    runFrequentAutoFixes();
    expect(status()).toBe('error');
    healerAt('error', 40);
    runHealerSelfWatchdog();
    expect(status(), 'the self-watchdog is no clock for an error').toBe('error');
    runFrequentAutoFixes();
    expect(status()).toBe('idle');
  });
});
