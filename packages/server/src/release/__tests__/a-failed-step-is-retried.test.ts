// The once-per-update repair steps must not record the update as finished while one of them failed:
// the marker decides which steps are owed next boot, so a failed step has to stay owed.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => {
    if (!mockDb.current) throw new Error('test DB not initialized');
    return mockDb.current;
  },
}));

// The orphaned-ask step throws while the boot's pass did not complete; the tests drive that through this holder.
const backlog = vi.hoisted(() => ({ pass: null as null | { examined: number; parked: number } }));
vi.mock('../../work/inherited-backlog.js', () => ({ completedInheritedBacklogPass: () => backlog.pass }));

import { runReleaseSteps, RELEASE_STEPS, RELEASE_STEPS_VERSION_KEY, type ReleaseStep } from '../release-steps.js';
// The built-in tools step's module graph is loaded here, at file load, not inside the first clause that runs the steps.
import '../built-in-tools.js';

const marker = () => (mockDb.current!.prepare('SELECT value FROM config WHERE key = ?')
  .get(RELEASE_STEPS_VERSION_KEY) as { value: string } | undefined)?.value;

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  mockDb.current.exec('CREATE TABLE config (key TEXT PRIMARY KEY, value TEXT, updated_at TEXT)');
  mockDb.current.exec('CREATE TABLE audit_log (target TEXT, result TEXT, detail TEXT, created_at TEXT)');
  mockDb.current.exec('CREATE TABLE agents (id TEXT PRIMARY KEY, name TEXT, status TEXT DEFAULT \'idle\', tools_policy TEXT, permissions TEXT, updated_at TEXT)');
  backlog.pass = { examined: 0, parked: 0 };
});
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

describe('a failed release step is retried', () => {
  it('a step that throws leaves the marker unwritten', async () => {
    backlog.pass = null;
    const report = await runReleaseSteps({ currentVersion: '9.9.9' });
    expect(report.failed).toHaveLength(1);
    expect(marker()).toBeUndefined();
  });

  it('every step succeeding records the version', async () => {
    await runReleaseSteps({ currentVersion: '9.9.9' });
    expect(marker()).toBe('9.9.9');
  });

  it('one step failing while another ran does not record the version', async () => {
    const extra: ReleaseStep = { id: 'extra-ok', sinceVersion: '0.0.0', run: () => ({ examined: 1, flagged: 0, repaired: 0 }) };
    (RELEASE_STEPS as ReleaseStep[]).push(extra);
    try {
      backlog.pass = null;
      const report = await runReleaseSteps({ currentVersion: '9.9.9' });
      // Every declared step that did not fail ran; the failed one did not.
      expect(report.ran.map((r) => r.id)).toContain('extra-ok');
      expect(report.ran.map((r) => r.id)).not.toContain('orphaned-ask-backlog');
      expect(report.failed).toHaveLength(1);
      expect(marker(), 'the failed step would never be tried again').toBeUndefined();
    } finally {
      (RELEASE_STEPS as ReleaseStep[]).splice((RELEASE_STEPS as ReleaseStep[]).indexOf(extra), 1);
    }
  });
});
