// The reset of an agent long in error writes idle only for a row that is still in error when the fix runs.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb: { current: Database.Database | null } = { current: null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
  closeDb: vi.fn(),
}));
vi.mock('../../agent/runtime.js', () => ({
  getAgentRuntime: () => ({ notifyPrimaryOfInjury: vi.fn(async () => {}), handleMessage: vi.fn(async () => undefined) }),
}));
vi.mock('../../agent/a2a-transport.js', () => ({ deliverA2AMessage: vi.fn(async () => ({ delivered: true })) }));
vi.mock('../../services/imessage-bridge.js', () => ({ sendAlert: vi.fn() }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn() }));

import { runMigrations } from '../../db/migrations.js';
import { runAutoFixes } from '../auto-fix.js';

const db = (): Database.Database => mockDb.current!;
const ageAs = (status: string): void => {
  db().prepare("UPDATE agents SET status = ?, updated_at = datetime('now', '-45 minutes') WHERE id = 'ag'").run(status);
};
const statusOf = (): string => (db().prepare("SELECT status FROM agents WHERE id = 'ag'").get() as { status: string }).status;
// The item the daily diagnostic made while the agent was in error.
const errorItem = { severity: 'warning' as const, code: 'AGENT_ERROR', title: '', detail: '', agentId: 'ag', agentName: 'Helper' };

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  db().prepare("INSERT INTO agents (id, name, status) VALUES ('ag', 'Helper', 'error')").run();
});
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

describe('the error reset leaves an agent that left error alone', () => {
  it('an agent still in error for 45 minutes is set to idle', () => {
    ageAs('error');
    expect(runAutoFixes('d-1', [errorItem]).fixCount).toBe(1);
    expect(statusOf()).toBe('idle');
  });

  it('an agent that was paused after the item was made stays paused', () => {
    ageAs('paused');
    expect(runAutoFixes('d-2', [errorItem]).fixCount).toBe(0);
    expect(statusOf()).toBe('paused');
  });

  it('an agent that is working again stays working', () => {
    ageAs('working');
    expect(runAutoFixes('d-3', [errorItem]).fixCount).toBe(0);
    expect(statusOf()).toBe('working');
  });
});
