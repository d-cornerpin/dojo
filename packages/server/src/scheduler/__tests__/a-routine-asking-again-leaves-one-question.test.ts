// A routine that asks the owner the same thing on each run leaves one waiting question, not one for each run.
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../agent/v2/loop.js', () => ({ runV2Turn: async () => {} }));
const box = await import('./helpers/reminders-box.js');
const { at, db, turn, line, reminder, openRun, checkScheduledTasks, closeRunsThatDelivered, call } = box;
beforeAll(() => box.openBox());
afterAll(() => box.closeBox());

it('three runs, no answer: one question waits', async () => {
  at('2026-03-02T07:30:00Z');
  const task = await reminder('Pills', '2026-03-02T07:45:00Z', 60);
  for (const h of ['07', '08', '09']) {
    at(`2026-03-02T${h}:45:25Z`);
    await checkScheduledTasks();
    await turn({ kind: 'occurrence', id: openRun(task) }, async () => {
      const r = await call('work_open', { kind: 'task', assigned_to: 'user', title: 'Did you take the pills?' });
      expect(r.content).toContain('[OK]');
      line('Did you take the pills?', 'dashboard');
    });
    await closeRunsThatDelivered();
  }
  expect(db().prepare("SELECT COUNT(DISTINCT origin_turn) FROM work WHERE root_kind = 'owner'").pluck().get()).toBe(3);
  expect(db().prepare("SELECT COUNT(*) FROM work WHERE root_kind = 'owner' AND state = 'open'").pluck().get()).toBe(1);
});
