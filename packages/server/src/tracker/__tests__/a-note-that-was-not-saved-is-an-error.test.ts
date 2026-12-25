// When the database does not take a note, the agent is told so, never "saved".
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';

vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../agent/runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: async () => 'ran' }) }));
const box = await import('../../scheduler/__tests__/helpers/missed-runs-box.js');

beforeAll(() => box.openBox());
afterAll(() => box.closeBox());

describe('a task note the database refuses', () => {
  it('is reported as not saved by both note doors', async () => {
    const id = await box.daily('Nightly brief', '2030-03-02T22:00:00Z');
    box.db().exec("CREATE TRIGGER no_notes BEFORE INSERT ON work_events WHEN NEW.kind = 'audit' BEGIN SELECT RAISE(ABORT, 'disk full'); END");
    for (const made of [
      await box.call('work_note', { task_id: id, notes: 'the supplier answered' }),
      await box.call('work_update', { action: 'status', task_id: id, status: 'on_deck', notes: 'the supplier answered' }),
    ]) {
      expect(made.content).toContain('NOT saved');
      expect(made.isError).toBe(true);
    }
    box.db().exec('DROP TRIGGER no_notes');
  });
});
