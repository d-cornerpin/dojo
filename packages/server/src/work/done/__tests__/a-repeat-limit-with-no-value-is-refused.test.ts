// "After a count" without a count, or "on a date" without a date that reads, would repeat forever: both doors refuse it.
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../../db/connection.js', async () => (await import('./helpers/done-db.js')).connectionMock());
vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

import { freshBoard, call, MAIN, TASK } from './helpers/decision-world.js';
import { doneDb } from './helpers/done-db.js';

const daily = { scheduled_start: '2031-03-01T09:00', repeat_interval: 1, repeat_unit: 'days' };
const open = (end: Record<string, unknown>) =>
  call(MAIN, 'work_open', { kind: 'task', title: 'Send the daily figures', goal: 'The figures are sent', ...daily, ...end });
const rows = (): number => (doneDb().prepare('SELECT COUNT(*) AS c FROM work WHERE repeat_interval IS NOT NULL').get() as { c: number }).c;

describe('a repeat limit with no value is refused', () => {
  for (const end of [
    { repeat_end_type: 'after_count' }, { repeat_end_type: 'after_count', repeat_end_value: 'a few' },
    { repeat_end_type: 'on_date' }, { repeat_end_type: 'on_date', repeat_end_value: 'soon' }, { repeat_end_value: '3' },
  ]) {
    it(`creating with ${JSON.stringify(end)} saves nothing`, async () => {
      freshBoard();
      const r = await open(end);
      expect(r.content).toMatch(/Nothing was saved/);
      expect(rows()).toBe(0);
    });
  }

  it('a whole count is saved, and an edit cannot drop it', async () => {
    freshBoard();
    expect((await open({ repeat_end_type: 'after_count', repeat_end_value: '5' })).isError).toBe(false);
    expect(rows()).toBe(1);
    const id = (doneDb().prepare('SELECT id FROM work WHERE repeat_interval IS NOT NULL').get() as { id: string }).id;
    const r = await call(MAIN, 'work_update', { action: 'edit', task_id: id, repeat_end_type: 'on_date', repeat_end_value: 'soon' });
    expect(r.content).toMatch(/Nothing was saved/);
    expect(doneDb().prepare('SELECT repeat_end_value AS v FROM work WHERE id = ?').get(id)).toEqual({ v: '5' });
    expect(id).not.toBe(TASK);
  });

  const words = { kind: 'words', words: ['landlord'] };
  const watched = (watch: object, end: Record<string, unknown>) =>
    call(MAIN, 'work_open', { kind: 'task', title: 'Watch for it', goal: 'The owner is told', watch, ...end });
  const limits = () => doneDb().prepare('SELECT repeat_end_type AS t, repeat_end_value AS v FROM work WHERE watch_json IS NOT NULL').all();

  for (const [watch, value] of [[words, 'a few'], [{ kind: 'calendar', title: 'Review', minutesBefore: 10 }, '3']] as const) {
    it(`a ${watch.kind} watch with "${value}" and no type saves nothing`, async () => {
      freshBoard();
      expect((await watched(watch, { repeat_end_value: value })).content).toMatch(/Nothing was saved/);
      expect(limits()).toEqual([]);
    });
  }

  for (const [end, v] of [[{ repeat_end_value: '3' }, '3'], [{}, '1']] as const) {
    it(`a words watch given ${JSON.stringify(end)} ends after ${v}`, async () => {
      freshBoard();
      expect((await watched(words, end)).isError).toBe(false);
      expect(limits()).toEqual([{ t: 'after_count', v }]);
    });
  }
});
