// A routine planned with the dashboard's form waits on deck until its time.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';

vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../agent/runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: async () => 'ran' }) }));
vi.mock('../clock.js', () => ({ runSchedulerTick: async () => 'ran' }));
const box = await import('./helpers/missed-runs-box.js');
const { trackerRouter } = await import('../../gateway/routes/tracker.js');

beforeAll(() => box.openBox());
afterAll(() => box.closeBox());

const open = async (args: Record<string, unknown>): Promise<string> => {
  const made = await box.call('work_open', { kind: 'task', goal: 'it is done', allow_duplicate: true, ...args });
  expect(made.isError, made.content).toBeFalsy();
  return /task_id=([\w-]+)/.exec(made.content)![1]!;
};

describe('a routine made with the form', () => {
  it('stands on deck, not in progress', async () => {
    box.at('2026-03-02T09:00:00Z');
    const res = await trackerRouter.request('/tasks', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: 'Renew the parking permit', scheduled_start: '2026-04-02T09:00:00Z' }),
    });
    expect((await res.json() as { data: { status: string } }).data.status).toBe('on_deck');
  });
});
