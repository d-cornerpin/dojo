// Changing the hour of a paused reminder names no next run that will not come.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';

vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../agent/runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: async () => 'ran' }) }));
vi.mock('../clock.js', () => ({ runSchedulerTick: async () => 'ran' }));
const box = await import('./helpers/missed-runs-box.js');

beforeAll(() => box.openBox());
afterAll(() => box.closeBox());

const open = async (args: Record<string, unknown>): Promise<string> => {
  const made = await box.call('work_open', { kind: 'task', goal: 'it is done', allow_duplicate: true, ...args });
  expect(made.isError, made.content).toBeFalsy();
  return /task_id=([\w-]+)/.exec(made.content)![1]!;
};

describe('an edit of a paused routine', () => {
  it('says it is paused and names no next run', async () => {
    box.at('2026-03-02T09:00:00Z');
    const id = await open({ title: 'Feed the cat', scheduled_start: '2026-03-03T08:00:00Z', repeat_interval: 1, repeat_unit: 'days' });
    await box.call('work_schedule', { action: 'pause', task_id: id });
    const out = await box.call('work_update', { action: 'edit', task_id: id, scheduled_start: '2026-03-03T09:00:00Z' });
    expect(out.content).toContain('The schedule is paused');
    expect(out.content).not.toContain('Next run');
  });
});
