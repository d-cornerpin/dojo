// The main agent asked to decide a helper's hand-in is woken for that note while the task is handed in, in any turn,
// and never after; a note that also names a task still waiting, or a scheduler note, stays owed.
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../../db/connection.js', async () => (await import('./helpers/done-db.js')).connectionMock());
vi.mock('../../../gateway/ws.js', async () => (await import('./helpers/ladder-world.js')).wsMock());
vi.mock('../../../agent/runtime.js', async () => (await import('./helpers/ladder-world.js')).runtimeMock());
vi.mock('../../../tracker/pm-agent.js', async (orig) => ({ ...(await orig<object>()), armDebouncedReview: vi.fn() }));
vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

import { hintOnce, runLadder } from '../ladder.js';
import { whoDecides } from '../who-decides.js';
import { runPMReview } from '../../../tracker/pm-agent.js';
import { dueOf } from '../../../agent/v2/owed.js';
import { freshBoard, handedIn, call, PM, MAIN, TASK } from './helpers/decision-world.js';
import { hintsTo, pmCanRun, resetLadderWorld, workingTask, MIN } from './helpers/ladder-world.js';

beforeEach(() => resetLadderWorld());

async function mainAgentDecides(): Promise<void> {
  freshBoard(); pmCanRun(PM);
  await handedIn();
  await runPMReview();
  await runPMReview();
  expect(whoDecides(TASK)).toEqual({ kind: 'agent', agentId: MAIN });
}

const sendBack = async (): Promise<void> => {
  const r = await call(MAIN, 'work_validate', { action: 'decide', task_id: TASK, verdict: 'send_back', reason: 'The totals page is missing' });
  expect(r.isError, r.content).toBe(false);
};

describe('a decided hand-in wakes the main agent no more', () => {
  it('the decide note is owed until the task is decided in another turn, then nothing wakes for it', async () => {
    await mainAgentDecides();
    await runLadder(Date.now() + MIN);
    expect(hintsTo(MAIN)).toHaveLength(1);
    expect(dueOf(MAIN).now).toBe(true);
    await sendBack();
    expect(dueOf(MAIN)).toEqual({ now: false, next: null });
  });

  it('a note that names another task still waiting stays owed', async () => {
    await mainAgentDecides();
    workingTask('task-other-0002', PM, 'Another report');
    await hintOnce(MAIN, [{ workId: TASK, text: 'decide this' }, { workId: 'task-other-0002', text: 'and this' }]);
    await sendBack();
    expect(dueOf(MAIN).now).toBe(true);
  });

  it('a scheduler "send it now" note is not retired by a later decision', async () => {
    await mainAgentDecides();
    await hintOnce(MAIN, [{ workId: TASK, text: 'a run ended and nothing reached the person, send it now' }], 'undelivered:run-1');
    await sendBack();
    expect(dueOf(MAIN).now).toBe(true);
  });

  it('a decide note for a hand-in made in the same second as the last decision stays owed', async () => {
    await mainAgentDecides();
    await sendBack();
    await handedIn();
    await hintOnce(MAIN, [{ workId: TASK, text: 'decide this' }]);
    expect(dueOf(MAIN).now).toBe(true);
  });
});
