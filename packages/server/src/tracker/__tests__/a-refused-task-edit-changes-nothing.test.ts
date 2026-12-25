// An edit that is refused for one field leaves every other field, the goal included, as it was.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';

vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../agent/runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: async () => 'ran' }) }));
const box = await import('../../scheduler/__tests__/helpers/missed-runs-box.js');

beforeAll(() => box.openBox());
afterAll(() => box.closeBox());

describe('a refused task edit', () => {
  it('does not change the goal', async () => {
    const id = await box.daily('Nightly brief', '2030-03-02T22:00:00Z');
    const made = await box.call('work_update', { action: 'edit', task_id: id, goal: 'something easier', title: '  ' });
    expect(made.content).toContain('title cannot be empty');
    expect(box.db().prepare('SELECT goal FROM work WHERE id = ?').get(id)).toEqual({ goal: 'it is sent every day' });
  });
});
