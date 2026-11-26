// A `working` row with no run live in this process is reset at the next sweep, however fresh; a live run is never
// reset, however old its row. Driven through the diagnostic, the auto-fixes and the Healer's self-watchdog.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb: { current: Database.Database | null } = { current: null };
vi.mock('../../db/connection.js', async () => {
  const os = await import('node:os');
  const p = await import('node:path');
  return {
    getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
    closeDb: vi.fn(),
    getDbPath: () => p.join((process.env.DOJO_TEST_HOME_ROOT || os.tmpdir()), 'dojo-stale-row-test', 'dojo.db'),
  };
});
vi.mock('../../agent/runtime.js', () => ({
  getAgentRuntime: () => ({ notifyPrimaryOfInjury: vi.fn(async () => undefined), handleMessage: vi.fn(async () => undefined) }),
}));
vi.mock('../../services/imessage-bridge.js', () => ({ sendAlert: vi.fn() }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn() }));

import { runMigrations } from '../../db/migrations.js';
import { activeRuns } from '../../agent/shared-state.js';
import { runAutoFixes } from '../auto-fix.js';
import { runHealerSelfWatchdog } from '../healer-agent.js';
import { compileDiagnosticReport } from '../diagnostic.js';

const AGENT = 'helper-one';
const HEALER = 'healer';
const db = (): Database.Database => mockDb.current!;
const setRow = (id: string, minutesAgo: number): void => {
  db().prepare(`UPDATE agents SET status = 'working', updated_at = datetime('now', '-${minutesAgo} minutes') WHERE id = ?`).run(id);
};
const statusOf = (id: string): string => (db().prepare('SELECT status FROM agents WHERE id = ?').get(id) as { status: string }).status;
const sweep = (): void => {
  const report = compileDiagnosticReport();
  runAutoFixes(report.id, report.items.filter((i) => i.code === 'STUCK_AGENT'));
};

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  db().prepare("INSERT INTO agents (id, name, status) VALUES (?, 'Helper One', 'idle'), (?, 'Healer', 'idle')").run(AGENT, HEALER);
  for (const [k, v] of [['healer_agent_id', HEALER], ['setup_completed', 'true']]) {
    db().prepare('INSERT OR REPLACE INTO config (key, value) VALUES (?, ?)').run(k, v);
  }
});
afterEach(() => { activeRuns.clear(); mockDb.current?.close(); mockDb.current = null; });

describe('a working row with no live run is reset whatever its age', () => {
  it('an agent whose row was set working a moment ago, with no live run, is reset at the next sweep', () => {
    setRow(AGENT, 0);
    sweep();
    expect(statusOf(AGENT)).toBe('idle');
  });

  it('an agent whose row has said working for weeks, with no live run, is reset at the next sweep', () => {
    setRow(AGENT, 60 * 24 * 30);
    sweep();
    expect(statusOf(AGENT)).toBe('idle');
  });

  it('an agent with a live run is never reported or reset, however old its row', () => {
    setRow(AGENT, 60 * 24 * 3);
    activeRuns.add(AGENT);
    expect(compileDiagnosticReport().items.some((i) => i.code === 'STUCK_AGENT' && i.agentId === AGENT)).toBe(false);
    sweep();
    expect(statusOf(AGENT)).toBe('working');
  });

  it('the Healer with no live run is reset by its own watchdog however fresh its row; a live Healer run is kept', () => {
    setRow(HEALER, 0);
    runHealerSelfWatchdog();
    expect(statusOf(HEALER)).toBe('idle');
    setRow(HEALER, 60 * 24 * 3);
    activeRuns.add(HEALER);
    runHealerSelfWatchdog();
    expect(statusOf(HEALER)).toBe('working');
  });
});
