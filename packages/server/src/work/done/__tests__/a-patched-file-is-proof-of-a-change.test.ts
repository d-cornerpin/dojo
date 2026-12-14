// A file the worker changed by patching it is a changed file for the proof check, like one it wrote.
// A dry run changes nothing and is not proof.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

vi.mock('../../../db/connection.js', async () => (await import('./helpers/done-db.js')).connectionMock());
vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

import { runMigrations } from '../../../db/migrations.js';
import { freshDoneDb, doneDb, seedTask } from './helpers/done-db.js';
import { executeTool, toolResultOf } from '../../../agent/tools/index.js';
import { checkProof } from '../proof.js';

const WORKER = 'porter';
const TASK = 'task-report';
let file = '';

/** One `file_patch` call by the worker, through the tool door. */
async function patch(dryRun: boolean): Promise<void> {
  const r = toolResultOf(await executeTool(WORKER, { id: `call-${dryRun}`, name: 'file_patch',
    arguments: { path: file, patches: [{ search: 'draft', replace: 'final' }], ...(dryRun ? { dry_run: true } : {}) } }));
  expect(r.isError, r.content).toBe(false);
}
const handIn = () => checkProof(TASK, WORKER, 'finished', [{ kind: 'file', ref: file }]);

beforeEach(() => {
  freshDoneDb();
  runMigrations();
  doneDb().prepare('INSERT INTO agents (id, name, permissions) VALUES (?, ?, ?)').run(WORKER, WORKER,
    JSON.stringify({ file_read: '*', file_write: '*', exec_allow: [], exec_deny: [], network_domains: 'none', max_processes: 1, can_spawn_agents: false, can_assign_permissions: false, system_control: [] }));
  seedTask(TASK, WORKER);
  doneDb().prepare('UPDATE work SET opened_at = ?').run(Date.now() - 60_000);
  file = path.join(process.env.DOJO_HOME ?? '/tmp', 'patched-files', `report-${Date.now()}.md`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, 'The draft report.');
});

describe('a patched file is proof of a change', () => {
  it('a file the worker patched resolves as a file item', async () => {
    await patch(false);
    expect(fs.readFileSync(file, 'utf8')).toBe('The final report.');
    const r = handIn();
    expect(r.ok, JSON.stringify(r)).toBe(true);
  });

  it('a dry run writes nothing and is not proof', async () => {
    await patch(true);
    expect(fs.readFileSync(file, 'utf8')).toBe('The draft report.');
    const r = handIn();
    expect(r.ok ? '' : r.refusals.map((x) => x.why).join('\n')).toMatch(/a file the worker never wrote/);
  });
});
