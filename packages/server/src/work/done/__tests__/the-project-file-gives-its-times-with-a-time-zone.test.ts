// The project file gives each note and review time in local time with its UTC offset, never as bare stored text.
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../../../db/connection.js', async () => (await import('./helpers/done-db.js')).connectionMock());
vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

import { doneDb } from './helpers/done-db.js';
import { freshBoard, MAIN, TASK } from './helpers/decision-world.js';
import { appendWorkEvent } from '../../store.js';
import { workFile } from '../../project-file.js';
import { writeTaskLog } from '../../../tracker/task-log.js';

beforeEach(() => {
  freshBoard();
  const at = Date.now() - 60_000;
  doneDb().prepare(
    `INSERT INTO work (id, kind, agent_id, requester, root_kind, root_id, state, intent, wakes, closes_thread, title, opened_at, updated_at)
     VALUES ('proj-1', 'project', ?, 'owner', 'tracker', 'proj-1', 'open', 'task', 1, 0, 'Quarterly report', ?, ?)`,
  ).run(MAIN, at, at);
  doneDb().prepare("UPDATE work SET parent_id = 'proj-1' WHERE id = ?").run(TASK);
});

describe('the project file gives its times with a time zone', () => {
  it('a review line gives its time with a UTC offset', () => {
    appendWorkEvent(TASK, 'decided', 'pm', { verdict: 'approve', reason: 'The report meets the goal' });
    const file = workFile(TASK, 4000);
    expect(file).toMatch(/ UTC[+-]\d{2}:\d{2} "Write the report" approved: The report meets the goal/);
    expect(file).not.toMatch(/\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} "Write/);
  });

  it('a project note gives its time with a UTC offset', () => {
    writeTaskLog({ taskId: 'proj-1', fromEntity: 'pm', entryKind: 'observation', note: 'Totals are due Friday' });
    const file = workFile(TASK, 4000);
    expect(file).toMatch(/ UTC[+-]\d{2}:\d{2}: Totals are due Friday/);
  });
});
