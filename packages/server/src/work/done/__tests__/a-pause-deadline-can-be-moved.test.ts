// A second pause with a new resume time or reason sets the hold again; the same call with neither changes nothing.
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../../db/connection.js', async () => (await import('./helpers/done-db.js')).connectionMock());
vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

import { freshBoard, call, MAIN, TASK } from './helpers/decision-world.js';
import { doneDb } from './helpers/done-db.js';

const pause = (more: Record<string, unknown>) => call(MAIN, 'work_update', { action: 'status', task_id: TASK, status: 'paused', ...more });
const hold = () => doneDb().prepare('SELECT hold_reason AS reason, paused_until AS until FROM work WHERE id = ?').get(TASK) as { reason: string; until: number };

describe('a pause deadline can be moved', () => {
  it('a new time replaces the old one, with or without a new reason', async () => {
    freshBoard();
    await pause({ notes: 'waiting for the vendor to answer', resume_at: '2031-03-03T09:00' });
    const monday = hold().until;
    await pause({ resume_at: '2031-03-05T09:00' });
    expect(hold()).toEqual({ reason: 'waiting for the vendor to answer', until: monday + 2 * 86_400_000 });
    await pause({ notes: 'the vendor answers on Wednesday now' });
    expect(hold()).toEqual({ reason: 'the vendor answers on Wednesday now', until: monday + 2 * 86_400_000 });
    expect((await pause({})).content).toMatch(/NO-OP/);
  });
});
