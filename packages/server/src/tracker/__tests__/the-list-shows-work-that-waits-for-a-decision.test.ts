// The agents' list of open work shows what waits for a decision, tasks and projects alike, until it has ended.
import { it, expect, beforeAll, afterAll, vi } from 'vitest';

vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../agent/runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: async () => 'ran' }) }));
const box = await import('../../scheduler/__tests__/helpers/missed-runs-box.js');

beforeAll(() => box.openBox());
afterAll(() => box.closeBox());

it('handed-in tasks and unfinished projects are listed, and ended ones are not', async () => {
  const task = await box.call('work_open', { kind: 'task', title: 'Write the letter', goal: 'the letter is written' });
  const project = await box.call('work_open', {
    kind: 'project', title: 'The party',
    plan: { approach: 'one step', steps: [{ title: 'Send the invitations', how: 'by mail', done: 'every guest has one' }] },
  });
  const ids = [/task_id=([\w-]+)/.exec(task.content)![1]!, /project_id=([\w-]+)/.exec(project.content)![1]!, /ID: ([\w-]+)/.exec(project.content)![1]!];
  const to = (state: string) => ids.forEach((id) => box.db().prepare('UPDATE work SET state = ?, closed_at = ? WHERE id = ?').run(state, state === 'abandoned' ? Date.now() : null, id));
  const list = async () => (await box.call('work_update', { action: 'list' })).content;

  to('handed_in');
  const waiting = await list();
  expect(waiting).toContain('Handed In, waiting for a decision (2):');
  expect(waiting).toContain('Write the letter');
  expect(waiting).toMatch(/Active Projects \(1\):\n.*The party.*\[handed in\]/);
  expect(waiting).not.toContain('No active tasks.');

  to('abandoned');
  const ended = await list();
  expect(ended).toContain('No active projects.');
  expect(ended).toContain('No active tasks.');
  expect((await box.call('work_update', { action: 'get', task_id: ids[1] })).content).toContain('Cancelled: 1');
});
