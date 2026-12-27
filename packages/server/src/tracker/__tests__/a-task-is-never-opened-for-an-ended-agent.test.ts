// A new task goes only to a live agent: the id of an ended helper, or a name nobody has, is refused as an error and
// nothing is opened. Through the real executor.
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../../db/connection.js', async () => (await import('../../work/done/__tests__/helpers/done-db.js')).connectionMock());
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

import { doneDb } from '../../work/done/__tests__/helpers/done-db.js';
import { freshBoard, call, MAIN } from '../../work/done/__tests__/helpers/decision-world.js';

const ENDED = '11111111-2222-4333-8444-555555555555';
const rows = (): number => (doneDb().prepare("SELECT COUNT(*) AS n FROM work WHERE kind IN ('task', 'project')").get() as { n: number }).n;
const task = (assigned_to: string) => call(MAIN, 'work_open', { kind: 'task', title: 'Sort the receipts', goal: 'The receipts are sorted', assigned_to });

beforeEach(() => {
  freshBoard();
  doneDb().prepare("INSERT INTO agents (id, name, status, classification) VALUES (?, 'Scout', 'terminated', 'apprentice')").run(ENDED);
});

describe('a task is never opened for an ended agent', () => {
  it('an ended helper named by its id is refused by name, and no task is opened', async () => {
    const before = rows();
    const r = await task(ENDED);
    expect(r).toEqual({ isError: true, content: expect.stringContaining('"Scout" has ended, so nothing was opened') });
    expect(rows()).toBe(before);
  });

  it('a project with one step for an ended helper opens nothing', async () => {
    const before = rows();
    const step = (title: string) => ({ title, how: `${title} them by hand`, done: `${title} is finished` });
    const r = await call(MAIN, 'work_open', {
      kind: 'project', title: 'The receipts',
      plan: { approach: 'Sort them first, then file them by month.', steps: [step('Sort'), step('File')] },
      tasks: [{ title: 'Sort' }, { title: 'File', assigned_to: ENDED }],
    });
    expect(r).toEqual({ isError: true, content: expect.stringContaining('"Scout" has ended') });
    expect(rows()).toBe(before);
  });

  it('a name nobody has is marked as an error', async () => {
    expect(await task('Nobody')).toEqual({ isError: true, content: expect.stringMatching(/^Error: Agent "Nobody" doesn't exist/) });
  });

  it('a live agent is named in the answer, not its id', async () => {
    doneDb().prepare("UPDATE agents SET status = 'idle' WHERE id = ?").run(ENDED);
    const r = await task(ENDED);
    expect(r.isError).toBe(false);
    expect(r.content).toContain('Assigned to: Scout');
  });
});
