// A job given to a helper straight from the board, with no hand-off message, is cancelled or deleted on the dashboard or
// cancelled by the main agent on the owner's words, and a whole project is cancelled by the main agent or deleted: every
// helper working on the called-off work has its running turn stopped. A call-off that is not kept stops nobody, and the
// main agent's own turn goes on.
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../db/connection.js', async () => (await import('../v2/__tests__/helpers/reply-sender.js')).connectionMock());
vi.mock('../../services/imessage-bridge.js', async (orig) => (await import('../v2/__tests__/helpers/reply-sender.js')).bridgeMock(await orig()));
vi.mock('../v2/loop.js', () => ({ runV2Turn: async () => {} }));
vi.mock('../access/engine-route.js', () => ({ engineMayRouteTo: () => true, engineRouteRefusalReason: () => 'no grant' }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../memory/embeddings.js', () => ({ generateEmbedding: async () => new Float32Array(8), queueEmbedding: () => {} }));

import { withUnit } from '../../db/unit.js';
import { callOff, OWNER } from '../../work/call-off.js';
import { clearPlatformConfigCache } from '../../config/platform.js';
import { getAgentRuntime } from '../runtime.js';
import { endTurnContext } from '../turn-context.js';
import { liveTurn } from '../v2/__tests__/helpers/live-turn.js';
import { testDb } from '../v2/__tests__/helpers/reply-sender.js';
import { trackerRouter } from '../../gateway/routes/tracker.js';
import { boardCancel, boardDelete, call, delegated, ownerTurn, pieceOf, settled, stateOf, stopped, task, AGENT, HELPER, SECOND, THREAD, T2 } from './helpers/call-off-world.js';
import '../../work/done/__tests__/helpers/owner-means-it.js';

vi.spyOn(getAgentRuntime(), 'handleMessage').mockResolvedValue('ran' as never);
const WORDS = 'Never mind, call that off.';

/** The owner gives the helper a task on the board, and the helper is mid-turn on its assignment notice. */
async function givenFromTheBoard(): Promise<string> {
  delegated();
  endTurnContext(HELPER);
  const res = await trackerRouter.request('/tasks', { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ title: 'Sweep the hall', assignedTo: HELPER }) });
  const id = ((await res.json()) as { data: { id: string } }).data.id;
  const notice = (testDb().prepare('SELECT id FROM messages WHERE agent_id = ? AND task_id = ?').get(HELPER, id) as { id: string }).id;
  liveTurn(HELPER, { turnNumber: 2, root: { kind: 'engine', id: notice, sourceMessageId: notice } });
  return id;
}

function project(...tasks: string[]): void {
  testDb().prepare(`INSERT INTO work (id, kind, agent_id, requester, root_kind, root_id, state, intent, wakes, closes_thread, title, opened_at, updated_at)
    VALUES ('proj-1', 'project', ?, 'agent', 'tracker', 'proj-1', 'open', 'ASSIGN', 0, 0, 'Camp', ?, ?)`).run(AGENT, Date.now() - 2000, Date.now() - 2000);
  for (const id of tasks) testDb().prepare("UPDATE work SET parent_id = 'proj-1' WHERE id = ?").run(id);
}

async function mainAgentCancels(id: string): Promise<void> {
  ownerTurn('m-2', WORDS);
  const ask = () => call(AGENT, 'work_validate', { action: 'decide', task_id: id, verdict: 'cancel', reason: 'He called it off', user_quote: WORDS });
  let r = await ask();
  if (/repeat the exact same call/.test(String(r.content))) r = await ask();   // a project with others' work in it asks once
  expect(r.isError, String(r.content)).toBeFalsy();
}

describe('a job called off from the board or with its project stops its helper', () => {
  it.each([
    ['cancelled on the dashboard', boardCancel],
    ['deleted on the dashboard', boardDelete],
    ['cancelled by the main agent on his words', mainAgentCancels],
  ] as Array<[string, (id: string) => Promise<unknown>]>)('a board task %s', async (_door, callItOff) => {
    const id = await givenFromTheBoard();
    expect(stopped(HELPER)).toBe(false);
    await callItOff(id);
    await settled();
    expect(stopped(HELPER)).toBe(true);
  });

  it('a whole project cancelled by the main agent stops every helper working under it', async () => {
    delegated('owner', [THREAD, T2]);
    project('task-helper-1', 'task-second-1');
    await mainAgentCancels('proj-1');
    await settled();
    expect([stateOf('task-helper-1'), stateOf('task-second-1')]).toEqual(['abandoned', 'abandoned']);
    expect([stopped(HELPER), stopped(SECOND)]).toEqual([true, true]);
  });

  it('a project deleted on the dashboard stops the helper that is running a routine of it', async () => {
    delegated();
    endTurnContext(HELPER);
    project(task('routine-1', { holder: HELPER, card: false }));
    testDb().prepare(`INSERT INTO work (id, kind, agent_id, requester, root_kind, root_id, parent_id, state, intent, wakes, closes_thread, title, sequence, opened_at, updated_at)
      VALUES ('run-1', 'occurrence', ?, 'schedule', 'occurrence', 'run-1', 'routine-1', 'open', 'ASSIGN', 0, 0, 'Run', 1, ?, ?)`).run(HELPER, Date.now(), Date.now());
    liveTurn(HELPER, { turnNumber: 2, root: { kind: 'occurrence', id: 'run-1', sourceMessageId: null } });
    expect((await trackerRouter.request('/projects/proj-1?anyway=1', { method: 'DELETE' })).status).toBe(200);
    await settled();
    expect([stateOf('routine-1'), stateOf('run-1'), stopped(HELPER)]).toEqual([undefined, undefined, true]);
  });

  it('a call-off that is rolled back stops nobody', async () => {
    delegated();
    expect(() => withUnit(() => { callOff('task-helper-1', OWNER, 'Not needed any more'); throw new Error('not kept'); })).toThrow('not kept');
    await settled();
    expect([stateOf('task-helper-1'), stopped(HELPER)]).toEqual(['claimed', false]);
  });

  it('work the main agent does for another agent, called off by that agent, does not end its turn', async () => {
    delegated();
    testDb().prepare("UPDATE config SET value = ? WHERE key = 'primary_agent_id'").run(HELPER);
    clearPlatformConfigCache();
    callOff(pieceOf(), { deciderAgentId: AGENT }, 'no longer needed');
    await settled();
    expect([stateOf(pieceOf()), stopped(HELPER)]).toEqual(['abandoned', false]);
  });
});
