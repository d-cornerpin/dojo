// In the manager's project file, of two reviews of one task in the same second, the newer is the one kept.
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../../../db/connection.js', async () => (await import('./helpers/done-db.js')).connectionMock());
vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

import { doneDb } from './helpers/done-db.js';
import { freshBoard, MAIN, TASK } from './helpers/decision-world.js';
import { appendWorkEvent } from '../../store.js';
import { workFile } from '../../project-file.js';

const SECOND = Math.floor((Date.now() - 30_000) / 1000) * 1000;

beforeEach(() => {
  freshBoard();
  doneDb().prepare(
    `INSERT INTO work (id, kind, agent_id, requester, root_kind, root_id, state, intent, wakes, closes_thread, title, opened_at, updated_at)
     VALUES ('proj-1', 'project', ?, 'owner', 'tracker', 'proj-1', 'open', 'task', 1, 0, 'Quarterly report', ?, ?)`,
  ).run(MAIN, SECOND - 60_000, SECOND - 60_000);
  doneDb().prepare("UPDATE work SET parent_id = 'proj-1' WHERE id = ?").run(TASK);
  appendWorkEvent(TASK, 'decided', 'pm', { verdict: 'send_back', reason: `Older: the totals are missing. ${'Add the sheet totals. '.repeat(20)}` });
  appendWorkEvent(TASK, 'decided', 'pm', { verdict: 'send_back', reason: `Newer: the dates are wrong. ${'Use fiscal weeks. '.repeat(20)}` });
  doneDb().prepare("UPDATE work_events SET created_at = ? WHERE work_id = ? AND kind = 'decided'").run(SECOND, TASK);
});

describe('the newer of two reviews in one second', () => {
  it('is kept when only one fits, and the older is counted left out', () => {
    const file = workFile(TASK, 100);
    expect(file).toContain('Newer: the dates are wrong.');
    expect(file).not.toContain('Older: the totals are missing.');
    expect(file).toContain('1 older lines left out');
  });
});
