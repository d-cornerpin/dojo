// The owner asks how his long job is going while it runs: his question's turn carries the job (a second question waits
// until the first is answered, then ends the stretch at the next step), the question is answered and closed on its own delivery, and
// the job goes on in its own turn from its row. A job the question's turn hands in keeps no due time, so its send-back
// starts no extra job turn.
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../../db/connection.js', async () => (await import('./helpers/agent-requests.js')).connectionMock());
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: async () => 'ran' }) }));

import { runMigrations } from '../../db/migrations.js';
import { nextOwed } from '../v2/owed.js';
import { advance, initState } from '../v2/state.js';
import { turnWindow } from '../v2/steps/post-call-classify/job-turn-end.js';
import { turnContext } from '../turn-context.js';
import { countTrackerWorkThisIteration } from '../v2/steps/execute/tracker-counting.js';
import type { ExecuteContext } from '../v2/steps/execute/index.js';
import { engineHandIn } from '../../work/done/hand-in.js';
import { freshAgentsDb, testDb, HELPER } from './helpers/agent-requests.js';
import { transition } from '../../work/store.js';
import { delivered, ownerAsks, stretch, rowOf, tasksOf } from './helpers/long-job.js';

beforeEach(() => { freshAgentsDb(runMigrations); });

const oneStepIn = () => advance(initState({ agentId: HELPER, turnNumber: 2, lastUserMessageContent: null } as unknown as Parameters<typeof initState>[0]), { loopCount: 1 });

describe('how is it going gets an answer and the job goes on', () => {
  it('the status question\'s turn carries the job and is closed; the next turn is the job\'s own', async () => {
    const job = await ownerAsks('m-1');
    await stretch('parks');
    const [task] = tasksOf('m-1');
    const status = await ownerAsks('m-2', 'how is it going?');
    expect(nextOwed(HELPER).map((i) => [i.kind, i.rank])).toEqual([['person', 1], ['job', 3]]);
    let heldInTurn: string | undefined;
    expect(await stretch('answers', () => { heldInTurn = rowOf(job).state; })).toMatchObject({ root: 'm-2', servedJob: task });
    expect(heldInTurn, 'the job\'s request is the carrying turn\'s').toBe('claimed');
    expect(rowOf(status).state).toBe('done');
    expect(rowOf(job).state, 'the job\'s request stays held on its job').toBe('blocked');
    expect(tasksOf('m-2'), 'no second task for the question').toEqual([]);
    expect(await stretch('parks')).toMatchObject({ root: 'm-1', servedJob: task, parkedOn: task });
  });

  it('a second question does not cut the turn while the first is unanswered, and ends its stretch once it is answered', async () => {
    await ownerAsks('m-1');
    await stretch('parks');
    const first = await ownerAsks('m-2', 'how is it going?');
    const windows: string[] = [];
    await stretch('answers', async () => {
      expect(turnWindow(oneStepIn(), HELPER)).toBe('open');
      await ownerAsks('m-3', 'how far along are you?');
      windows.push(turnWindow(oneStepIn(), HELPER));
      delivered(2, 'conv-owner');
      const { id } = testDb().prepare('SELECT id FROM deliveries').get() as { id: string };
      expect(transition(first, { to: 'done', by: 'agent', actorId: HELPER, expectedState: 'claimed', resultDeliveryId: id, reason: 'answered' }).kind).toBe('applied');
      windows.push(turnWindow(oneStepIn(), HELPER));
    });
    expect(windows).toEqual(['open', 'checkpoint']);
    expect((await stretch('answers'))?.root).toBe('m-3');
  });

  it('the question\'s turn hands the job in and its answer closes it: no due is left and no job turn starts', async () => {
    const job = await ownerAsks('m-1');
    await stretch('parks');
    const [task] = tasksOf('m-1');
    await ownerAsks('m-2', 'how is it going?');
    await stretch('answers', () => expect(engineHandIn(task, 'the hunt is finished', { outcome: 'cant_be_done' }).kind).toBe('handed_in'));
    expect(rowOf(task).due).toBeNull();
    expect([rowOf(job).state, rowOf(task).state], 'the answer closes the request and the task the park opened for it').toEqual(['done', 'done']);
    expect(nextOwed(HELPER).filter((i) => i.kind === 'job')).toEqual([]);
  });
});
