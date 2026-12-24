// A one-off task paused until a time that cannot be read is not paused: the call says so instead of holding it for ever.
import { it, expect, beforeAll, afterAll, vi } from 'vitest';

vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../agent/runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: async () => 'ran' }) }));
const box = await import('../../scheduler/__tests__/helpers/missed-runs-box.js');

beforeAll(() => box.openBox());
afterAll(() => box.closeBox());

it('a pause until a time that cannot be read is refused and holds nothing', async () => {
  const made = await box.call('work_open', { kind: 'task', title: 'Call the vendor', goal: 'the vendor answered' });
  const id = /task_id=([\w-]+)/.exec(made.content)![1]!;
  const pause = (resume_at: string) => box.call('work_update', {
    action: 'status', task_id: id, status: 'paused', notes: 'waiting for the vendor to call back', resume_at,
  });
  const held = () => box.db().prepare('SELECT hold_kind, paused_until FROM work WHERE id = ?').get(id);

  expect((await pause('next Monday')).content).toContain('resume_at="next Monday" is not a parseable datetime');
  expect(held()).toEqual({ hold_kind: null, paused_until: null });
  await pause('2030-01-07T09:00');
  expect(held()).toEqual({ hold_kind: 'paused', paused_until: Date.parse('2030-01-07T09:00:00Z') });
});
