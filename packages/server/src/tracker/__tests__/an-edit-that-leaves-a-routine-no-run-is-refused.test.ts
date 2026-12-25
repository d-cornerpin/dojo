// An agent's edit that would leave a waiting routine nothing left to run is refused whole; one that leaves a run lands.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';

vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../agent/runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: async () => 'ran' }) }));
const box = await import('../../scheduler/__tests__/helpers/missed-runs-box.js');

beforeAll(() => box.openBox());
afterAll(() => box.closeBox());

const row = (id: string) => box.db().prepare('SELECT goal, repeat_end_type, repeat_end_value, schedule_status, next_run_at, updated_at FROM work WHERE id = ?').get(id);

describe('an edit of a routine that has run twice', () => {
  it('is refused when its new count is used up, and lands when a run is left', async () => {
    const id = await box.daily('Nightly brief', '2030-03-02T22:00:00Z');
    box.db().prepare('UPDATE work SET attempts = 2 WHERE id = ?').run(id);
    const before = row(id);
    const end = (count: string) => box.call('work_update', {
      action: 'edit', task_id: id, goal: 'something else', repeat_end_type: 'after_count', repeat_end_value: count,
    });

    const refused = await end('1');
    expect(refused.isError).toBe(true);
    expect(refused.content).toMatch(/no run left.*Nothing was saved/);
    expect(row(id)).toEqual(before);

    const saved = await end('3');
    expect(saved.isError, saved.content).toBe(false);
    expect(row(id)).toMatchObject({ schedule_status: 'waiting', next_run_at: Date.parse('2030-03-02T22:00:00Z') });
  });
});
