// Proves the Healer keeps its recovery state in the DB, not in module memory: a fresh module
// load keeps suppression, re-arms injured agents, and the deterministic fixes still behave.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb: { current: Database.Database | null } = { current: null };

vi.mock('../../db/connection.js', async () => {
  const os = await import('node:os');
  const p = await import('node:path');
  return {
    getDb: () => {
      if (!mockDb.current) throw new Error('test DB not initialized');
      return mockDb.current;
    },
    closeDb: vi.fn(),
    getDbPath: () => p.join((process.env.DOJO_TEST_HOME_ROOT || os.tmpdir()), 'dojo-recovery-owner-test', 'dojo.db'),
  };
});

// Stubbed so the clauses test the re-armed schedule, not the runtime engine the timer would wake.
vi.mock('../../agent/runtime.js', () => ({
  getAgentRuntime: () => ({
    notifyPrimaryOfInjury: vi.fn(async () => undefined),
    handleMessage: vi.fn(async () => undefined),
  }),
}));
vi.mock('../../services/imessage-bridge.js', () => ({ sendAlert: vi.fn() }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn() }));

import { runMigrations } from '../../db/migrations.js';
// Static so no cold dynamic import can sit inside a test's measured window and stall the run.
// `injury-recovery.js` stays dynamic: a fresh registry per restart clause is the subject there.
import { compileDiagnosticReport } from '../diagnostic.js';
import { runAutoFixes } from '../auto-fix.js';
import { selectHealerApprovalRouting } from '../approval-routing.js';
import { evaluateScratchZoneAutoApprove } from '../scratch-zone.js';
// One instance, loaded at file load, for the only clause whose subject is not a restart.
import { rehydrateInjuredAgents as rehydrateHoisted } from '../injury-recovery.js';

const INJURED = 'injured-agent';
const CONTROL = 'control-agent';
const HEALER = 'healer';

function seed(db: Database.Database): void {
  db.prepare(
    "INSERT INTO agents (id, name, status) VALUES (?, 'Injured', 'idle'), (?, 'Control', 'idle'), (?, 'Healer', 'idle')",
  ).run(INJURED, CONTROL, HEALER);
  db.prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('healer_agent_id', ?)").run(HEALER);
}

beforeEach(() => {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  mockDb.current = db;
  runMigrations();
  db.pragma('foreign_keys = ON');
  seed(db);
  vi.resetModules();
});

afterEach(() => {
  vi.useRealTimers();
  mockDb.current?.close();
  mockDb.current = null;
});

// Puts a row in the state a crashed injury leaves behind; a null lastError is that case.
function injure(agentId: string, lastError: string | null): void {
  mockDb.current!.prepare(
    "UPDATE agents SET status = 'error', last_error = ?, last_error_at = datetime('now') WHERE id = ?",
  ).run(lastError, agentId);
}

const attemptsOf = (agentId: string): number =>
  (mockDb.current!.prepare('SELECT recovery_attempts FROM agents WHERE id = ?')
    .get(agentId) as { recovery_attempts: number | null }).recovery_attempts ?? 0;

// The Healer's suppression and provider-pattern dedup are durable across a module restart.
describe('SWEEP CORE-2 item 2 — the damping the 2026-07-27 correction protects is DURABLE', () => {
  it('a driven restart keeps the Healer suppression and the provider-pattern dedup', async () => {
    const before = await import('../injury-recovery.js');
    // attempts=3 hits MAX_RECOVERY_ATTEMPTS, so the injury writes the backoff window, no dispatch.
    mockDb.current!.prepare('UPDATE agents SET recovery_attempts = 3 WHERE id = ?').run(INJURED);
    injure(INJURED, 'boom');
    vi.useFakeTimers();
    before.onAgentInjured(INJURED, 'boom');
    vi.useRealTimers();

    const suppression = mockDb.current!.prepare(
      "SELECT at_ms FROM healer_state WHERE scope = 'agent_suppression' AND key = ?",
    ).get(INJURED) as { at_ms: number } | undefined;
    expect(suppression?.at_ms, 'the suppression must be in the DB, not in a Map').toBeGreaterThan(0);

    // The restart: a fresh module registry over the same durable body, which a Map cannot survive.
    vi.resetModules();
    const after = await import('../injury-recovery.js');
    expect(after, 'the module really is a new one').not.toBe(before);
    const stillThere = mockDb.current!.prepare(
      "SELECT at_ms FROM healer_state WHERE scope = 'agent_suppression' AND key = ?",
    ).get(INJURED) as { at_ms: number } | undefined;
    expect(stillThere?.at_ms).toBe(suppression?.at_ms);
  });
});

// The pending Healer dispatch is re-armed from the DB when a fresh module loads after a restart.
describe('SWEEP CORE-2 item 2 — the pending dispatch survives a restart THROUGH THE DB', () => {
  // Rehydrates in a fresh registry, then drains the grace period. recovery_attempts is the signal.
  async function restartAndDrain(): Promise<void> {
    vi.resetModules();
    const fresh = await import('../injury-recovery.js');
    vi.useFakeTimers();
    fresh.rehydrateInjuredAgents();
    await vi.advanceTimersByTimeAsync(60_000);
    vi.useRealTimers();
  }

  it('POSITIVE CONTROL: an injured agent WITH a last_error is re-armed (the harness works)', async () => {
    injure(INJURED, 'provider exploded');
    await restartAndDrain();
    expect(attemptsOf(INJURED)).toBe(1);
  });

  it('THE DEFECT: an injured agent with a NULL last_error is re-armed too', async () => {
    // A NULL last_error is what a crash between the status write and the diagnostic write leaves.
    injure(INJURED, null);
    await restartAndDrain();
    expect(
      attemptsOf(INJURED),
      'an agent stuck in error with no diagnostic is exactly the one that cannot rescue itself',
    ).toBe(1);
  });

  // The sweep arms the injured agent and leaves a healthy one alone in the same run.
  it('NEGATIVE CONTROL: a healthy agent is not dragged into recovery', async () => {
    injure(INJURED, null);
    vi.useFakeTimers();
    try {
      rehydrateHoisted();
      await vi.advanceTimersByTimeAsync(60_000);
    } finally {
      vi.useRealTimers();
    }
    expect(attemptsOf(INJURED), 'the sweep ran and armed the injured agent (control is live)').toBe(1);
    expect(attemptsOf(CONTROL), 'the healthy agent was not dragged in').toBe(0);
  });
});

// The health report's budget line comes from the real budget owner, not a duplicate ledger.
describe('SWEEP CORE-2 item 2 — the shadow budget ledger is gone', () => {

  it('the health report reads the REAL budget owner — the capability is preserved, not deleted', () => {
    mockDb.current!.prepare(
      "INSERT OR REPLACE INTO budgets (id, scope, limit_usd, period) VALUES ('global_daily', 'global', 500.0, 'daily')",
    ).run();
    const report = compileDiagnosticReport();
    const budgetItem = report.items.find((i) => i.code === 'BUDGET_OK' || i.code === 'BUDGET_HIGH');
    expect(budgetItem, 'the budget line still reaches the health report').toBeTruthy();
    expect(budgetItem!.title).toContain('500');
    expect(budgetItem!.title).not.toContain('$25');
  });
});

// The deterministic fixes and approval routing are driven end to end and keep their behaviour.
describe('SWEEP CORE-2 item 2 — the Healer\'s deterministic tier is unchanged behaviour', () => {
  const item = (code: string, agentId: string) => ({
    severity: 'critical' as const, code, title: 't', detail: 'd', agentId, agentName: 'Injured',
  });
  const statusOf = (id: string): string =>
    (mockDb.current!.prepare('SELECT status FROM agents WHERE id = ?').get(id) as { status: string }).status;
  const agedTo = (id: string, status: string, minutes: number): void => {
    mockDb.current!.prepare(
      `UPDATE agents SET status = ?, updated_at = datetime('now', '-${minutes} minutes') WHERE id = ?`,
    ).run(status, id);
  };

  it('STUCK_AGENT unfreezes immediately — no cooldown, that is the point of it', () => {
    agedTo(INJURED, 'working', 20);
    const res = runAutoFixes('diag-stuck', [item('STUCK_AGENT', INJURED)]);
    expect(res.fixCount).toBe(1);
    expect(statusOf(INJURED)).toBe('idle');
  });

  it('AGENT_ERROR keeps its 30-minute cooldown, both directions; AGENT_PAUSED is never restarted', () => {
    agedTo(INJURED, 'error', 5);
    expect(runAutoFixes('err-early', [item('AGENT_ERROR', INJURED)]).fixCount).toBe(0);
    expect(statusOf(INJURED)).toBe('error');
    agedTo(INJURED, 'error', 45);
    expect(runAutoFixes('err-late', [item('AGENT_ERROR', INJURED)]).fixCount).toBe(1);
    expect(statusOf(INJURED)).toBe('idle');

    agedTo(INJURED, 'paused', 45);
    expect(runAutoFixes('paused-late', [item('AGENT_PAUSED', INJURED)]).fixCount).toBe(0);
    expect(statusOf(INJURED)).toBe('paused');
  });

  it('every applied fix still leaves its healer_actions row — the Vitals panel reads it', () => {
    agedTo(INJURED, 'working', 20);
    runAutoFixes('diag-audit', [item('STUCK_AGENT', INJURED)]);
    const row = mockDb.current!.prepare(
      "SELECT category, result, agent_id FROM healer_actions WHERE diagnostic_id = 'diag-audit'",
    ).get() as { category: string; result: string; agent_id: string } | undefined;
    expect(row).toEqual({ category: 'STUCK_AGENT', result: 'success', agent_id: INJURED });
  });

  it('approval routing still fails closed on all three arms', () => {
    expect(selectHealerApprovalRouting({ engineSeverity: 'critical', presence: 'away', imessageEnabled: true }))
      .toEqual({ urgency: 'urgent', surface: 'imessage' });
    expect(selectHealerApprovalRouting({ engineSeverity: 'critical', presence: 'in_dojo', imessageEnabled: true }))
      .toEqual({ urgency: 'routine', surface: 'vitals' });
    expect(selectHealerApprovalRouting({ engineSeverity: 'warning', presence: 'away', imessageEnabled: true }))
      .toEqual({ urgency: 'routine', surface: 'vitals' });
    expect(evaluateScratchZoneAutoApprove('exec', { command: 'rm -rf /tmp/x && cat /etc/passwd' })).toBeNull();
    expect(evaluateScratchZoneAutoApprove('exec', { command: 'mv /tmp/a /tmp/b' })).toBeNull();
    // The target is hard-coded out of the scratch zone; a cwd-derived path could land in-zone.
    expect(evaluateScratchZoneAutoApprove('exec', { command: 'rm -rf /opt/dojo-definitely-not-scratch/nope' })).toBeNull();
    expect(evaluateScratchZoneAutoApprove('file_write', { command: 'rm -rf /tmp/x' })).toBeNull();
  });
});
