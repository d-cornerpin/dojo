// Pause and resume are for work on a schedule: an ordinary task is left as it was.
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../../db/connection.js', async () => (await import('./helpers/done-db.js')).connectionMock());
vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

import { freshBoard, call, MAIN, TASK } from './helpers/decision-world.js';
import { doneDb } from './helpers/done-db.js';

const row = () => doneDb().prepare('SELECT state, is_paused, schedule_status FROM work WHERE id = ?').get(TASK);

describe('a task with no schedule cannot be paused or resumed', () => {
  for (const action of ['pause', 'resume']) {
    it(`${action} is refused and writes nothing`, async () => {
      freshBoard();
      const before = row();
      const r = await call(MAIN, 'work_schedule', { action, task_id: TASK });
      expect(r.content).toMatch(/has no schedule/);
      expect(row()).toEqual(before);
    });
  }
});
