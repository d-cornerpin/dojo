// A failing routine tells the owner once, on one card per task, counting its failed runs since its last good one.
// The card stays silent while dismissed, speaks again when the owner writes, and is cleared once a run closes complete.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';

vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../agent/runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: async () => 'ran' }) }));
const box = await import('./helpers/missed-runs-box.js');
const { onTaskRunComplete } = await import('../runner.js');
const { standingOwnerNotices, sweepOwnerNotices } = await import('../../healer/owner-notice-kinds.js');
const { dismissOwnerNotice } = await import('../../healer/owner-notices.js');
const { insertMessage } = await import('../../memory/message-store.js');

beforeAll(() => box.openBox());
afterAll(() => box.closeBox());

const routineCard = (taskId: string): string | null =>
  (box.db().prepare("SELECT value FROM healer_state WHERE scope = 'owner_told' AND key = ?")
    .get(`routine:${taskId}`) as { value: string } | undefined)?.value ?? null;

const routineStanding = (taskId: string): number =>
  standingOwnerNotices().filter((c) => c.cardKey === `routine:${taskId}`).length;

/** A task that owes the owner a message: its runs settle `undelivered`, never complete or failed. */
const owesMessage = (taskId: string): void => {
  box.db().prepare("UPDATE work SET task_kind = 'notify' WHERE id = ?").run(taskId);
};

/** A task that runs exactly once, ending after its first run. */
async function endsAfterOneRun(title: string, firstIso: string): Promise<string> {
  const made = await box.call('work_open', {
    kind: 'task', title, goal: 'it runs once', scheduled_start: firstIso,
    repeat_interval: 1, repeat_unit: 'days', allow_duplicate: true,
    repeat_end_type: 'after_count', repeat_end_value: '1',
  });
  expect(made.isError, made.content).toBeFalsy();
  const id = /task_id=([\w-]+)/.exec(made.content)![1]!;
  box.db().prepare('UPDATE work SET attempts = 1 WHERE id = ?').run(id);
  return id;
}

/** One inbound dashboard message from the owner, written at `createdAt`. */
let msgN = 0;
function ownerWrites(createdAt: number): void {
  const id = `owner-msg-${++msgN}`;
  insertMessage({
    id, agentId: box.MAIN, role: 'user', conversationId: `conv-owner-${msgN}`, channel: 'dashboard',
    authorized: true, content: 'carry on',
    inboundMeta: JSON.stringify({ channel: 'dashboard', accountKind: 'agent', authorized: true, relation: 'owner' }),
  });
  box.db().prepare('UPDATE messages SET created_at = ? WHERE id = ?').run(createdAt, id);
}

describe('a failing routine tells the owner once', () => {
  it('three undelivered runs make one card counting them', async () => {
    box.at('2026-04-01T12:00:00Z');
    const id = await box.daily('Morning brief', '2026-04-01T22:00:00Z');
    owesMessage(id);

    box.at('2026-04-01T22:00:00Z');
    await box.checkScheduledTasks();
    await onTaskRunComplete(id, 'failed', 'the send failed');
    box.at('2026-04-02T22:00:00Z');
    await box.checkScheduledTasks();
    await onTaskRunComplete(id, 'failed', 'the send failed');
    box.at('2026-04-03T22:00:00Z');
    await box.checkScheduledTasks();
    await onTaskRunComplete(id, 'failed', 'the send failed');

    const words = routineCard(id);
    expect(words).not.toBeNull();
    expect(words!.startsWith('"Morning brief" has not finished its last 3 scheduled runs')).toBe(true);
    expect(words).toContain('3 ended without the message it owes');
    expect(routineStanding(id)).toBe(1);
  });

  it('two failed runs count two failed on one card', async () => {
    box.at('2026-05-01T12:00:00Z');
    const id = await box.daily('Night report', '2026-05-01T22:00:00Z');

    box.at('2026-05-01T22:00:00Z');
    await box.checkScheduledTasks();
    await onTaskRunComplete(id, 'failed', 'it could not run');
    box.at('2026-05-02T22:00:00Z');
    await box.checkScheduledTasks();
    await onTaskRunComplete(id, 'failed', 'it could not run');

    const words = routineCard(id);
    expect(words).not.toBeNull();
    expect(words!.startsWith('"Night report" has not finished its last 2 scheduled runs')).toBe(true);
    expect(words).toContain('2 failed');
  });

  it('one plain failed run makes the card', async () => {
    box.at('2026-06-01T12:00:00Z');
    const id = await box.daily('Weekly tidy', '2026-06-01T22:00:00Z');
    // A plain task owes nobody: its failed run settles failed, not undelivered.
    box.at('2026-06-01T22:00:00Z');
    await box.checkScheduledTasks();
    await onTaskRunComplete(id, 'failed', 'it broke');

    const words = routineCard(id);
    expect(words).not.toBeNull();
    expect(words!.startsWith('"Weekly tidy" has not finished its last 1 scheduled run,')).toBe(true);
    expect(words).toContain('1 failed');
  });

  it('a failed final run makes no routine card', async () => {
    box.at('2026-07-01T12:00:00Z');
    const id = await endsAfterOneRun('One-shot report', '2026-07-01T22:00:00Z');
    box.at('2026-07-01T22:00:00Z');
    await box.checkScheduledTasks();
    await onTaskRunComplete(id, 'failed', 'it broke on its only run');

    expect(routineCard(id)).toBeNull();
    expect(routineStanding(id)).toBe(0);
  });

  it('a dismissed card stays silent until the owner writes, then tells again', async () => {
    box.at('2026-08-01T12:00:00Z');
    const id = await box.daily('Evening note', '2026-08-01T22:00:00Z');

    box.at('2026-08-01T22:00:00Z');
    await box.checkScheduledTasks();
    await onTaskRunComplete(id, 'failed', 'it broke');
    expect(routineCard(id)).not.toBeNull();

    dismissOwnerNotice(`routine:${id}`);
    box.at('2026-08-02T22:00:00Z');
    await box.checkScheduledTasks();
    await onTaskRunComplete(id, 'failed', 'it broke again');
    expect(routineStanding(id)).toBe(0);

    ownerWrites(Date.now());
    box.at('2026-08-03T22:00:00Z');
    await box.checkScheduledTasks();
    await onTaskRunComplete(id, 'failed', 'it broke once more');
    expect(routineStanding(id)).toBe(1);
    expect(routineCard(id)!.startsWith('"Evening note" has not finished its last 3 scheduled runs')).toBe(true);
  });

  it('a run that closes complete clears the card', async () => {
    box.at('2026-09-01T12:00:00Z');
    const id = await box.daily('Standing check', '2026-09-01T22:00:00Z');

    box.at('2026-09-01T22:00:00Z');
    await box.checkScheduledTasks();
    await onTaskRunComplete(id, 'failed', 'it broke');
    box.at('2026-09-02T22:00:00Z');
    await box.checkScheduledTasks();
    await onTaskRunComplete(id, 'failed', 'it broke');
    expect(routineStanding(id)).toBe(1);

    box.at('2026-09-03T22:00:00Z');
    await box.checkScheduledTasks();
    await onTaskRunComplete(id, 'complete', 'it ran at last');
    sweepOwnerNotices();
    expect(routineStanding(id)).toBe(0);
    expect(routineCard(id)).toBeNull();
  });
});
