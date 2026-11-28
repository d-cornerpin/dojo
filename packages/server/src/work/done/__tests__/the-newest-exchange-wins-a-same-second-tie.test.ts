// In the manager's project file, a PM question answered in the same second as a review is the newest line kept.
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../../../db/connection.js', async () => (await import('./helpers/done-db.js')).connectionMock());
vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

import { doneDb } from './helpers/done-db.js';
import { freshBoard, MAIN, PM, TASK, WORKER } from './helpers/decision-world.js';
import { appendWorkEvent } from '../../store.js';
import { workFile } from '../../project-file.js';

const sqlTime = (ms: number): string => new Date(ms).toISOString().replace('T', ' ').slice(0, 19);
const SECOND = Math.floor((Date.now() - 30_000) / 1000) * 1000;

beforeEach(() => {
  freshBoard();
  doneDb().prepare(
    `INSERT INTO work (id, kind, agent_id, requester, root_kind, root_id, state, intent, wakes, closes_thread, title, opened_at, updated_at)
     VALUES ('proj-1', 'project', ?, 'owner', 'tracker', 'proj-1', 'open', 'task', 1, 0, 'Quarterly report', ?, ?)`,
  ).run(MAIN, SECOND - 60_000, SECOND - 60_000);
  doneDb().prepare("UPDATE work SET parent_id = 'proj-1' WHERE id = ?").run(TASK);

  appendWorkEvent(TASK, 'decided', 'pm', { verdict: 'approve', reason: `Approved as written. ${'The sections read well. '.repeat(20)}` });
  doneDb().prepare("UPDATE work_events SET created_at = ? WHERE work_id = ? AND kind = 'decided'").run(SECOND, TASK);

  doneDb().prepare(
    `INSERT INTO tool_receipts (id, agent_id, tool, tier, verified, basis, recipient, task_id, thread_id, sent_text, detail, created_at)
     VALUES ('r-ask', ?, 'send_to_agent', 1, 1, 'provider-id', 'the worker', ?, 'th-totals', ?, '{"intent":"QUESTION"}', ?)`,
  ).run(PM, TASK, `Which sheet holds the totals? ${'Please name the sheet. '.repeat(20)}`, sqlTime(SECOND));
  doneDb().prepare(
    `INSERT INTO messages (id, agent_id, lane, role, content, source_agent_id, a2a_thread_id, a2a_intent, authorized, sent_at, created_at)
     VALUES ('m-answer', ?, 'a2a', 'user', 'Sheet 3 holds the totals.', ?, 'th-totals', 'ANSWER', 1, ?, ?)`,
  ).run(PM, WORKER, SECOND, SECOND);
});

describe('the newest exchange wins a same-second tie', () => {
  it('keeps the question and its answer when only one line fits', () => {
    const file = workFile(TASK, 100);
    expect(file).toContain('Which sheet holds the totals?');
    expect(file).toContain('Sheet 3 holds the totals.');
    expect(file).not.toContain('Approved as written.');
    expect(file).toContain('1 older lines left out');
  });
});
