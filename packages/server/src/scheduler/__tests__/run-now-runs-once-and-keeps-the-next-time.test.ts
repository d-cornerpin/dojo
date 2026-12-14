// "Run now" on a repeating task fires one extra run at once through the one tick, and its next scheduled time stays.
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';

vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../agent/runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: async () => 'ran' }) }));
const kick = vi.hoisted(() => vi.fn(async () => 'ran'));
vi.mock('../clock.js', () => ({ runSchedulerTick: kick }));
const box = await import('./helpers/missed-runs-box.js');
const { trackerRunNow } = await import('../../tracker/tools.js');
const { onTaskRunComplete } = await import('../runner.js');
const { trackerRouter } = await import('../../gateway/routes/tracker.js');

beforeAll(() => box.openBox());
afterAll(() => box.closeBox());
beforeEach(() => kick.mockClear());

const open = async (args: Record<string, unknown>): Promise<string> => {
  const made = await box.call('work_open', { kind: 'task', goal: 'it is done', allow_duplicate: true, ...args });
  expect(made.isError, made.content).toBeFalsy();
  return /task_id=([\w-]+)/.exec(made.content)![1]!;
};
const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

describe('run now runs once and keeps the next time', () => {
  it('a daily 08:00 task at 14:00 runs once now and next runs tomorrow at 08:00', async () => {
    box.at('2026-03-02T14:00:00Z');
    const id = await open({ title: 'Morning brief', scheduled_start: '2026-03-03T08:00:00Z', repeat_interval: 1, repeat_unit: 'days' });
    const out = trackerRunNow(box.MAIN, { taskId: id });
    expect(out).toMatch(/^Running "Morning brief" now\. The next scheduled run stays at /);
    await settle();
    expect(kick).toHaveBeenCalledTimes(1);
    await box.checkScheduledTasks();
    expect(box.runsOf(id)).toBe(1);
    expect(box.nextRunOf(id)).toBe(Date.parse('2026-03-03T08:00:00Z'));
  });

  it('an every-2-hours task anchored at 08:00 keeps 10:00 when run at 09:30', async () => {
    box.at('2026-03-04T07:00:00Z');
    const id = await open({ title: 'Inbox sweep', scheduled_start: '2026-03-04T08:00:00Z', repeat_interval: 2, repeat_unit: 'hours' });
    box.at('2026-03-04T09:30:00Z');
    expect(trackerRunNow(box.MAIN, { taskId: id })).toMatch(/^Running "Inbox sweep" now\./);
    await box.checkScheduledTasks();
    expect(box.nextRunOf(id)).toBe(Date.parse('2026-03-04T10:00:00Z'));
  });

  it('a paused task, a running one and a one-time one are refused and fire nothing', async () => {
    box.at('2026-03-05T07:00:00Z');
    const paused = await open({ title: 'Paused one', scheduled_start: '2026-03-05T20:00:00Z', repeat_interval: 1, repeat_unit: 'days' });
    expect((await box.call('work_schedule', { action: 'pause', task_id: paused })).isError).toBeFalsy();
    const running = await open({ title: 'Running one', scheduled_start: '2026-03-05T20:00:00Z', repeat_interval: 1, repeat_unit: 'days' });
    box.db().prepare("UPDATE work SET schedule_status = 'running' WHERE id = ?").run(running);
    const once = await open({ title: 'Once', scheduled_start: '2026-03-05T20:00:00Z' });
    expect(trackerRunNow(box.MAIN, { taskId: paused })).toBe('Refused: The schedule is paused; resume it first.');
    expect(trackerRunNow(box.MAIN, { taskId: running })).toBe('Refused: A run is going on now.');
    expect(trackerRunNow(box.MAIN, { taskId: once })).toBe('Refused: This task runs once; change its time instead.');
    await box.checkScheduledTasks();
    expect([box.runsOf(paused), box.runsOf(running), box.runsOf(once)]).toEqual([0, 0, 0]);
    expect(kick).not.toHaveBeenCalled();
  });

  it('a run now of an "after 3 runs" task counts as one run and leaves 2', async () => {
    box.at('2026-03-06T07:00:00Z');
    const id = await open({ title: 'Three times', scheduled_start: '2026-03-06T20:00:00Z', repeat_interval: 1, repeat_unit: 'days', repeat_end_type: 'after_count', repeat_end_value: '3' });
    trackerRunNow(box.MAIN, { taskId: id });
    await box.checkScheduledTasks();
    await onTaskRunComplete(id, 'complete', 'done');
    const row = box.db().prepare('SELECT attempts, schedule_status FROM work WHERE id = ?').get(id) as { attempts: number; schedule_status: string };
    expect(row).toEqual({ attempts: 1, schedule_status: 'waiting' });
    expect(box.nextRunOf(id)).toBe(Date.parse('2026-03-06T20:00:00Z'));
  });

  it('the agent asks for it with work_schedule(action="run_now")', async () => {
    box.at('2026-03-07T14:00:00Z');
    const id = await open({ title: 'Evening digest', scheduled_start: '2026-03-07T20:00:00Z', repeat_interval: 1, repeat_unit: 'days' });
    const out = await box.call('work_schedule', { action: 'run_now', task_id: id });
    expect(out.isError, out.content).toBeFalsy();
    expect(out.content.startsWith('Running "')).toBe(true);
    expect(out.content).toContain('The next scheduled run stays at');
  });

  it('the dashboard route runs a routine now, and refuses a paused one', async () => {
    box.at('2026-03-08T14:00:00Z');
    const daily = await open({ title: 'Plant watering', scheduled_start: '2026-03-08T20:00:00Z', repeat_interval: 1, repeat_unit: 'days' });
    const paused = await open({ title: 'Paused watering', scheduled_start: '2026-03-08T20:00:00Z', repeat_interval: 1, repeat_unit: 'days' });
    expect((await box.call('work_schedule', { action: 'pause', task_id: paused })).isError).toBeFalsy();
    const ran = await trackerRouter.request(`/tasks/${daily}/run-now`, { method: 'POST' });
    expect((await ran.json() as { ok: boolean }).ok).toBe(true);
    const refused = await trackerRouter.request(`/tasks/${paused}/run-now`, { method: 'POST' });
    expect(refused.status).toBe(409);
    expect(await refused.json()).toEqual({ ok: false, error: 'The schedule is paused; resume it first.' });
  });
});
