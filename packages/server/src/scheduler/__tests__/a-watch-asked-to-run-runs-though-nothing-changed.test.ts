// A watch with a run asked for (`watch_seen.pending`) starts one at its next check though nothing changed, and keeps
// what it last read.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';

vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../clock.js', () => ({ runSchedulerTick: async () => 'ran' }));
vi.mock('../../agent/runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: async () => 'ran' }) }));
const box = await import('./helpers/missed-runs-box.js');
const { watchChainSettled } = await import('../runner.js');

beforeAll(() => box.openBox());
afterAll(() => box.closeBox());

describe('a watch asked to run runs though nothing changed', () => {
  it('fires once with the words of the ask and keeps its baseline', async () => {
    box.at('2026-03-02T12:00:00Z');
    const made = await box.call('work_open', {
      kind: 'task', title: 'Disk watch', goal: 'tell me when the disk fills', watch: { kind: 'command', script: 'echo same' },
      scheduled_start: '2026-03-02T12:00', repeat_interval: 10, repeat_unit: 'minutes', allow_duplicate: true,
    });
    expect(made.isError, made.content).toBeFalsy();
    const id = /task_id=([\w-]+)/.exec(made.content)![1]!;
    const seen = (): { text?: string; pending?: string } => JSON.parse(
      (box.db().prepare('SELECT watch_seen FROM work WHERE id = ?').get(id) as { watch_seen: string }).watch_seen);
    const baseline = seen().text;

    box.at('2026-03-02T12:01:00Z');
    expect((await box.call('work_schedule', { action: 'run_now', task_id: id })).content).toBe('Running "Disk watch" now.');
    await box.checkScheduledTasks();
    await watchChainSettled();

    expect(box.runsOf(id)).toBe(1);
    expect(box.triggers().at(-1)).toContain('You were asked to run this now.');
    expect(seen()).toMatchObject({ text: baseline });
    expect(seen().pending).toBeUndefined();
  });

  it('asked for while its command is being read, it runs once that read is done', async () => {
    box.at('2026-03-02T13:00:00Z');
    const made = await box.call('work_open', {
      kind: 'task', title: 'Slow watch', goal: 'tell me when it changes', watch: { kind: 'command', script: 'sleep 1; echo same' },
      scheduled_start: '2026-03-02T13:00', repeat_interval: 10, repeat_unit: 'minutes', allow_duplicate: true,
    });
    const id = /task_id=([\w-]+)/.exec(made.content)![1]!;
    box.at('2026-03-02T13:11:00Z');
    await box.checkScheduledTasks();
    await new Promise((r) => setTimeout(r, 200));   // the read is going on now
    expect((await box.call('work_schedule', { action: 'run_now', task_id: id })).content).toContain('Running "');
    expect(box.runsOf(id), 'the read had not ended').toBe(0);
    await watchChainSettled();
    expect(box.runsOf(id)).toBe(1);
    expect(box.triggers().at(-1)).toContain('You were asked to run this now.');
    await box.checkScheduledTasks();
    await watchChainSettled();
    expect(box.runsOf(id), 'the ask is served once').toBe(1);
  });

  it('a words cue is run too, with no message that names its words', async () => {
    const made = await box.call('work_open', { kind: 'reminder', what: 'Ask about the deposit', watch: { kind: 'words', words: ['deposit'] }, repeat_end_type: 'never' });
    const id = /task_id=([\w-]+)/.exec(made.content)![1]!;
    expect((await box.call('work_schedule', { action: 'run_now', task_id: id })).content).toContain('Running "');
    await box.checkScheduledTasks();
    await watchChainSettled();
    expect(box.runsOf(id)).toBe(1);
  });
});
