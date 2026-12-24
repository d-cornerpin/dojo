// What a task depends on is stored as full task ids, whatever the agent typed; an entry that names no task refuses the call.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';

vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../agent/runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: async () => 'ran' }) }));
const box = await import('../../scheduler/__tests__/helpers/missed-runs-box.js');

beforeAll(() => box.openBox());
afterAll(() => box.closeBox());

const open = (title: string, more: Record<string, unknown> = {}) =>
  box.call('work_open', { kind: 'task', title, goal: 'it is done', allow_duplicate: true, ...more });
const idOf = (r: { content: string }): string => /task_id=([\w-]+)/.exec(r.content)![1]!;
const depsOf = (id: string): string[] =>
  JSON.parse((box.db().prepare('SELECT depends_on FROM work WHERE id = ?').get(id) as { depends_on: string }).depends_on);
const count = (): number => (box.db().prepare('SELECT COUNT(*) AS n FROM work').get() as { n: number }).n;
const project = (dependsOn: string[]) => box.call('work_open', {
  kind: 'project', title: 'The party',
  plan: { approach: 'one step after the other', steps: [{ title: 'Send the invitations', how: 'by mail', done: 'every guest has one' }] },
  tasks: [{ title: 'Send the invitations', depends_on: dependsOn }],
});

describe('a dependency is stored as the full id of its task', () => {
  it('on a new task, a new project and an edit, from the short id', async () => {
    const earlier = idOf(await open('Book the venue'));
    const short = earlier.slice(0, 8);
    const step = idOf(await open('Send the invitations', { depends_on: [short] }));
    expect(depsOf(step)).toEqual([earlier]);

    const made = await project([short]);
    expect(made.content).toContain('[OK] project_id=');
    expect(depsOf(/ID: ([\w-]+)/.exec(made.content)![1]!)).toEqual([earlier]);

    const other = idOf(await open('Order the cake'));
    await box.call('work_update', { action: 'edit', task_id: other, depends_on: [short] });
    expect(depsOf(other)).toEqual([earlier]);
    await box.call('work_update', { action: 'edit', task_id: other, depends_on: [] });
    expect(depsOf(other)).toEqual([]);
  });

  it('an entry that names no task refuses the call by name and saves nothing', async () => {
    const task = idOf(await open('Hang the lights'));
    const before = count();
    for (const refused of [await open('Test the lights', { depends_on: ['no-such-step'] }), await project(['no-such-step'])]) {
      expect(refused.content).toContain("Task not found: 'no-such-step'");
    }
    expect(count()).toBe(before);
    const edit = await box.call('work_update', { action: 'edit', task_id: task, goal: 'the lights hang', depends_on: ['no-such-step'] });
    expect(edit.content).toContain("Task not found: 'no-such-step'");
    expect(box.db().prepare('SELECT goal, depends_on FROM work WHERE id = ?').get(task)).toEqual({ goal: 'it is done', depends_on: '[]' });
  });
});
