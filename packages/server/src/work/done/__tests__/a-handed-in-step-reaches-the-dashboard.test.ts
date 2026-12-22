// A step handed in and decided reaches the dashboard without a reload: the hand-in sends the board one
// `tracker:task_updated` for the step, the approval sends another for it, and the project its last task
// settled is announced with `tracker:project_updated`. Driven through the real tool doors: the worker's
// `work_update(action="hand_in")` and the project manager's `work_validate(action="decide")`.
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../../../db/connection.js', async () => (await import('./helpers/done-db.js')).connectionMock());

/** Every frame the seam put on the wire, in order. */
const frames: Array<{ type: string; data: Record<string, unknown> }> = [];
vi.mock('../../../gateway/ws.js', () => ({
  broadcast: (f: { type: string; data: Record<string, unknown> }) => { frames.push(f); },
  stampPersistedRow: (e: unknown) => e,
}));
vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

import { freshBoard, handedIn, call, stateOf, PM, TASK } from './helpers/decision-world.js';
import { doneDb } from './helpers/done-db.js';
import { getTask, getProject } from '../../../tracker/schema.js';

const PROJECT = 'proj-handed-in';

function underAProject(): void {
  const at = Date.now() - 60_000;
  doneDb().prepare(
    `INSERT INTO work (id, kind, agent_id, requester, root_kind, root_id, state, intent, wakes, closes_thread, title, opened_at, updated_at)
     VALUES (?, 'project', 'ranger', 'owner', 'tracker', ?, 'open', 'task', 1, 0, 'The launch', ?, ?)`,
  ).run(PROJECT, PROJECT, at, at);
  doneDb().prepare('UPDATE work SET parent_id = ? WHERE id = ?').run(PROJECT, TASK);
}

async function approve(): Promise<void> {
  await call(PM, 'work_validate', { action: 'open_proof', task_id: TASK, item: 0 });
  const r = await call(PM, 'work_validate', { action: 'decide', task_id: TASK, verdict: 'approve', reason: 'The report reached the owner' });
  expect(r.isError, r.content).toBe(false);
}

/** Post-commit announcements land through a dynamic import: drain that chain (house idiom, no wall clock). */
const settled = async (): Promise<void> => {
  for (let i = 0; i < 6; i++) { await vi.dynamicImportSettled(); await new Promise((r) => setImmediate(r)); }
};

const framesFor = (type: string, id: string) =>
  frames.filter((f) => f.type === type && f.data.id === id);

beforeEach(() => { frames.length = 0; });

describe('a handed-in step reaches the dashboard', () => {
  it('the hand-in announces the step once, and the approval announces the step and its settled project', async () => {
    freshBoard();
    underAProject();

    await handedIn();
    expect(stateOf(), 'premise: the hand-in moved the step').toBe('handed_in');
    await settled();

    const handed = framesFor('tracker:task_updated', TASK);
    expect(handed.length, 'the hand-in reached the dashboard').toBe(1);
    expect(handed[0].data, 'the frame tells the stored row').toEqual(getTask(TASK));

    await approve();
    expect(stateOf(), 'premise: the approval moved the step').toBe('done');
    expect(stateOf(PROJECT), 'premise: the last approval settled the project').toBe('done');
    await settled();

    const approved = framesFor('tracker:task_updated', TASK);
    expect(approved.length, 'the approval announced the step once more').toBe(2);
    expect(approved[1].data, 'the frame tells the stored row').toEqual(getTask(TASK));

    const projects = framesFor('tracker:project_updated', PROJECT);
    expect(projects.length, 'the project its last task was approved reached the dashboard').toBe(1);
    expect(projects[0].data, 'the frame tells the stored project').toEqual(getProject(PROJECT));
  });
});
