// A helper ends itself with complete_task in the middle of its run's turn. Its run waits for that turn: a message the
// turn still sends closes it as complete, though the task has gone back to the helper's maker; with no message it is
// recorded as reaching nobody, and so is one that only asked the owner to sign in. A helper that is gone with no open turn has its run swept at once.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';

vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../agent/v2/loop.js', () => ({ runV2Turn: async () => {} }));
const box = await import('./helpers/missed-runs-box.js');
const { executeTool, toolResultOf } = await import('../../agent/tools/index.js');
const { openTurnContext, endTurnContext } = await import('../../agent/turn-context.js');
const { recordDelivery } = await import('../../agent/v2/deliveries.js');
const { trackerRouter } = await import('../../gateway/routes/tracker.js');
const { listOccurrenceRuns } = await import('../../work/occurrence-runs.js');
const { cleanupOrphanedRuns } = await import('../runner.js');
const { terminateAgent } = await import('../../agent/spawner.js');
const { waitForOwner, endRequest } = await import('../../agent/browser/handoff.js');
const { at, db, MAIN, checkScheduledTasks } = box;

beforeAll(() => box.openBox());
afterAll(() => box.closeBox());

const sqlNow = (): string => new Date().toISOString().replace('T', ' ').slice(0, 19);
const sweep = async (): Promise<void> => { cleanupOrphanedRuns(); await vi.dynamicImportSettled(); };
const run = (task: string) => listOccurrenceRuns(task)[0]!;
const holder = (task: string): string => (db().prepare('SELECT agent_id FROM work WHERE id = ?').get(task) as { agent_id: string }).agent_id;
const lastHandIn = (task: string): string | undefined => (db().prepare(
  "SELECT json_extract(payload, '$.outcome') AS o FROM work_events WHERE work_id = ? AND kind = 'handed_in' ORDER BY id DESC LIMIT 1").get(task) as { o: string } | undefined)?.o;

/** A daily report made on the dashboard for a fresh helper, whose first run has fired. */
async function firedRun(helper: string, day: string): Promise<string> {
  at(`${day}T07:00:00Z`);
  db().prepare("INSERT INTO agents (id, name, status, config, classification, parent_agent) VALUES (?, ?, 'idle', '{}', 'apprentice', ?)").run(helper, helper, MAIN);
  const res = await trackerRouter.request('/tasks', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({
    title: `Daily totals by ${helper}`, description: 'send me the totals', assignedTo: helper,
    scheduled_start: `${day}T07:30:00Z`, repeat_interval: 1, repeat_unit: 'days' }) });
  expect(res.status).toBe(201);
  const task = ((await res.json()) as { data: { id: string } }).data.id;
  at(`${day}T07:30:05Z`);
  await checkScheduledTasks();
  expect(run(task)).toMatchObject({ status: 'running', assignedTo: helper });
  return task;
}

/** The run's own turn: the helper ends itself as blocked, `after` runs while the turn goes on, then the turn ends. */
async function turnThatEndsItsHelper(helper: string, task: string, after: () => Promise<void>): Promise<void> {
  db().prepare("INSERT INTO turns (agent_id, turn_number, started_at, answered, root_kind, root_id) VALUES (?, 1, ?, 0, 'occurrence', ?)").run(helper, sqlNow(), run(task).id);
  Object.assign(openTurnContext(helper), { turnNumber: 1, root: { kind: 'occurrence', id: run(task).id, sourceMessageId: null } });
  const ended = toolResultOf(await executeTool(helper, { id: `end-${helper}`, name: 'complete_task', arguments: { status: 'blocked', summary: 'The hand-in was refused.' } }));
  expect(ended.isError, ended.content).toBeFalsy();
  expect(db().prepare('SELECT status FROM agents WHERE id = ?').get(helper)).toEqual({ status: 'terminated' });
  expect(holder(task)).toBe(MAIN);
  await after();
  endTurnContext(helper);
  db().prepare("UPDATE turns SET ended_at = ?, exit_reason = 'answered' WHERE agent_id = ?").run(sqlNow(), helper);
}

function report(helper: string): string {
  db().prepare("INSERT INTO messages (id, agent_id, lane, role, content, authorized, turn_number, created_at) VALUES (?, ?, 'owner', 'assistant', 'The totals are 59.75 and 30.00.', 1, 1, ?)").run(`line-${helper}`, helper, Date.now());
  const d = recordDelivery({ agentId: helper, tool: 'auto-route', channel: 'dashboard', recipientId: null, messageId: `line-${helper}`, outcome: 'delivered' }) as { value: { deliveryId: string } };
  db().prepare('UPDATE deliveries SET created_at = ? WHERE id = ?').run(sqlNow(), d.value.deliveryId);   // the database's clock is the test's
  return d.value.deliveryId;
}

describe('a run waits for the turn of a helper that ended', () => {
  it('is left open while the turn goes on, and closes complete on the message that turn sent', async () => {
    const task = await firedRun('helper-one', '2026-03-02');
    let sent = '';
    await turnThatEndsItsHelper('helper-one', task, async () => {
      await sweep();
      expect(run(task).status).toBe('running');
      sent = report('helper-one');
      await sweep();
      expect(run(task).status).toBe('running');
    });
    await sweep();
    expect(run(task).status).toBe('complete');
    expect(db().prepare('SELECT result_delivery_id AS d FROM work WHERE id = ?').get(run(task).id)).toEqual({ d: sent });
    expect(lastHandIn(task)).toBe('finished');
  });

  it('is recorded as reaching nobody when the turn ends without a message', async () => {
    const task = await firedRun('helper-two', '2026-03-04');
    await turnThatEndsItsHelper('helper-two', task, async () => {
      await sweep();
      expect(run(task).status).toBe('running');
    });
    await sweep();
    expect(run(task).status).toBe('undelivered');
  });

  it('is left open during the turn also when the next run comes due, which fires once the turn is over', async () => {
    const task = await firedRun('helper-four', '2026-03-08');
    await turnThatEndsItsHelper('helper-four', task, async () => {
      at('2026-03-09T07:30:05Z');
      await checkScheduledTasks();
      expect(listOccurrenceRuns(task).map((r) => r.status)).toEqual(['running']);
      report('helper-four');
    });
    await checkScheduledTasks();
    expect(listOccurrenceRuns(task).map((r) => r.status).sort()).toEqual(['complete', 'running']);
  });

  it('is recorded as reaching nobody when its helper only asked the owner to sign in', async () => {
    const task = await firedRun('helper-five', '2026-03-12');
    db().prepare("INSERT INTO turns (agent_id, turn_number, started_at, answered, root_kind, root_id) VALUES ('helper-five', 1, ?, 0, 'occurrence', ?)").run(sqlNow(), run(task).id);
    Object.assign(openTurnContext('helper-five'), { turnNumber: 1, root: { kind: 'occurrence', id: run(task).id, sourceMessageId: null }, servedWork: { taskId: task, runId: run(task).id } });
    expect(waitForOwner({ agentId: 'helper-five' } as Parameters<typeof waitForOwner>[0], 'Sign in to the bank')).toBeTruthy();
    report('helper-five');
    endTurnContext('helper-five');
    db().prepare("UPDATE turns SET ended_at = ?, exit_reason = 'answered' WHERE agent_id = 'helper-five'").run(sqlNow());
    terminateAgent('helper-five', 'ended by the owner');
    expect(endRequest('helper-five', 'closed')).toBe(true);   // what the closing page calls
    await sweep();
    expect(run(task).status).toBe('undelivered');
    expect(lastHandIn(task)).toBe('cant_be_done');
  });

  it('is swept at once when its helper is gone and no turn is open', async () => {
    const task = await firedRun('helper-three', '2026-03-06');
    db().prepare("UPDATE agents SET status = 'terminated' WHERE id = 'helper-three'").run();
    await sweep();
    expect(run(task).status).toBe('undelivered');
  });
});
