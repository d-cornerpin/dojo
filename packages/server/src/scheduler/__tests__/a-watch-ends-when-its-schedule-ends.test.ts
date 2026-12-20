// A watch whose schedule has ended ends with its run: no later meeting or message starts the routine again.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { v4 as uuidv4 } from 'uuid';
import type { MergedCalendarItem, AccountFailure, UnifiedSource } from '../../tools/unified-read.js';

vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../agent/runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: async () => 'ran' }) }));
const source: UnifiedSource = { providerLabel: 'Google', slot: 'owner', email: 'owner@example.com', labelKey: 'owner Google' };
let cal: { items: MergedCalendarItem[]; failures: AccountFailure[]; sources: UnifiedSource[]; emptySurfaces: UnifiedSource[] } =
  { items: [], failures: [], sources: [source], emptySurfaces: [] };
vi.mock('../../tools/unified-read.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../tools/unified-read.js')>()),
  calendarItems: async () => cal,
}));
const box = await import('./helpers/missed-runs-box.js');
const { watchChainSettled, onTaskRunComplete } = await import('../runner.js');
const { armWordCues } = await import('../watch.js');

beforeAll(() => box.openBox());
afterAll(() => box.closeBox());

const meeting = (title: string, startISO: string): MergedCalendarItem =>
  ({ title, startISO, allDay: false, when: `at ${startISO}`, sources: [source] });
const checkAt = async (iso: string): Promise<void> => {
  box.at(iso);
  await box.checkScheduledTasks();
  await watchChainSettled();
};
const row = (id: string): { schedule_status: string; next_run_at: number | null } =>
  box.db().prepare('SELECT schedule_status, next_run_at FROM work WHERE id = ?').get(id) as never;
// An inbound mail, recorded the way the mail path records one and handed to the words cues.
const landlordMail = (content: string): void => {
  const id = uuidv4();
  box.db().prepare("INSERT INTO messages (id, agent_id, role, content) VALUES (?, ?, 'user', ?)").run(id, box.MAIN, content);
  armWordCues(id, { channel: 'email', sender: 'landlord@example.com', senderName: 'the landlord' });
};

describe('a watch ends when its schedule ends', () => {
  it('a calendar watch set to run once completes after its run, and the next meeting starts nothing', async () => {
    cal = { ...cal, items: [
      meeting('Board review', '2026-03-02T10:00:00.000Z'),
      meeting('Board review', '2026-03-03T10:00:00.000Z'),
    ] };
    box.at('2026-03-02T09:30:00Z');
    const made = await box.call('work_open', {
      kind: 'task', title: 'Board notes, once', goal: 'send me the notes',
      watch: { kind: 'calendar', title: 'Board', minutesBefore: 20 },
      repeat_end_type: 'after_count', repeat_end_value: '1',
    });
    expect(made.isError, made.content).toBeFalsy();
    const id = /task_id=([\w-]+)/.exec(made.content)![1]!;

    await checkAt('2026-03-02T09:40:00Z');
    expect(box.runsOf(id)).toBe(1);
    await onTaskRunComplete(id, 'complete', 'sent the notes');
    expect(row(id).schedule_status).toBe('completed');
    expect(row(id).next_run_at).toBeNull();

    await checkAt('2026-03-03T09:40:00Z');
    expect(box.runsOf(id)).toBe(1);
    expect(row(id).schedule_status).toBe('completed');
  });

  it('a words watch whose end date has passed completes after its run, and later matching mail arms nothing', async () => {
    box.at('2026-03-02T12:00:00Z');
    const made = await box.call('work_open', {
      kind: 'task', title: 'Landlord mail, until the lease ends', goal: 'tell me when the landlord writes',
      watch: { kind: 'words', words: ['landlord'] },
      repeat_end_type: 'on_date', repeat_end_value: '2026-03-01',
    });
    expect(made.isError, made.content).toBeFalsy();
    const id = /task_id=([\w-]+)/.exec(made.content)![1]!;

    landlordMail('the landlord wrote about the boiler');
    await box.checkScheduledTasks();
    await watchChainSettled();
    expect(box.runsOf(id)).toBe(1);
    await onTaskRunComplete(id, 'complete', 'told the owner');
    expect(row(id).schedule_status).toBe('completed');

    box.at('2026-03-05T12:00:00Z');
    landlordMail('the landlord wrote again');
    await box.checkScheduledTasks();
    await watchChainSettled();
    expect(box.runsOf(id)).toBe(1);
    expect(row(id).schedule_status).toBe('completed');
  });

  it('a calendar watch whose end date has passed starts no run for a later meeting, and is closed', async () => {
    cal = { ...cal, items: [] };
    box.at('2026-03-02T09:30:00Z');
    const made = await box.call('work_open', {
      kind: 'task', title: 'Board notes, until the 2nd', goal: 'send me the notes',
      watch: { kind: 'calendar', title: 'Board', minutesBefore: 20 },
      repeat_end_type: 'on_date', repeat_end_value: '2026-03-02',
    });
    expect(made.isError, made.content).toBeFalsy();
    const id = /task_id=([\w-]+)/.exec(made.content)![1]!;
    await checkAt('2026-03-02T09:40:00Z');
    expect(box.runsOf(id)).toBe(0);

    cal = { ...cal, items: [meeting('Board review', '2026-03-05T10:00:00.000Z')] };
    await checkAt('2026-03-05T09:45:00Z');
    expect(box.runsOf(id)).toBe(0);
    expect(row(id).schedule_status).toBe('completed');
    expect(row(id).next_run_at).toBeNull();
  });

  it('a calendar watch that never ends waits again with a next read after its run', async () => {
    cal = { ...cal, items: [meeting('Board review', '2026-03-02T10:00:00.000Z')] };
    box.at('2026-03-02T09:30:00Z');
    const made = await box.call('work_open', {
      kind: 'task', title: 'Board notes, always', goal: 'send me the notes',
      watch: { kind: 'calendar', title: 'Board', minutesBefore: 20 },
    });
    expect(made.isError, made.content).toBeFalsy();
    const id = /task_id=([\w-]+)/.exec(made.content)![1]!;

    await checkAt('2026-03-02T09:40:00Z');
    expect(box.runsOf(id)).toBe(1);
    await onTaskRunComplete(id, 'complete', 'sent the notes');
    expect(row(id).schedule_status).toBe('waiting');
    expect(row(id).next_run_at).not.toBeNull();
  });
});
