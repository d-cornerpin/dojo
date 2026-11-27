// A cooldown recovery alone may not clear the doomed-dial marker, the error text or the
// attempt ladder; a completed turn clears all three, and a one-argument call is a full recovery.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';
import { onAgentRecovered, drainRecoveryNotices } from '../injury-recovery.js';

const mockDb: { current: Database.Database | null } = { current: null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => {
    if (!mockDb.current) throw new Error('test DB not initialized');
    return mockDb.current;
  },
  closeDb: vi.fn(),
}));
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => undefined }));
vi.mock('../../logger.js', () => ({
  createLogger: () => ({ debug: () => {}, info: () => {}, warn: () => {}, error: () => {} }),
  setLogLevel: () => {}, setLogBroadcast: () => {}, readLogEntries: () => [],
}));
vi.mock('../../agent/a2a-notice.js', () => ({ deliverPlatformNotice: vi.fn(async () => undefined) }));

const AGENT = 'quill';

// injury-recovery loads once at file collection; each clause swaps the DB behind the mocked getDb.
beforeEach(() => {
  const db = new Database(':memory:');
  mockDb.current = db;
  db.exec(`
    CREATE TABLE agents (
      id TEXT PRIMARY KEY, name TEXT, status TEXT, last_error TEXT,
      -- last_error_at is NOT decoration: clearAgentLastError writes it, and the product wraps
      -- that call in a swallowing try/catch. A fixture missing the column made the clear throw
      -- silently, so the clause scored the fixture's own gap as a product failure.
      last_error_at TEXT,
      recovery_attempts INTEGER DEFAULT 0, updated_at TEXT, model_id TEXT, classification TEXT
    );
  `);
  db.exec(`
    CREATE TABLE healer_state (
      scope TEXT NOT NULL, key TEXT NOT NULL, at_ms INTEGER NOT NULL,
      created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now')),
      PRIMARY KEY (scope, key)
    );
  `);
  db.prepare(
    `INSERT INTO agents (id, name, status, last_error, recovery_attempts, updated_at)
     VALUES (?, 'Quill', 'error', 'declared_patience_exceeded: the prompt cannot finish in time', 3, '1970-01-01')`,
  ).run(AGENT);
  seedDoomMarker();
});

// Planted where the product writes it: `healer_state`, keyed `<agentId>:<turn>`.
function seedDoomMarker(): void {
  mockDb.current!.prepare(
    `INSERT INTO healer_state (scope, key, at_ms) VALUES ('declared_patience_honest_fail', ?, 1)`,
  ).run(`${AGENT}:7`);
}

const doomMarkers = (): number =>
  (mockDb.current!.prepare(
    `SELECT count(*) AS n FROM healer_state WHERE scope = 'declared_patience_honest_fail' AND key LIKE ?`,
  ).get(`${AGENT}:%`) as { n: number }).n;

afterEach(async () => {
  await drainRecoveryNotices();
  mockDb.current?.close();
  mockDb.current = null;
});

const agentRow = (): { status: string; last_error: string | null; recovery_attempts: number } =>
  mockDb.current!.prepare('SELECT status, last_error, recovery_attempts FROM agents WHERE id = ?')
    .get(AGENT) as { status: string; last_error: string | null; recovery_attempts: number };

describe('§1 U1 — a COOLDOWN recovery may not clear what only evidence earns', () => {
  it('THE RED: the doomed-dial marker and the error text survive a cooldown recovery', () => {
    onAgentRecovered(AGENT, 'cooldown');

    const row = agentRow();
    expect(doomMarkers(), 'a clock must NEVER be able to clear the doomed-dial marker').toBe(1);
    expect(row.last_error, 'the human\'s only account of the failure is not deleted by a clock')
      .toMatch(/declared_patience_exceeded/);
    expect(row.recovery_attempts, 'and row 14\'s ladder is not reset to zero, so it can still escalate')
      .toBe(3);
  });

  it('THE OTHER DIRECTION: an EVIDENCE recovery still clears everything, as it always did', () => {
    // A completed turn proves the agent works; a timid path would strand a stale diagnostic.
    onAgentRecovered(AGENT, 'evidence');

    const row = agentRow();
    expect(doomMarkers(), 'a completed turn IS proof, so the marker is cleared').toBe(0);
    expect(row.last_error, 'a real recovery clears the diagnostic').toBeNull();
    expect(row.recovery_attempts, 'and resets the ladder').toBe(0);
  });

  it('CONTROL: `evidence` is the DEFAULT, so every existing caller keeps today\'s behaviour', () => {
    // Existing callers pass a single argument, so the default must stay a full recovery.
    onAgentRecovered(AGENT);

    expect(agentRow().last_error, 'a one-argument call is still a full recovery').toBeNull();
  });
});
