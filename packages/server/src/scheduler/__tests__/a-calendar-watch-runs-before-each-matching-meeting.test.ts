// A calendar watch runs once before each matching meeting and re-reads the calendar in between, with no model call.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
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
const { standingOwnerNotices } = await import('../../healer/owner-notice-kinds.js');

beforeAll(() => box.openBox());
afterAll(() => box.closeBox());

const meeting = (title: string, startISO: string, allDay = false): MergedCalendarItem =>
  ({ title, startISO, allDay, when: `at ${startISO}`, sources: [source] });
const checkAt = async (iso: string): Promise<void> => {
  box.at(iso);
  await box.checkScheduledTasks();
  await watchChainSettled();
};
const row = (id: string): { schedule_status: string; next_run_at: number | null; repeat_end_type: string } =>
  box.db().prepare('SELECT schedule_status, next_run_at, repeat_end_type FROM work WHERE id = ?').get(id) as never;
// Made with no clock fields: its first read is armed at the creation time and it never ends on its own.
const calendarWatch = async (title: string, createdIso: string): Promise<string> => {
  box.at(createdIso);
  const made = await box.call('work_open', { kind: 'task', title, goal: 'send me the notes', watch: { kind: 'calendar', title: 'Board', minutesBefore: 20 } });
  expect(made.isError, made.content).toBeFalsy();
  const id = /task_id=([\w-]+)/.exec(made.content)![1]!;
  expect(row(id)).toMatchObject({ next_run_at: Date.parse(createdIso), repeat_end_type: 'never' });
  return id;
};

describe('a calendar watch runs before each matching meeting', () => {
  it('runs twenty minutes before each Board meeting, once each, and never for an all-day one', async () => {
    cal = { ...cal, items: [
      meeting('Board offsite', '2026-03-03', true),
      meeting('Board review', '2026-03-02T10:00:00.000Z'),
      meeting('Board review', '2026-03-03T10:00:00.000Z'),
      meeting('Lunch', '2026-03-02T09:45:00.000Z'),
    ] };
    const id = await calendarWatch('Board notes', '2026-03-02T09:30:00Z');

    await checkAt('2026-03-02T09:30:00Z');
    expect(box.runsOf(id)).toBe(0);
    expect(box.nextRunOf(id)).toBe(Date.parse('2026-03-02T09:40:00Z'));

    await checkAt('2026-03-02T09:40:00Z');
    expect(box.runsOf(id)).toBe(1);
    const fired = box.triggers().at(-1)!;
    const fenced = fired.match(/\[EXTERNAL calendar event ([0-9a-f]{8}) from the calendar:[^\]]*\]\n([\s\S]*?)\n\[END EXTERNAL calendar event \1\]/);
    expect(fenced, fired).not.toBeNull();
    expect(fenced![2]).toContain('Board review');
    await onTaskRunComplete(id, 'complete', 'sent the notes');
    expect(row(id).schedule_status).toBe('waiting');
    expect(row(id).next_run_at).not.toBeNull();

    await checkAt('2026-03-02T09:41:00Z');
    expect(box.runsOf(id)).toBe(1);

    await checkAt('2026-03-02T23:45:00Z');
    expect(box.runsOf(id)).toBe(1);

    await checkAt('2026-03-03T09:40:00Z');
    expect(box.runsOf(id)).toBe(2);
    expect(box.triggers().at(-1)).toContain('2026-03-03T10:00:00.000Z');
  });

  it('a calendar that cannot be read puts one card in front of the owner', async () => {
    cal = { items: [], failures: [{ label: 'owner Google', error: 'sign-in expired' }], sources: [source], emptySurfaces: [] };
    const id = await calendarWatch('Board, unreadable', '2026-03-04T09:00:00Z');
    const cards = (): string[] => standingOwnerNotices().filter((c) => c.cardKey === `routine:${id}`).map((c) => c.words);
    await checkAt('2026-03-04T09:00:00Z');
    expect(cards()).toHaveLength(1);
    expect(cards()[0]).toContain('could not check:');
    await checkAt('2026-03-04T09:20:00Z');
    expect(cards()).toHaveLength(1);
    expect(box.runsOf(id)).toBe(0);
  });

  it('is refused without a usable minutesBefore, and saves nothing', async () => {
    const before = (box.db().prepare('SELECT COUNT(*) AS n FROM work').get() as { n: number }).n;
    const made = await box.call('work_open', { kind: 'task', title: 'Bad', goal: 'x', watch: { kind: 'calendar', title: 'Board', minutesBefore: 0 } });
    expect(made.content).toContain('A calendar watch needs title (words in the meeting\'s name) and minutesBefore (1 to 1440).');
    expect((box.db().prepare('SELECT COUNT(*) AS n FROM work').get() as { n: number }).n).toBe(before);
  });
});
