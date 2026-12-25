// Two live helpers may share a name. A reassign by that name moves nothing and answers with their ids.
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../../../db/connection.js', async () => (await import('../../../../work/done/__tests__/helpers/done-db.js')).connectionMock());
vi.mock('../../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

import { freshBoard, call, MAIN, WORKER, TASK } from '../../../../work/done/__tests__/helpers/decision-world.js';
import { doneDb } from '../../../../work/done/__tests__/helpers/done-db.js';

describe('a task is never moved to whichever helper of a name is newer', () => {
  it('asks for the id when two share the name', async () => {
    freshBoard();
    const add = doneDb().prepare("INSERT INTO agents (id, name, status, classification, created_at) VALUES (?, 'Scout', 'idle', 'apprentice', ?)");
    add.run('scout-old', '2026-01-01 00:00:00');
    add.run('scout-new', '2026-02-01 00:00:00');
    const r = await call(MAIN, 'work_update', { action: 'reassign', task_id: TASK, assigned_to: 'scout', cause: 'coordination' });
    expect(r.isError).toBe(true);
    expect(r.content).toContain('scout-old');
    expect(r.content).toContain('scout-new');
    expect((doneDb().prepare('SELECT agent_id FROM work WHERE id = ?').get(TASK) as { agent_id: string }).agent_id).toBe(WORKER);
  });
});
