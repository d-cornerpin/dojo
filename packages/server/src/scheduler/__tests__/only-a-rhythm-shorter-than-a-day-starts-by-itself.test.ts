// With no first time, a rhythm shorter than a day starts by itself (a task or watch now, a reminder after one
// interval); a day or longer still asks for one.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';

vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../agent/runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: async () => 'ran' }) }));
let reads = 0;
vi.mock('../../agent/web-tools.js', () => ({ webFetch: async () => { reads += 1; return 'Fetched from http://example.com/a:\n\nPrice $19'; } }));
const box = await import('./helpers/missed-runs-box.js');

beforeAll(() => { box.openBox(); box.at('2026-03-02T08:00:00Z'); });
afterAll(() => box.closeBox());

const watch = { kind: 'page', url: 'http://example.com/a' };
const hourly = { repeat_interval: 1, repeat_unit: 'hours' };
const idOf = (content: string): string => /task_id=([\w-]+)/.exec(content)![1]!;

const daily = { repeat_interval: 1, repeat_unit: 'days' };

describe('a repeat with no first time, shorter than a day', () => {
  it.each([
    ['a page watch as a reminder', { kind: 'reminder', what: 'Tell me what changed', watch, ...hourly }],
    ['a page watch as a task', { kind: 'task', title: 'Watch the page', goal: 'told of a change', watch, ...hourly }],
  ])('looks at once and then every hour: %s', async (_name, args) => {
    const before = reads;
    const made = await box.call('work_open', args);
    expect(made.isError, made.content).toBeFalsy();
    expect(made.content).toContain('Watching: first read');
    expect(reads).toBeGreaterThan(before);
    expect(box.nextRunOf(idOf(made.content))).toBeLessThanOrEqual(Date.parse('2026-03-02T09:00:00Z'));
  });

  it('runs now for a plain task, and the same call again is still a duplicate', async () => {
    const args = { kind: 'task', title: 'Check the backup', goal: 'it is checked', ...hourly };
    const made = await box.call('work_open', args);
    expect(made.isError, made.content).toBeFalsy();
    box.at('2026-03-02T08:00:20Z');
    expect((await box.call('work_open', args)).content).toContain('allow_duplicate=true');
    await box.checkScheduledTasks();
    expect(box.runsOf(idOf(made.content))).toBe(1);
  });

  it('first reminds after one interval, never at once', async () => {
    box.at('2026-03-02T08:00:00Z');
    const made = await box.call('work_open', { kind: 'reminder', what: 'Stretch', ...hourly });
    expect(made.content).toContain('task_id=');
    expect(box.nextRunOf(idOf(made.content))).toBe(Date.parse('2026-03-02T09:00:00Z'));
    await box.checkScheduledTasks();
    expect(box.runsOf(idOf(made.content))).toBe(0);
  });
});

describe('a repeat with no first time, a day or longer', () => {
  it.each([
    ['a task', { kind: 'task', title: 'Daily brief', goal: 'the owner has it', ...daily }, 'needs a first run time'],
    ['a reminder', { kind: 'reminder', what: 'Water the plants', ...daily }, 'ASK_USER'],
    ['a page watch', { kind: 'reminder', what: 'Tell me each day', watch, ...daily }, 'needs a first run time'],
  ])('asks for one and saves nothing: %s', async (_name, args, asks) => {
    const count = () => (box.db().prepare('SELECT COUNT(*) AS n FROM work').get() as { n: number }).n;
    const before = count();
    expect((await box.call('work_open', args)).content).toContain(asks);
    expect(count()).toBe(before);
  });
});

describe('the duplicate check sees the real time and rhythm of a repeat that started itself', () => {
  const opens = async (args: Record<string, unknown>) => expect((await box.call('work_open', args)).content).toContain('task_id=');
  const refused = async (args: Record<string, unknown>) => expect((await box.call('work_open', args)).content).toContain('allow_duplicate=true');
  const half = { repeat_interval: 30, repeat_unit: 'minutes' };

  it('opens a one-off and then an hourly one, and another rhythm, and refuses the same rhythm minutes later', async () => {
    box.at('2026-03-02T10:00:00Z');
    const call = { kind: 'reminder', what: 'Call the bank' };
    await opens({ ...call, when: '2026-03-02T15:00' });
    await opens({ ...call, when: '2026-03-02T16:00' });
    await opens({ ...call, ...hourly });
    await opens({ kind: 'reminder', what: 'Posture', ...hourly });
    await opens({ kind: 'reminder', what: 'Posture', ...half });
    box.at('2026-03-02T10:03:00Z');
    await refused({ kind: 'reminder', what: 'Posture', ...hourly });
  });

  it('opens an hourly page watch beside a one-off with its words, and one of another rhythm', async () => {
    box.at('2026-03-02T11:00:00Z');
    const prices = { kind: 'task', title: 'Prices', goal: 'told of a change' };
    await opens({ ...prices, scheduled_start: '2026-03-02T15:00' });
    await opens({ ...prices, watch, ...hourly });
    await opens({ ...prices, watch, ...half });
    box.at('2026-03-02T11:03:00Z');
    await refused({ ...prices, watch, ...hourly });
  });
});
