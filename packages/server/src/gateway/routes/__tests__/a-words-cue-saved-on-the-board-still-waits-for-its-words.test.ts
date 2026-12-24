// Saving the schedule of a words cue on the board gives it no clock time: it still waits for its words.

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import jwt from 'jsonwebtoken';

vi.mock('../../ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../../agent/runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: async () => 'ran' }) }));
vi.mock('../../../config/loader.js', async (orig) => ({
  ...(await orig<typeof import('../../../config/loader.js')>()),
  getJwtSecret: () => 'test-secret',
}));
const box = await import('../../../scheduler/__tests__/helpers/missed-runs-box.js');
const { createServer } = await import('../../server.js');

beforeAll(() => { box.openBox(); box.at('2026-03-02T12:00:00Z'); });
afterAll(() => box.closeBox());

describe('a words cue saved on the board', () => {
  it('keeps waiting for its words', async () => {
    const made = await box.call('work_open', { kind: 'reminder', what: 'Ask about the deposit', watch: { kind: 'words', words: ['deposit'] } });
    const id = /task_id=([\w-]+)/.exec(made.content)![1]!;
    const saved = await createServer().app.request(`/api/tracker/tasks/${id}`, {
      method: 'PUT',
      headers: { authorization: `Bearer ${jwt.sign({ userId: 'owner' }, 'test-secret')}`, 'content-type': 'application/json' },
      body: JSON.stringify({ scheduled_start: '2026-03-02T12:00:00.000Z' }),
    });
    expect(saved.status).toBe(200);
    expect(box.db().prepare('SELECT schedule_status, next_run_at FROM work WHERE id = ?').get(id))
      .toEqual({ schedule_status: 'waiting', next_run_at: null });
  });
});
