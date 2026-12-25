// With two hand-ins of one worker waiting, the project manager's question holds the one it names, and none
// when it names neither.
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../../db/connection.js', async () => (await import('./helpers/done-db.js')).connectionMock());
vi.mock('../../../gateway/ws.js', async () => (await import('./helpers/ladder-world.js')).wsMock());
vi.mock('../../../agent/runtime.js', async () => (await import('./helpers/ladder-world.js')).runtimeMock());
vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

import { pmQuestions } from '../who-decides.js';
import { freshBoard, handedIn, call, deliveredToOwner, PM, WORKER, TASK } from './helpers/decision-world.js';
import { doneDb } from './helpers/done-db.js';
import { resetLadderWorld } from './helpers/ladder-world.js';

const SECOND = 'next-task-0002';

async function twoHandIns(): Promise<void> {
  resetLadderWorld();
  freshBoard();
  await handedIn();
  const at = Date.now() - 30_000;
  doneDb().prepare(`INSERT INTO work (id, kind, agent_id, requester, root_kind, root_id, state, intent, wakes, closes_thread, title, goal, opened_at, updated_at)
    VALUES (?, 'task', ?, 'owner', 'tracker', ?, 'claimed', 'task', 1, 0, 'Second report', 'The owner has it', ?, ?)`).run(SECOND, WORKER, SECOND, at, at);
  const r = await call(WORKER, 'work_update', { action: 'hand_in', task_id: SECOND, outcome: 'finished', proof: [{ kind: 'delivery', ref: deliveredToOwner() }], note: 'Sent' });
  expect(r.isError, r.content).toBe(false);
}
const ask = async (payload: string): Promise<void> => {
  const r = await call(PM, 'send_to_agent', { agent: WORKER, intent: 'QUESTION', payload });
  expect(r.isError, r.content).toBe(false);
};

describe('a PM question is tied to the task it names', () => {
  it('holds the named hand-in though the recipient works both', async () => {
    await twoHandIns();
    await ask(`About ${SECOND.slice(0, 8)}: which sheet holds the totals?`);
    expect([pmQuestions(TASK).length, pmQuestions(SECOND).length]).toEqual([0, 1]);
  });

  it('holds neither when it names no task and both are the recipient\'s', async () => {
    await twoHandIns();
    await ask('Which sheet holds the totals?');
    expect([pmQuestions(TASK).length, pmQuestions(SECOND).length]).toEqual([0, 0]);
  });
});
