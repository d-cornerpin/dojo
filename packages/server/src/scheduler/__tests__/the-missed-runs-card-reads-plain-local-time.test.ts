// The owner's missed-run card gives the caught-up run's due time the way a person reads a clock: a plain time, no
// offset. The task history line beside it is the agents' record and keeps the offset.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';

vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../agent/runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: async () => 'ran' }) }));
const box = await import('./helpers/missed-runs-box.js');
const { listTaskLog } = await import('../../tracker/task-log.js');

beforeAll(() => box.openBox());
afterAll(() => box.closeBox());

describe('the missed-runs card reads plain local time', () => {
  it('a catch-up card says the due time without an offset; the history line keeps it', async () => {
    box.at('2026-03-02T12:00:00Z');
    const id = await box.daily('Nightly digest', '2026-03-02T22:00:00Z');

    box.at('2026-03-03T08:00:00Z');   // one interval late: the 22:00 run is missed and recent enough to catch up
    await box.checkScheduledTasks();

    const [card] = box.cardsOf(id);
    expect(card).toContain('The Dojo ran the one due Mar 2, 10:00 PM now to catch up');
    expect(card).not.toContain('UTC');

    const line = listTaskLog(id, { kinds: ['auto_sweep'] })
      .find((e) => e.actionTaken?.startsWith('caught up the run due'));
    expect(line?.actionTaken).toContain('UTC+00:00');
  });
});
