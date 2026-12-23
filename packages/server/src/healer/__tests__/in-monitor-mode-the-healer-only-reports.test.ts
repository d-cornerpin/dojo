// In Monitor mode the Healer only reports: an injury past its grace period wakes no Healer turn (the main agent is
// still told). The 5-minute reset of an agent long in error is the engine's, and runs in every mode.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb: { current: Database.Database | null } = { current: null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
  closeDb: vi.fn(),
}));
const { primaryTold, delivered } = vi.hoisted(() => ({ primaryTold: [] as string[], delivered: [] as Array<{ toAgent: string; intent: string }> }));
vi.mock('../injury-notice.js', () => ({
  notifyPrimaryOfInjury: vi.fn(async (id: string) => { primaryTold.push(id); }),
}));
vi.mock('../../agent/runtime.js', () => ({
  getAgentRuntime: () => ({
    handleMessage: vi.fn(async () => undefined),
  }),
}));
vi.mock('../../agent/a2a-transport.js', () => ({
  deliverA2AMessage: vi.fn(async (m: { toAgent: string; intent: string }) => { delivered.push({ toAgent: m.toAgent, intent: m.intent }); return { delivered: true }; }),
}));
vi.mock('../../services/imessage-bridge.js', () => ({ sendAlert: vi.fn() }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn() }));

import { runMigrations } from '../../db/migrations.js';
import { onAgentInjured } from '../injury-recovery.js';
import { runFrequentAutoFixes } from '../auto-fix.js';

const db = (): Database.Database => mockDb.current!;
const setMode = (mode: 'active' | 'monitor'): void => {
  db().prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('healer_mode', ?)").run(mode);
};
const statusOf = (): string => (db().prepare("SELECT status FROM agents WHERE id = 'ag'").get() as { status: string }).status;
const injure = async (): Promise<void> => {
  onAgentInjured('ag', 'tool_result malformed');
  await vi.runAllTimersAsync();
};
const healerWoken = (): boolean => delivered.some((d) => d.toAgent === 'hl' && d.intent === 'QUESTION');

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  db().prepare("INSERT INTO agents (id, name, status) VALUES ('ag', 'Helper', 'error'), ('hl', 'Healer', 'idle')").run();
  db().prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('healer_agent_id', 'hl')").run();
  primaryTold.length = 0;
  delivered.length = 0;
  vi.useFakeTimers();
});
afterEach(() => { vi.useRealTimers(); mockDb.current?.close(); mockDb.current = null; });

describe('in monitor mode the Healer only reports', () => {
  it('an injured agent past its grace period wakes no Healer turn in Monitor; the main agent is still told', async () => {
    setMode('monitor');
    await injure();
    expect(primaryTold).toEqual(['ag']);
    expect(healerWoken()).toBe(false);
  });

  it('an injured agent past its grace period wakes the Healer in Active', async () => {
    setMode('active');
    await injure();
    expect(healerWoken()).toBe(true);
  });

  it('an agent in error for 31 minutes is still reset by the 5-minute sweep in Monitor', () => {
    db().prepare("UPDATE agents SET updated_at = datetime('now', '-31 minutes') WHERE id = 'ag'").run();
    setMode('monitor');
    runFrequentAutoFixes();
    expect(statusOf()).toBe('idle');
  });
});
