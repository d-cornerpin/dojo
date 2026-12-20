// A box updated before it was ever restarted has no step marker yet: the version it came from is read from the
// installer's update record, so it owes only the steps of that update.
import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => {
    if (!mockDb.current) throw new Error('test DB not initialized');
    return mockDb.current;
  },
}));

vi.mock('../../work/inherited-backlog.js', () => ({ completedInheritedBacklogPass: () => ({ at: 'boot', examined: 0, parked: 0, completed: true }) }));

import { runReleaseSteps, RELEASE_STEPS, RELEASE_STEPS_VERSION_KEY } from '../release-steps.js';
import { UPDATE_STATE_PATH } from '../../update-state.js';
// The built-in tools step's module graph is loaded here, at file load, not inside the first case that runs the steps.
import '../built-in-tools.js';

const ALL = RELEASE_STEPS.map((s) => s.id);
const marker = () => (mockDb.current!.prepare('SELECT value FROM config WHERE key = ?')
  .get(RELEASE_STEPS_VERSION_KEY) as { value: string } | undefined)?.value;
const updateRecord = (previousVersion: string, targetVersion = '9.9.9'): void => {
  fs.mkdirSync(path.dirname(UPDATE_STATE_PATH), { recursive: true });
  fs.writeFileSync(UPDATE_STATE_PATH, JSON.stringify({ phase: 'healthy', previousVersion, targetVersion }));
};

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  mockDb.current.exec('CREATE TABLE config (key TEXT PRIMARY KEY, value TEXT, updated_at TEXT)');
  mockDb.current.exec('CREATE TABLE audit_log (target TEXT, result TEXT, detail TEXT, created_at TEXT)');
  mockDb.current.exec('CREATE TABLE agents (id TEXT PRIMARY KEY, name TEXT, status TEXT DEFAULT \'idle\', tools_policy TEXT, permissions TEXT, updated_at TEXT)');
});
afterEach(() => {
  fs.rmSync(UPDATE_STATE_PATH, { force: true });
  mockDb.current?.close(); mockDb.current = null;
});

describe('a box never restarted since setup owes only its update', () => {
  it('no marker, an update record from 3.5.0: only the built-in tools step is owed and the version is recorded', async () => {
    updateRecord('3.5.0');
    const report = await runReleaseSteps({ currentVersion: '9.9.9' });
    expect(report.from).toBe('3.5.0');
    expect(report.skipped).toEqual(ALL.filter((id) => id !== 'built-in-tools'));
    expect(report.ran.map((r) => r.id)).toEqual(['built-in-tools']);
    expect(marker()).toBe('9.9.9');
  });

  it('no marker and no update record: every step runs', async () => {
    const report = await runReleaseSteps({ currentVersion: '9.9.9' });
    expect(report.from).toBeNull();
    expect(report.ran.map((r) => r.id)).toEqual(ALL);
  });

  it('no marker, an update record for another version: it is not read and every step runs', async () => {
    updateRecord('3.5.0', '9.9.8');
    const report = await runReleaseSteps({ currentVersion: '9.9.9' });
    expect(report.from).toBeNull();
    expect(report.ran.map((r) => r.id)).toEqual(ALL);
  });

  it('a marker is present: the update record is not read', async () => {
    mockDb.current!.prepare('INSERT INTO config (key, value) VALUES (?, ?)').run(RELEASE_STEPS_VERSION_KEY, '3.4.1');
    updateRecord('3.5.0');
    const report = await runReleaseSteps({ currentVersion: '9.9.9' });
    expect(report.from).toBe('3.4.1');
  });

  it('no marker, an update record from 3.1.12 (older than the marker itself): every step runs', async () => {
    updateRecord('3.1.12');
    const report = await runReleaseSteps({ currentVersion: '9.9.9' });
    expect(report.from).toBeNull();
    expect(report.ran.map((r) => r.id)).toEqual(ALL);
  });
});
