// The main agent hears of an injured agent once, again only when the injury becomes a pause, and
// afresh after a real recovery. Driven through the injury door with the grace timers advanced.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb: { current: Database.Database | null } = { current: null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
  closeDb: vi.fn(),
}));
const { told } = vi.hoisted(() => ({ told: [] as boolean[] }));
vi.mock('../injury-notice.js', () => ({
  notifyPrimaryOfInjury: vi.fn(async (_id: string, _e: string, paused: boolean) => { told.push(paused); }),
}));
vi.mock('../../agent/runtime.js', () => ({
  getAgentRuntime: () => ({
    handleMessage: vi.fn(async () => undefined),
  }),
}));
vi.mock('../../agent/a2a-transport.js', () => ({ deliverA2AMessage: vi.fn(async () => ({ delivered: true })) }));
vi.mock('../../services/imessage-bridge.js', () => ({ sendAlert: vi.fn() }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn() }));

import { runMigrations } from '../../db/migrations.js';
import { onAgentInjured, onAgentRecovered } from '../injury-recovery.js';

const db = (): Database.Database => mockDb.current!;
const injure = async (status: 'error' | 'paused'): Promise<void> => {
  db().prepare("UPDATE agents SET status = ?, recovery_attempts = 0 WHERE id = 'ag'").run(status);
  onAgentInjured('ag', 'tool_result malformed');
  await vi.runAllTimersAsync();
};

beforeEach(() => {
  const d = new Database(':memory:');
  mockDb.current = d;
  runMigrations();
  d.prepare("INSERT INTO agents (id, name, status) VALUES ('ag', 'Helper', 'error'), ('hl', 'Healer', 'idle')").run();
  d.prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('healer_agent_id', 'hl')").run();
  told.length = 0;
  vi.useFakeTimers();
});
afterEach(() => { vi.useRealTimers(); mockDb.current?.close(); mockDb.current = null; });

describe('the main agent hears of an injury once', () => {
  it('a repeated injury is told once, the turn to paused once more, and a real recovery starts afresh', async () => {
    await injure('error');
    await injure('error');
    expect(told).toEqual([false]);

    await injure('paused');
    await injure('paused');
    expect(told).toEqual([false, true]);

    onAgentRecovered('ag', 'cooldown');
    await injure('error');
    expect(told, 'a clock is not a recovery').toEqual([false, true]);

    onAgentRecovered('ag', 'evidence');
    await injure('error');
    expect(told).toEqual([false, true, false]);
  });
});
