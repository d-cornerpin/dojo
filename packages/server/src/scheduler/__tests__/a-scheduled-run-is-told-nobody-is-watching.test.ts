// A scheduled run is told nobody can answer it, and a repeating delivery is told to say how to end it.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';

vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../agent/runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: async () => 'ran' }) }));
const box = await import('./helpers/missed-runs-box.js');

beforeAll(() => box.openBox());
afterAll(() => box.closeBox());

/** Open a task, give it a kind, fire its first run and return the run message. */
async function firstRunMessage(args: Record<string, unknown>, taskKind?: string): Promise<string> {
  box.at('2026-03-02T12:00:00Z');
  const made = await box.call('work_open', args);
  expect(made.isError, made.content).toBeFalsy();
  const id = /task_id=([\w-]+)/.exec(made.content)![1]!;
  if (taskKind) box.db().prepare('UPDATE work SET task_kind = ? WHERE id = ?').run(taskKind, id);
  box.at('2026-03-02T13:01:00Z');
  await box.checkScheduledTasks();
  expect(box.runsOf(id)).toBe(1);
  return box.triggers().at(-1)!;
}

describe('a scheduled run is told nobody is watching', () => {
  it('a repeating brief is told nobody is watching and how to end it', async () => {
    const msg = await firstRunMessage({ kind: 'task', allow_duplicate: true, title: 'Morning brief', goal: 'send the brief', scheduled_start: '2026-03-02T13:00', repeat_interval: 1, repeat_unit: 'days' }, 'brief');
    expect(msg).toContain('Nobody is watching this run');
    expect(msg).toContain('no more of these');
  });

  it('a one-time report is told nobody is watching, not how to end it', async () => {
    const msg = await firstRunMessage({ kind: 'task', allow_duplicate: true, title: 'One report', goal: 'write the report', scheduled_start: '2026-03-02T13:00' }, 'report');
    expect(msg).toContain('Nobody is watching this run');
    expect(msg).not.toContain('no more of these');
  });

  it('a repeating reminder is told how to end it', async () => {
    const msg = await firstRunMessage({ kind: 'reminder', what: 'drink water', when: '2026-03-02T13:00', repeat_interval: 1, repeat_unit: 'days' });
    expect(msg).toContain('no more of these');
  });

  it('a one-time reminder gets neither sentence', async () => {
    const msg = await firstRunMessage({ kind: 'reminder', what: 'call the plumber', when: '2026-03-02T13:00' });
    expect(msg).not.toContain('Nobody is watching this run');
    expect(msg).not.toContain('no more of these');
  });
});
