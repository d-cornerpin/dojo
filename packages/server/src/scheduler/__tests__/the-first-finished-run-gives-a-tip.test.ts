// The first scheduled run that finishes complete tells the owner, once ever, where to see each run; a failed run
// tells nothing and does not use the tip up.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';

const frames = vi.hoisted(() => [] as Array<{ error?: string; cardKey?: string }>);
vi.mock('../../gateway/ws.js', () => ({ broadcast: (f: object) => { frames.push(f); }, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../agent/v2/loop.js', () => ({ runV2Turn: async () => {} }));
const box = await import('./helpers/missed-runs-box.js');
const { onTaskRunComplete } = await import('../runner.js');

beforeAll(() => box.openBox());
afterAll(() => box.closeBox());

const tips = () => frames.filter((f) => f.cardKey === 'tip:schedule');

/** A repeating schedule whose first run has fired and is open. */
async function running(title: string, day: string): Promise<string> {
  box.at(`${day}T12:00:00Z`);
  const made = await box.call('work_open', { kind: 'task', goal: 'it is done', title, scheduled_start: `${day}T12:05:00Z`, repeat_interval: 1, repeat_unit: 'days' });
  expect(made.isError, made.content).toBeFalsy();
  const id = /task_id=([\w-]+)/.exec(made.content)![1]!;
  box.at(`${day}T12:05:30Z`);
  await box.checkScheduledTasks();
  return id;
}

describe('the first finished run', () => {
  it('a run ending failed on a fresh database gives no tip', async () => {
    expect(await onTaskRunComplete(await running('Water the plants', '2026-03-02'), 'failed', 'could not')).toBe(true);
    expect(tips()).toHaveLength(0);
  });

  it('a later run ending complete gives one tip naming its schedule', async () => {
    expect(await onTaskRunComplete(await running('Back up the photos', '2026-03-03'), 'complete', 'backed up')).toBe(true);
    expect(tips()).toHaveLength(1);
    expect(tips()[0].error).toContain('Back up the photos');
  });

  it('a second schedule ending complete gives no second tip', async () => {
    expect(await onTaskRunComplete(await running('Sort the inbox', '2026-03-04'), 'complete', 'sorted')).toBe(true);
    expect(tips()).toHaveLength(1);
  });
});
