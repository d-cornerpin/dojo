// An agent hurt by a setup problem: the engine's message to the Healer points it to a proposal for the owner,
// a tool it holds, and never to a messaging tool it is not granted.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb: { current: Database.Database | null } = { current: null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => {
    if (!mockDb.current) throw new Error('test DB not initialized');
    return mockDb.current;
  },
  closeDb: vi.fn(),
  getDbPath: () => ':memory:',
}));

const { delivered } = vi.hoisted(() => ({ delivered: [] as Array<{ toAgent: string; payload: string }> }));
vi.mock('../../agent/a2a-transport.js', () => ({
  deliverA2AMessage: vi.fn(async (msg: { toAgent: string; payload: string }) => { delivered.push(msg); return { delivered: true }; }),
}));
vi.mock('../../agent/runtime.js', () => ({
  getAgentRuntime: () => ({ notifyPrimaryOfInjury: vi.fn(async () => undefined), handleMessage: vi.fn(async () => undefined) }),
}));
vi.mock('../../services/imessage-bridge.js', () => ({ sendAlert: vi.fn(async () => undefined) }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

import { runMigrations } from '../../db/migrations.js';

vi.setConfig({ testTimeout: 180_000, hookTimeout: 180_000 });
import { onAgentInjured } from '../injury-recovery.js';

beforeEach(() => {
  const d = new Database(':memory:');
  d.pragma('foreign_keys = ON');
  mockDb.current = d;
  runMigrations();
  delivered.length = 0;
  d.prepare("INSERT INTO agents (id, name, status) VALUES ('ag', 'Helper', 'error'), ('hl', 'Healer', 'idle')").run();
  d.prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('healer_agent_id', 'hl')").run();
  vi.useFakeTimers();
});

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  mockDb.current?.close();
  mockDb.current = null;
});

describe('a setup injury', () => {
  it('points the Healer to healer_propose, never to imessage_send', async () => {
    const error = '401 Unauthorized: the provider refused the request';
    mockDb.current!.prepare("UPDATE agents SET last_error = ? WHERE id = 'ag'").run(error);
    onAgentInjured('ag', error);
    await vi.advanceTimersByTimeAsync(60_000);
    const toHealer = delivered.filter((m) => m.toAgent === 'hl');
    expect(toHealer).toHaveLength(1);
    expect(toHealer[0].payload).toContain('healer_propose');
    expect(toHealer[0].payload).not.toContain('imessage_send');
  });
});
