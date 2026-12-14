// A command watch runs its script on its schedule with no model call and wakes the agent only when the output changed.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../agent/runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: async () => 'ran' }) }));
const box = await import('./helpers/missed-runs-box.js');
const { watchChainSettled } = await import('../runner.js');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'command-watch-'));
const file = path.join(dir, 'disk.txt');
beforeAll(() => box.openBox());
afterAll(() => { box.closeBox(); fs.rmSync(dir, { recursive: true, force: true }); });

let clock = Date.parse('2026-03-02T12:00:00Z');
const check = async (): Promise<void> => {
  clock += 10 * 60_000;
  box.at(new Date(clock).toISOString());
  await box.checkScheduledTasks();
  await watchChainSettled();
};

describe('a command watch wakes the agent when its output changes', () => {
  it('takes the first output as the baseline, stays quiet while it holds, and fires once with the new line', async () => {
    fs.writeFileSync(file, 'disk used 70 percent\n');
    box.at(new Date(clock).toISOString());
    const made = await box.call('work_open', {
      kind: 'task', title: 'Disk watch', goal: 'tell me when the disk fills',
      watch: { kind: 'command', script: `cat '${file}'` }, scheduled_start: new Date(clock).toISOString().slice(0, 16),
      repeat_interval: 10, repeat_unit: 'minutes', allow_duplicate: true,
    });
    expect(made.isError, made.content).toBeFalsy();
    const id = /task_id=([\w-]+)/.exec(made.content)![1]!;
    expect(made.content).toContain('Watching: first read ');

    await check();
    expect(box.runsOf(id)).toBe(0);
    await check();
    expect(box.runsOf(id)).toBe(0);

    fs.writeFileSync(file, 'disk used 85 percent\n');
    await check();
    expect(box.runsOf(id)).toBe(1);
    expect(box.triggers().at(-1)).toContain('+ disk used 85 percent');
  });

  it('is refused without how often to check, and saves nothing', async () => {
    const before = (box.db().prepare('SELECT COUNT(*) AS n FROM work').get() as { n: number }).n;
    const made = await box.call('work_open', { kind: 'task', title: 'No cadence', goal: 'watch it', watch: { kind: 'command', script: `cat '${file}'` } });
    expect(made.content).toContain('Error: A page or command watch needs how often to check: repeat_interval with repeat_unit. Nothing was saved.');
    expect((box.db().prepare('SELECT COUNT(*) AS n FROM work').get() as { n: number }).n).toBe(before);
  });

  it('a command that fails is reported in the turn that set it up', async () => {
    const made = await box.call('work_open', {
      kind: 'task', title: 'Broken command', goal: 'tell me when it changes',
      watch: { kind: 'command', script: `cat '${path.join(dir, 'missing.txt')}'` }, scheduled_start: new Date(clock).toISOString().slice(0, 16),
      repeat_interval: 10, repeat_unit: 'minutes', allow_duplicate: true,
    });
    expect(made.content).toContain('Watching: the first check failed (');
  });
});
