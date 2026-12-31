// The run history of a schedule is served a page at a time, newest run first, and the older pages can be asked for.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

const AGENT = 'agent-runner';
const home = fs.mkdtempSync(path.join(process.env.DOJO_TEST_HOME_ROOT || os.tmpdir(), 'run-pages-'));
vi.stubEnv('DOJO_HOME', home);
const connection = await import('../../db/connection.js');
const migrations = await import('../../db/migrations.js');
const { claimOccurrence } = await import('../occurrences.js');
const { taskRunsRouter } = await import('../../gateway/routes/task-runs.js');
const { seedTrackerTask } = await import('./work-fixture.js');

const db = () => connection.getDb();
beforeAll(() => {
  migrations.runMigrations();
  db().prepare("INSERT INTO agents (id, name, status, config, classification) VALUES (?, 'Runner', 'idle', '{}', 'sensei')").run(AGENT);
  const due = Date.now() - 1_000_000;
  seedTrackerTask(db(), { id: 'sched', agentId: AGENT, status: 'on_deck', schedule_status: 'waiting', is_paused: 0, next_run_at: due });
  for (let n = 1; n <= 120; n++) {
    const at = due + n * 1000;
    db().prepare("UPDATE work SET schedule_status = 'waiting', next_run_at = ?, is_paused = 0 WHERE id = 'sched'").run(at);
    claimOccurrence({ workId: 'sched', sequence: n, occurrenceMs: at, nowMs: Date.now(), nextRunMs: at + 1000, agentId: AGENT });
  }
});
afterAll(() => { connection.closeDb(); vi.unstubAllEnvs(); fs.rmSync(home, { recursive: true, force: true }); });

const page = async (query = '') => {
  const res = await taskRunsRouter.request(`/tasks/sched/runs${query}`);
  const body = await res.json() as { ok: boolean; data?: { runNumber: number }[]; hasOlder?: boolean };
  return { status: res.status, ok: body.ok, numbers: body.data?.map((r) => r.runNumber), hasOlder: body.hasOlder };
};
const downFrom = (top: number, count: number) => Array.from({ length: count }, (_, i) => top - i);

describe('a schedule\'s run history comes a page at a time', () => {
  it('serves the newest fifty, then the fifty before the oldest held, then the rest', async () => {
    expect(await page()).toMatchObject({ numbers: downFrom(120, 50), hasOlder: true });
    expect(await page('?before=71')).toMatchObject({ numbers: downFrom(70, 50), hasOlder: true });
    expect(await page('?before=21')).toMatchObject({ numbers: downFrom(20, 20), hasOlder: false });
  });

  it('refuses a cursor that is not a run number', async () => {
    for (const bad of ['abc', '0', '-3', '1.5']) {
      expect(await page(`?before=${bad}`)).toMatchObject({ status: 400, ok: false });
    }
  });
});
