// A helper ended by its maker hands every open and working task to the maker at once, each held paused and each
// move recorded, so nothing is left on the ended helper for a later sweep to find. Through the real terminateAgent.
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../../db/connection.js', async () => (await import('../../work/done/__tests__/helpers/done-db.js')).connectionMock());
vi.mock('../../gateway/ws.js', async () => (await import('../../work/done/__tests__/helpers/ladder-world.js')).wsMock());
vi.mock('../browser.js', () => ({ closeSession: async () => {} }));
vi.mock('../../vault/archive.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), archiveAgentConversation: () => null }));
vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

import { terminateAgent } from '../spawner.js';
import { scanVersionGap } from '../../tracker/version-gap-reconcile.js';
import { doneDb } from '../../work/done/__tests__/helpers/done-db.js';
import { freshBoard, MAIN, WORKER as HELPER, TASK } from '../../work/done/__tests__/helpers/decision-world.js';

const row = (id: string) => doneDb().prepare('SELECT agent_id, assignee_agent, hold_kind FROM work WHERE id = ?').get(id);
const moved = (id: string): number => (doneDb().prepare(
  "SELECT COUNT(*) AS n FROM work_events WHERE work_id = ? AND json_extract(payload, '$.entry_kind') = 'reassignment'",
).get(id) as { n: number }).n;

beforeEach(() => {
  freshBoard();
  const db = doneDb();
  db.prepare("UPDATE agents SET status = 'working', parent_agent = ?, classification = 'apprentice' WHERE id = ?").run(MAIN, HELPER);
  const now = Date.now();
  db.prepare(`INSERT INTO work (id, kind, agent_id, assignee_agent, requester, root_kind, root_id, state, intent, wakes, closes_thread, title, opened_at, updated_at)
    VALUES ('task-open-1', 'task', ?, ?, 'agent', 'tracker', 'task-open-1', 'open', 'task', 1, 0, 'Sort the receipts', ?, ?)`).run(MAIN, HELPER, now, now);
});

describe("an ended helper's open task is with its maker at once", () => {
  it('its working and its open task go to the maker, paused, each move recorded', () => {
    terminateAgent(HELPER, 'no longer needed');
    for (const id of [TASK, 'task-open-1']) {
      expect(row(id)).toEqual({ agent_id: MAIN, assignee_agent: MAIN, hold_kind: 'paused' });
      expect(moved(id)).toBe(1);
    }
    expect(scanVersionGap().findings.filter((f) => f.subject === 'task')).toEqual([]);
  });
});
