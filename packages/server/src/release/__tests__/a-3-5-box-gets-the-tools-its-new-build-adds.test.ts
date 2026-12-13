// A box last run on a 3.5 build that starts a 4.0 build gets the tools the new build lists for its Dreamer,
// driven through the real release steps.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => {
    if (!mockDb.current) throw new Error('test DB not initialized');
    return mockDb.current;
  },
}));

const reconcile = vi.hoisted(() => ({ run: vi.fn() }));
vi.mock('../../tracker/version-gap-reconcile.js', () => ({ runVersionGapReconcile: reconcile.run }));
vi.mock('../../work/inherited-backlog.js', () => ({ completedInheritedBacklogPass: () => ({ at: 'boot', examined: 0, parked: 0, completed: true }) }));

import { runReleaseSteps, RELEASE_STEPS_VERSION_KEY } from '../release-steps.js';
import { DREAMER_TOOLS_POLICY } from '../../vault/maintenance.js';
// The step's module graph is loaded at file load, not inside the first case.
import '../built-in-tools.js';

const BUILD = (JSON.parse(DREAMER_TOOLS_POLICY) as { allow: string[] }).allow;
const BEFORE = BUILD.filter((t) => t !== 'vault_update');
const storedAllow = (): string[] => JSON.parse(
  (mockDb.current!.prepare('SELECT tools_policy FROM agents WHERE id = ?').get('dreamer') as { tools_policy: string }).tools_policy,
).allow;

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  mockDb.current.exec('CREATE TABLE config (key TEXT PRIMARY KEY, value TEXT, updated_at TEXT)');
  mockDb.current.exec('CREATE TABLE audit_log (target TEXT, result TEXT, detail TEXT, created_at TEXT)');
  mockDb.current.exec('CREATE TABLE agents (id TEXT PRIMARY KEY, name TEXT, status TEXT DEFAULT \'idle\', tools_policy TEXT, permissions TEXT, updated_at TEXT)');
  mockDb.current.prepare('INSERT INTO config (key, value) VALUES (?, ?)').run(RELEASE_STEPS_VERSION_KEY, '3.5.3');
  mockDb.current.prepare('INSERT INTO agents (id, name, tools_policy) VALUES (?, ?, ?)')
    .run('dreamer', 'dreamer', JSON.stringify({ allow: BEFORE, deny: [] }));
  reconcile.run.mockReset();
  reconcile.run.mockResolvedValue({ projectsExamined: 0, tasksExamined: 0, findings: [], repaired: 0 });
});
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

describe('a 3.5 box gets the tools its new build adds', () => {
  it.each(['4.0.0', '4.0.0-preflight.1'])('updated to %s: the Dreamer holds vault_update and every name it held', async (version) => {
    const report = await runReleaseSteps({ currentVersion: version });
    expect(report.ran.map((r) => r.id)).toContain('built-in-tools');
    expect(storedAllow()).toContain('vault_update');
    for (const t of BEFORE) expect(storedAllow()).toContain(t);
  });
});
