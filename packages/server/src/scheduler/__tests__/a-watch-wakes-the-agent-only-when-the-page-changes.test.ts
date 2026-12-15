// A page watch reads its page on its schedule with no model call and wakes the agent only when a line changed.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';

vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../agent/runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: async () => 'ran' }) }));
let page = '';
vi.mock('../../agent/web-tools.js', () => ({ webFetch: async (_agent: string, p: { url: string }) => page || `Fetched from ${p.url}:\n\n` }));
const box = await import('./helpers/missed-runs-box.js');
const { watchChainSettled, onTaskRunComplete } = await import('../runner.js');
const { OUTSIDE_OPEN, OUTSIDE_CLOSE } = await import('@dojo/shared');
const { standingOwnerNotices, sweepOwnerNotices } = await import('../../healer/owner-notice-kinds.js');
const { STOPPED_BY_USER } = await import('../../agent/abortable-call.js');

beforeAll(() => box.openBox());
afterAll(() => box.closeBox());

const URL = 'http://example.com/price';
const fetched = (text: string): string => `Fetched from ${URL}:\n\n${text}`;
let clock = Date.parse('2026-03-02T12:00:00Z');
const check = async (): Promise<void> => {
  clock += 10 * 60_000;
  box.at(new Date(clock).toISOString());
  await box.checkScheduledTasks();
  await watchChainSettled();
};
const pageWatch = async (title: string): Promise<{ id: string; said: string }> => {
  box.at(new Date(clock).toISOString());
  const made = await box.call('work_open', {
    kind: 'task', title, goal: 'tell me when the price changes',
    watch: { kind: 'page', url: URL }, scheduled_start: new Date(clock).toISOString().slice(0, 16),
    repeat_interval: 10, repeat_unit: 'minutes', allow_duplicate: true,
  });
  expect(made.isError, made.content).toBeFalsy();
  return { id: /task_id=([\w-]+)/.exec(made.content)![1]!, said: made.content };
};
const occurrences = (id: string): number => (box.db().prepare(
  "SELECT COUNT(*) AS n FROM work WHERE kind = 'occurrence' AND parent_id = ?",
).get(id) as { n: number }).n;
const seenOf = (id: string): { text?: string; error?: string } =>
  JSON.parse(String((box.db().prepare('SELECT watch_seen FROM work WHERE id = ?').get(id) as { watch_seen: string }).watch_seen)) ?? {};

describe('a watch wakes the agent only when the page changes', () => {
  it('is refused without how often to check, and saves nothing', async () => {
    const before = (box.db().prepare('SELECT COUNT(*) AS n FROM work').get() as { n: number }).n;
    const made = await box.call('work_open', { kind: 'task', title: 'No cadence', goal: 'watch it', watch: { kind: 'page', url: URL } });
    expect(made.content).toContain('Error: A page or command watch needs how often to check: repeat_interval with repeat_unit. Nothing was saved.');
    expect((box.db().prepare('SELECT COUNT(*) AS n FROM work').get() as { n: number }).n).toBe(before);
  });

  it('stores the first read when set up, ignores a moved clock, fires once with the changed lines, then waits again', async () => {
    page = fetched('Widget\nPrice $19\nupdated 3 minutes ago');
    const { id, said } = await pageWatch('Price watch');
    expect(said).toContain('Watching: first read 3 lines; you are woken only when it changes.');
    await check();
    expect(box.runsOf(id)).toBe(0);
    expect(seenOf(id).text).toContain('Price $19');

    page = fetched('Widget\nPrice $19\nupdated 4 minutes ago');
    await check();
    expect(occurrences(id)).toBe(0);

    page = fetched('Widget\nPrice $17\nupdated 5 minutes ago');
    await check();
    expect(box.runsOf(id)).toBe(1);
    const trigger = box.triggers().at(-1)!;
    const fenced = trigger.match(/\[EXTERNAL web page ([0-9a-f]{8}) from http:\/\/example\.com\/price:[^\]]*\]\n([\s\S]*?)\n\[END EXTERNAL web page \1\]/);
    expect(fenced, trigger).not.toBeNull();
    expect(fenced![2]).toContain('- Price $19');
    expect(fenced![2]).toContain('+ Price $17');
    expect(trigger).not.toContain(OUTSIDE_OPEN);
    expect(trigger).not.toContain(OUTSIDE_CLOSE);
    await onTaskRunComplete(id, 'complete', 'told the owner');

    await check();
    expect(box.runsOf(id)).toBe(1);
  });

  it('a first read that is not a page is never stored as the first read', async () => {
    page = STOPPED_BY_USER;
    const { id, said } = await pageWatch('Stopped watch');
    expect(said).toContain(`Watching: the first check failed (${STOPPED_BY_USER}); it is checked again on the schedule.`);
    await check();
    expect(box.runsOf(id)).toBe(0);
    expect(seenOf(id).text).toBeUndefined();

    page = fetched('Widget\nPrice $21');
    await check();
    expect(box.runsOf(id)).toBe(0);
    expect(seenOf(id).text).toContain('Price $21');
  });

  it('a watch that cannot check puts one card in front of the owner, which leaves once a check works', async () => {
    page = 'That URL returned HTTP 503 (Service Unavailable), so there is no page content to read.';
    const { id } = await pageWatch('Broken watch');
    const cards = (): string[] => standingOwnerNotices().filter((c) => c.cardKey === `routine:${id}`).map((c) => c.words);
    await check();
    expect(box.runsOf(id)).toBe(0);
    expect(cards()).toHaveLength(1);
    expect(cards()[0]).toContain('could not check: That URL returned HTTP 503');
    await check();
    expect(cards()).toHaveLength(1);

    page = fetched('Widget\nPrice $23');
    await check();
    sweepOwnerNotices();
    expect(cards()).toHaveLength(0);
  });
});
