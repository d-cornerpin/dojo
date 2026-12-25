// A watched task is checked only when the steps before it are done, and a pause that lands while a check is
// being read keeps what the check saw for later.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import type { MergedCalendarItem, UnifiedSource } from '../../tools/unified-read.js';

vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../agent/runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: async () => 'ran' }) }));
const source: UnifiedSource = { providerLabel: 'Google', slot: 'owner', email: 'owner@example.com', labelKey: 'owner Google' };
let during: () => Promise<void> = async () => {};
const meeting: MergedCalendarItem = { title: 'Board review', startISO: '2026-03-02T10:00:00.000Z', allDay: false, when: 'at ten', sources: [source] };
vi.mock('../../tools/unified-read.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../tools/unified-read.js')>()),
  calendarItems: async () => { await during(); return { items: [meeting], failures: [], sources: [source], emptySurfaces: [] }; },
}));
const box = await import('./helpers/missed-runs-box.js');
const { watchChainSettled } = await import('../runner.js');
const { decide } = await import('../../work/done/decide.js');

beforeAll(() => box.openBox());
afterAll(() => box.closeBox());

const open = async (args: Record<string, unknown>): Promise<string> => {
  const made = await box.call('work_open', { kind: 'task', goal: 'it is done', allow_duplicate: true, ...args });
  expect(made.isError, made.content).toBeFalsy();
  return /task_id=([\w-]+)/.exec(made.content)![1]!;
};
const watch = { kind: 'calendar', title: 'Board', minutesBefore: 20 };
const check = async (iso: string): Promise<void> => {
  box.at(iso);
  await box.checkScheduledTasks();
  await watchChainSettled();
};

describe('a watch that may not fire yet', () => {
  it('starts nothing while the step before it is open', async () => {
    box.at('2026-03-02T09:30:00Z');
    const first = await open({ title: 'Review the draft' });
    const id = await open({ title: 'Send the notes', watch, depends_on: [first] });
    await check('2026-03-02T09:45:00Z');
    expect(box.runsOf(id)).toBe(0);
    expect(decide({ workId: first, deciderAgentId: null, verdict: 'owner_done', reason: 'reviewed it myself' }).kind).toBe('decided');
    await check('2026-03-02T09:46:00Z');
    expect(box.runsOf(id)).toBe(1);
  });

  it('paused during the check, it still alerts for that meeting when resumed', async () => {
    box.at('2026-03-02T09:30:00Z');
    const id = await open({ title: 'Meeting alert', watch });
    during = async () => { during = async () => {}; await box.call('work_schedule', { action: 'pause', task_id: id, reason: 'not now' }); };
    await check('2026-03-02T09:45:00Z');
    expect(box.runsOf(id)).toBe(0);
    await box.call('work_schedule', { action: 'resume', task_id: id, reason: 'go on' });
    await check('2026-03-02T09:46:00Z');
    expect(box.runsOf(id)).toBe(1);
  });
});
