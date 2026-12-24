// Deleting a task or a project says so to every open board.
import { it, expect, vi } from 'vitest';

const sent = vi.hoisted(() => [] as unknown[]);
vi.mock('../../db/connection.js', async () => (await import('../done/__tests__/helpers/done-db.js')).connectionMock());
vi.mock('../../gateway/ws.js', () => ({ broadcast: (e: unknown) => sent.push(e), stampPersistedRow: (e: unknown) => e }));

import { deleteTrackerRow } from '../call-off.js';
import { freshBoard, TASK } from '../done/__tests__/helpers/decision-world.js';

it('sends one event with the id of the deleted row', () => {
  freshBoard();
  sent.length = 0;
  expect(deleteTrackerRow(TASK)).toBe(1);
  expect(sent.filter((e) => (e as { type: string }).type === 'tracker:row_deleted')).toEqual([{ type: 'tracker:row_deleted', data: { id: TASK } }]);
});
