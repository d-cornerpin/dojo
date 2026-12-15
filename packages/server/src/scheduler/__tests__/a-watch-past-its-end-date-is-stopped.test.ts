// A watch whose end date has passed is stopped: it is not left waiting with no next time, nor armed for another run.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';

vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../agent/runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: async () => 'ran' }) }));
let page = '';
vi.mock('../../agent/web-tools.js', () => ({ webFetch: async (_agent: string, p: { url: string }) => page || `Fetched from ${p.url}:\n\n` }));
const box = await import('./helpers/missed-runs-box.js');
const { watchChainSettled } = await import('../runner.js');
const { insertMessage } = await import('../../memory/message-store.js');
const { recordInboundMeta } = await import('../../agent/v2/inbound-channel.js');
const { outsideSpan, fenceMarkedSpan } = await import('@dojo/shared');
const { listTaskLog } = await import('../../tracker/task-log.js');

beforeAll(() => box.openBox());
afterAll(() => box.closeBox());

const URL = 'http://example.com/price';
const fetched = (text: string): string => `Fetched from ${URL}:\n\n${text}`;
let clock = Date.parse('2026-03-02T12:00:00Z');
const at = (iso: string): void => { clock = Date.parse(iso); box.at(iso); };
const check = async (): Promise<void> => {
  clock += 10 * 60_000;
  box.at(new Date(clock).toISOString());
  await box.checkScheduledTasks();
  await watchChainSettled();
};
const rowOf = (id: string): { schedule_status: string; next_run_at: number | null; watch_seen: string | null } =>
  box.db().prepare('SELECT schedule_status, next_run_at, watch_seen FROM work WHERE id = ?').get(id) as never;
const opened = async (args: Record<string, unknown>): Promise<string> => {
  const made = await box.call('work_open', args);
  expect(made.isError, made.content).toBeFalsy();
  return /task_id=([\w-]+)/.exec(made.content)![1]!;
};
const pageWatch = (endValue: string): Promise<string> => opened({
  kind: 'task', title: 'Price watch', goal: 'tell me when the price changes',
  watch: { kind: 'page', url: URL }, scheduled_start: new Date(clock).toISOString().slice(0, 16),
  repeat_interval: 10, repeat_unit: 'minutes', allow_duplicate: true,
  repeat_end_type: 'on_date', repeat_end_value: endValue,
});
const trail = (id: string): (string | null)[] => listTaskLog(id).map((e) => e.actionTaken);

describe('a watch past its end date is stopped', () => {
  it('a page watch whose end date passes between two checks is closed: completed, no next time, a line on the trail', async () => {
    page = fetched('Widget\nPrice $19\nupdated 3 minutes ago');
    at('2026-03-02T12:00:00Z');
    const id = await pageWatch('2026-03-02T12:25');

    await check(); // 12:10: unchanged page; the next check at 12:20 is still inside the end date
    expect(rowOf(id).schedule_status).toBe('waiting');
    expect(box.nextRunOf(id)).toBe(Date.parse('2026-03-02T12:20:00.000Z'));

    await check(); // 12:20: unchanged page, but the next check at 12:30 is past the end date
    expect(rowOf(id).schedule_status).toBe('completed');
    expect(box.nextRunOf(id)).toBeNull();
    expect(trail(id)).toContain("the watch's schedule ended");
    expect(box.runsOf(id)).toBe(0);
    expect(JSON.parse(rowOf(id).watch_seen ?? '{}').text).toContain('Price $19');
  });

  it('a words cue whose end date has passed is closed by a matching message instead of being armed', async () => {
    at('2026-03-02T12:00:00Z');
    const id = await opened({
      kind: 'reminder', what: 'Ask about the deposit', watch: { kind: 'words', words: ['deposit'] },
      repeat_end_type: 'on_date', repeat_end_value: '2026-03-02T12:05',
    });

    at('2026-03-02T12:10:00Z'); // the end date passed between the cue's start and this mail
    const content = fenceMarkedSpan(`[SOURCE: EMAIL from flat@example.com] Account: owner mailbox, reply to this\n${outsideSpan('the deposit is due on Friday')}`, 'email', 'flat@example.com');
    const { id: msgId } = insertMessage({ agentId: box.MAIN, role: 'user', content });
    recordInboundMeta(msgId, { channel: 'email', sender: 'flat@example.com' });
    await box.checkScheduledTasks();
    await watchChainSettled();
    expect(box.runsOf(id)).toBe(0);
    expect(rowOf(id).schedule_status).toBe('completed');
    expect(box.nextRunOf(id)).toBeNull();
  });

  it('a page watch whose end date has not passed keeps its next check', async () => {
    at('2026-03-02T14:00:00Z');
    const id = await pageWatch('2026-03-02T15:00');
    await check(); // 14:10: unchanged page, the next check at 14:20 is well inside the end date
    expect(rowOf(id).schedule_status).toBe('waiting');
    expect(box.nextRunOf(id)).toBe(Date.parse('2026-03-02T14:20:00.000Z'));
  });
});
