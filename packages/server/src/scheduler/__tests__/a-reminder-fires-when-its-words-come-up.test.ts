// A reminder can wait for words instead of a time: it is dormant until a message with them arrives.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';

vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../agent/runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: async () => 'ran' }) }));
const box = await import('./helpers/missed-runs-box.js');
const { watchChainSettled, onTaskRunComplete } = await import('../runner.js');
const { insertMessage } = await import('../../memory/message-store.js');
const { recordInboundMeta } = await import('../../agent/v2/inbound-channel.js');
const { outsideSpan, fenceMarkedSpan, OUTSIDE_OPEN, OUTSIDE_CLOSE } = await import('@dojo/shared');

beforeAll(() => box.openBox());
afterAll(() => box.closeBox());

const rowOf = (id: string) => box.db().prepare(
  'SELECT task_kind, watch_json, next_run_at, schedule_status FROM work WHERE id = ?',
).get(id) as Record<string, unknown>;

const cue = async (word: string, extra: Record<string, unknown> = {}): Promise<string> => {
  const made = await box.call('work_open', { kind: 'reminder', what: `Ask about ${word}`, watch: { kind: 'words', words: [word] }, ...extra });
  return /task_id=([\w-]+)/.exec(made.content)![1]!;
};
/** An inbound mail as the mail door records it: the platform's line outside, the sender's words fenced. */
const mail = async (sender: string | null, words: string): Promise<void> => {
  const content = fenceMarkedSpan(`[SOURCE: EMAIL from ${sender ?? 'unknown'}] Account: owner mailbox, reply to this\n${outsideSpan(words)}`, 'email', sender ?? 'unknown');
  const { id } = insertMessage({ agentId: box.MAIN, role: 'user', content });
  recordInboundMeta(id, { channel: 'email', sender });
  await box.checkScheduledTasks();
  await watchChainSettled();
};

describe('a reminder fires when its words come up', () => {
  it('a reminder with a words watch and no time is made dormant, and one with neither still asks for a time', async () => {
    box.at('2026-03-02T12:00:00Z');
    const made = await box.call('work_open', { kind: 'reminder', what: 'Ask about the deposit', watch: { kind: 'words', words: ['landlord'] } });
    expect(made.content).not.toMatch(/^ASK_USER:/);
    expect(made.content).toContain('Waits for a message with: landlord');
    expect(made.content).not.toMatch(/\(local\)|local time/);
    const id = /task_id=([\w-]+)/.exec(made.content)![1]!;
    const row = rowOf(id);
    expect(row).toMatchObject({ task_kind: 'reminder', next_run_at: null, schedule_status: 'waiting' });
    expect(row.watch_json).not.toBeNull();

    const asked = await box.call('work_open', { kind: 'reminder', what: 'Ask about the deposit' });
    expect(asked.content).toMatch(/^ASK_USER:/);
  });

  it('an edit names a time only when it gave one', async () => {
    const id = await cue('gardener');
    const ended = await box.call('work_update', { action: 'edit', task_id: id, repeat_end_type: 'on_date', repeat_end_value: '2026-06-01' });
    expect(ended.content).toContain('[OK]');
    expect(ended.content).not.toMatch(/\(local\)|local time/);
    const timed = await box.call('work_update', { action: 'edit', task_id: id, scheduled_start: '2026-03-04T09:00' });
    expect(timed.content).toContain('Scheduled (local)');
  });

  it('a mail with the words arms the reminder once, and its run quotes the mail fenced and names the sender', async () => {
    const id = await cue('landlord');
    await mail('landlord@example.com', 'Hi, the rent is due on Friday.');
    expect(box.runsOf(id)).toBe(1);
    const trigger = box.triggers().at(-1)!;
    const fenced = trigger.match(/\[EXTERNAL email ([0-9a-f]{8}) from landlord@example\.com:[^\]]*\]\n([\s\S]*?)\n\[END EXTERNAL email \1\]/);
    expect(fenced, trigger).not.toBeNull();
    expect(fenced![2]).toContain('Hi, the rent is due on Friday.');
    expect(trigger.indexOf('It came up in a message from')).toBeLessThan(fenced!.index);
    expect(trigger).not.toContain(OUTSIDE_OPEN);
    expect(trigger).not.toContain(OUTSIDE_CLOSE);

    await mail('landlord@example.com', 'One more thing about the keys.');
    expect(box.runsOf(id)).toBe(1);

    await onTaskRunComplete(id, 'complete', 'told the owner');
    expect(rowOf(id).schedule_status).toBe('completed');
  });

  it('an every-time reminder waits again after its run and fires on the next mail', async () => {
    const id = await cue('plumber', { repeat_end_type: 'never' });
    await mail('office@example.com', 'The plumber can come on Tuesday.');
    expect(box.runsOf(id)).toBe(1);
    await onTaskRunComplete(id, 'complete', 'told the owner');
    expect(rowOf(id)).toMatchObject({ schedule_status: 'waiting', next_run_at: null });
    await mail('office@example.com', 'The plumber is running late.');
    expect(box.runsOf(id)).toBe(2);
  });

  it('with sixty reminders waiting on words, every one of them can still be set off', async () => {
    const ids: string[] = [];
    for (let i = 0; i < 60; i += 1) ids.push(await cue(`parcel${i}x`));
    await mail('friend@example.com', ids.map((_, i) => `parcel${i}x`).join(' '));
    expect(ids.filter((id) => box.runsOf(id) === 0)).toEqual([]);
  });

  it('a mail whose words do not match arms nothing, and a null sender never matches the word null', async () => {
    const id = await cue('dentist');
    const nul = await cue('null');
    await mail('friend@example.com', 'Lunch next week?');
    await mail(null, 'A note with nothing in it.');
    expect(box.runsOf(id)).toBe(0);
    expect(box.runsOf(nul)).toBe(0);
  });
});
