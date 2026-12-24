// The engine's own note that a scheduled task owes a message is bookkeeping, not a line of the task's trail.
import { it, expect, vi } from 'vitest';

vi.mock('../../db/connection.js', async () => (await import('../done/__tests__/helpers/done-db.js')).connectionMock());
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

import { declareDeliverableOnSchedule } from '../deliverable-declaration.js';
import { listTaskLog } from '../../tracker/task-log.js';
import { freshBoard, TASK } from '../done/__tests__/helpers/decision-world.js';

it('every entry of a declared scheduled task names its kind', async () => {
  freshBoard();
  expect(await declareDeliverableOnSchedule(TASK, { shape: 'reminder', rule: 'judged' })).not.toBeNull();
  expect(listTaskLog(TASK).filter((e) => !e.entryKind)).toEqual([]);
});
