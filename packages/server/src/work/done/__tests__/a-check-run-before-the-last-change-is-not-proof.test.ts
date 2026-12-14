// A command the worker ran before its last change to a file, in a turn that served this task, does not prove a
// finished task: the check is run again after the change. Order is the order the engine recorded the rows in, so a
// change in the same second still counts.
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../../../db/connection.js', async () => (await import('./helpers/done-db.js')).connectionMock());
vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {} }));

import { runMigrations } from '../../../db/migrations.js';
import { freshDoneDb, doneDb, seedTask } from './helpers/done-db.js';
import { auditLog } from '../../../agent/tools/util.js';
import { turnRow } from '../../../agent/v2/__tests__/helpers/live-turn.js';
import { checkProof } from '../proof.js';

const WORKER = 'porter';
const OTHER = 'steward';
const TASK = 'task-report';
const RUN = 'npm test';
const FILE = '/work/report/totals.ts';
const sqlTime = (ms: number): string => new Date(ms).toISOString().replace('T', ' ').slice(0, 19);
let n = 0;

/** One audit row, as the engine records a command (`exec`) or a file change (`file_write`). Rows are inserted in call order. */
function audit(o: { agent?: string; action: 'exec' | 'file_write'; target: string; result?: string; detail?: string; at?: number }): void {
  doneDb().prepare('INSERT INTO audit_log (id, agent_id, action_type, target, result, detail, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(`a-${++n}`, o.agent ?? WORKER, o.action, o.target, o.result ?? 'success', o.detail ?? null, sqlTime(o.at ?? Date.now()));
}
const ran = (at?: number): void => audit({ action: 'exec', target: RUN, detail: '42 passed', at });
const finished = () => checkProof(TASK, WORKER, 'finished', [{ kind: 'command', ref: RUN }]);
const why = (r: ReturnType<typeof checkProof>): string => (r.ok ? '' : r.refusals.map((x) => x.why).join('\n'));

let turns = 0;
/** A change to FILE the engine recorded inside one of the worker's turns, as it records it: the turn's row, then the write. */
function wroteInATurn(root: { kind: string; id: string } | null): void {
  const turn = turnRow(WORKER, ++turns, root);
  doneDb().prepare(`INSERT INTO audit_log (id, agent_id, action_type, target, result, created_at, turn_number, root_kind, root_id)
    VALUES (?, ?, 'file_write', ?, 'success', ?, ?, ?, ?)`).run(`a-${++n}`, WORKER, FILE, sqlTime(Date.now()), turn, root?.kind ?? null, root?.id ?? null);
}

beforeEach(() => {
  freshDoneDb();
  runMigrations();
  doneDb().prepare(`INSERT OR IGNORE INTO agents (id, name, permissions) VALUES (?, ?, '{"file_read":"*"}')`).run(WORKER, WORKER);
  doneDb().prepare(`INSERT OR IGNORE INTO agents (id, name, permissions) VALUES (?, ?, '{"file_read":"*"}')`).run(OTHER, OTHER);
  seedTask(TASK, WORKER);
  // The task's own request, so a turn rooted on it served this task.
  doneDb().prepare('UPDATE work SET opened_at = ?, source_message_id = ?').run(Date.now() - 60_000, `msg-${TASK}`);
});

describe('a check run before the last change is not proof', () => {
  it('a run made before a later file write is refused, and the reason names the file', () => {
    ran();
    audit({ action: 'file_write', target: FILE });
    expect(why(finished())).toContain(`was run before the worker's later change to ${FILE}; run it again after the last change and cite that run`);
  });

  it('the same command run again after the write is accepted', () => {
    ran();
    audit({ action: 'file_write', target: FILE });
    ran();
    expect(finished().ok).toBe(true);
  });

  it('a patch after the run refuses too', () => {
    ran();
    auditLog(WORKER, 'file_patch', FILE, 'success', '1 replacements across 1 patches');
    expect(why(finished())).toContain(`later change to ${FILE}`);
  });

  it('a write by another agent after the run does not refuse', () => {
    ran();
    audit({ agent: OTHER, action: 'file_write', target: FILE });
    expect(finished().ok).toBe(true);
  });

  it("a can't be done hand-in may cite an old failing run", () => {
    audit({ action: 'exec', target: RUN, result: 'error', detail: 'exit 1 | 3 failed' });
    audit({ action: 'file_write', target: FILE });
    expect(checkProof(TASK, WORKER, 'cant_be_done', [{ kind: 'command', ref: RUN }]).ok).toBe(true);
  });

  it('a write in the same second as the run, recorded after it, refuses', () => {
    const at = Date.now();
    ran(at);
    audit({ action: 'file_write', target: FILE, at });
    expect(finished().ok).toBe(false);
  });

  it('a write after the run, made in a turn that served another request only, does not refuse the command', () => {
    ran();
    wroteInATurn({ kind: 'ask', id: 'msg-some-other-request' });
    expect(finished().ok).toBe(true);
  });

  it('a write after the run, made in a turn that served this request, refuses and names the way on', () => {
    ran();
    wroteInATurn({ kind: 'ask', id: `msg-${TASK}` });
    expect(why(finished())).toContain('cite what it produced instead');
  });
});
