// A task that depends on another waits for that work to be accepted, not merely delivered: it stays
// waiting while its dependency is handed in, and starts when the dependency is approved.
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../../db/connection.js', async () => (await import('./helpers/done-db.js')).connectionMock());
vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

import { freshBoard, handedIn, call, stateOf, PM, MAIN, OTHER, TASK } from './helpers/decision-world.js';
import { doneDb } from './helpers/done-db.js';

describe('a dependent unblocks at the approval', () => {
  it('is opened waiting, its holder told nothing, and starts when the dependency is approved', async () => {
    freshBoard();
    const made = await call(MAIN, 'work_open', { kind: 'task', title: 'Send the report on', goal: 'It is sent on', assigned_to: OTHER, depends_on: [TASK] });
    const next = /task_id=([\w-]+)/.exec(made.content)![1]!;
    const told = () => (doneDb().prepare('SELECT COUNT(*) AS n FROM messages WHERE agent_id = ?').get(OTHER) as { n: number }).n;
    expect(told()).toBe(0);
    await handedIn();
    expect(stateOf(next)).toBe('open');
    await call(PM, 'work_validate', { action: 'open_proof', task_id: TASK, item: 0 });
    expect((await call(PM, 'work_validate', { action: 'decide', task_id: TASK, verdict: 'approve', reason: 'The report reached the owner' })).isError).toBe(false);
    expect(stateOf(next)).toBe('claimed');
    await vi.waitFor(() => expect(told()).toBe(1));
  });

  it('waits the same way as a step of a new project', async () => {
    freshBoard();
    const made = await call(MAIN, 'work_open', {
      kind: 'project', title: 'The letter', plan: { approach: 'Write it from the report', steps: [{ title: 'Write the letter', how: 'from the report', done: 'the letter is written' }] },
      tasks: [{ title: 'Write the letter', assignedTo: OTHER, dependsOn: [TASK] }],
    });
    expect(made.isError, made.content).toBe(false);
    const step = doneDb().prepare("SELECT id FROM work WHERE title = 'Write the letter'").get() as { id: string };
    expect(stateOf(step.id)).toBe('open');
    expect((doneDb().prepare('SELECT COUNT(*) AS n FROM messages WHERE agent_id = ?').get(OTHER) as { n: number }).n).toBe(0);
  });

  it.each(['taken off it', 'swapped for a finished one'])('starts and tells its holder when an edit has the step %s', async (how) => {
    freshBoard();
    await handedIn();
    await call(PM, 'work_validate', { action: 'open_proof', task_id: TASK, item: 0 });
    await call(PM, 'work_validate', { action: 'decide', task_id: TASK, verdict: 'approve', reason: 'The report reached the owner' });
    const opened = async (args: Record<string, unknown>) => /task_id=([\w-]+)/.exec((await call(MAIN, 'work_open', { kind: 'task', ...args })).content)![1]!;
    const step = await opened({ title: 'Gather the figures', goal: 'They are gathered' });
    const next = await opened({ title: 'Write the letter', goal: 'It is written', assigned_to: OTHER, depends_on: [step] });
    const edit = await call(MAIN, 'work_update', { action: 'edit', task_id: next, depends_on: how === 'taken off it' ? [] : [TASK] });
    expect(edit.content).toContain('holder is woken');
    expect(stateOf(next)).toBe('claimed');
    await vi.waitFor(() => expect((doneDb().prepare('SELECT COUNT(*) AS n FROM messages WHERE agent_id = ?').get(OTHER) as { n: number }).n).toBe(1));
  });
});
