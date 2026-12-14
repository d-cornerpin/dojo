// A note left on a routine since its last run reaches the next run's message once.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';

vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../agent/runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: async () => 'ran' }) }));
const box = await import('./helpers/missed-runs-box.js');
const { onTaskRunComplete } = await import('../runner.js');

beforeAll(() => box.openBox());
afterAll(() => box.closeBox());

/** Fire the run due at `iso` (one minute after it) and return its message. */
async function runAt(id: string, iso: string): Promise<string> {
  box.at(new Date(Date.parse(iso) + 60_000).toISOString());
  const before = box.runsOf(id);
  await box.checkScheduledTasks();
  expect(box.runsOf(id)).toBe(before + 1);
  return box.triggers().at(-1)!;
}

describe('a note left on a routine reaches its next run', () => {
  it('the newest note since the last run is in the next run only', async () => {
    box.at('2026-03-02T12:00:00Z');
    const id = await box.daily('Daily digest', '2026-03-02T13:00:00Z');
    await runAt(id, '2026-03-02T13:00:00Z');
    await onTaskRunComplete(id, 'complete', 'sent');

    box.at('2026-03-02T18:00:00Z');
    const noted = await box.call('work_note', { task_id: id, notes: 'skip the weather' });
    expect(noted.isError, noted.content).toBeFalsy();

    const second = await runAt(id, '2026-03-03T13:00:00Z');
    expect(second).toContain('Note left for this run (');
    expect(second).toContain('by you): skip the weather');
    await onTaskRunComplete(id, 'complete', 'sent');

    const third = await runAt(id, '2026-03-04T13:00:00Z');
    expect(third).not.toContain('skip the weather');
  });

  it('a routine with no notes has no note line', async () => {
    box.at('2026-03-10T12:00:00Z');
    const id = await box.daily('Quiet digest', '2026-03-10T13:00:00Z');
    const msg = await runAt(id, '2026-03-10T13:00:00Z');
    expect(msg).not.toContain('Note left for this run');
  });
});
