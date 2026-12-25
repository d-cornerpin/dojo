// Closing a project closes its unfinished tasks. Another live agent's task: every agent but the main agent is
// refused; the main agent is warned once and the same close goes through; the task ends cancelled and its
// agent is told. Driven through the real tool calls.
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../../db/connection.js', async () => (await import('./helpers/done-db.js')).connectionMock());
vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

import { decide } from '../decide.js';
import { closeProjectAndOpenTasks } from '../../../tracker/schema.js';
import { openTurnContext, endTurnContext } from '../../../agent/turn-context.js';
import { freshBoard, call, stateOf, ownerSays, MAIN, WORKER, OTHER, TASK } from './helpers/decision-world.js';
import { doneDb } from './helpers/done-db.js';

const PROJECT = 'proj-shared';

/** A project worked by `lead`, holding the board's task, which OTHER works. */
function shared(lead: string): void {
  freshBoard(OTHER);
  const at = Date.now() - 60_000;
  doneDb().prepare(
    `INSERT INTO work (id, kind, agent_id, requester, root_kind, root_id, state, intent, wakes, closes_thread, title, opened_at, updated_at)
     VALUES (?, 'project', ?, 'owner', 'tracker', ?, 'open', 'task', 1, 0, 'The launch', ?, ?)`,
  ).run(PROJECT, lead, PROJECT, at, at);
  doneDb().prepare('UPDATE work SET parent_id = ? WHERE id = ?').run(PROJECT, TASK);
}

const close = (agent: string) => call(agent, 'work_update', { action: 'close_project', project_id: PROJECT, outcome: 'cant_be_done',
  proof: [{ kind: 'remainder', ref: 'the two venue bookings', reason: 'The venue fell through' }], note: 'The venue fell through' });
const toldOther = (): string[] => (doneDb().prepare("SELECT content FROM messages WHERE agent_id = ? AND content LIKE '%is cancelled%'")
  .all(OTHER) as Array<{ content: string }>).map((m) => m.content);

describe('closing a project that holds another agent\'s unfinished task', () => {
  it('a helper is refused, told the task and who holds it, and nothing moves', async () => {
    shared(WORKER);
    openTurnContext(WORKER);
    try {
      for (let i = 0; i < 2; i++) {
        const r = await close(WORKER);
        expect(r.isError).toBe(true);
        expect(r.content).toContain(`"Write the report" [${TASK}] (held by agent ${OTHER})`);
      }
    } finally { endTurnContext(WORKER); }
    expect([stateOf(PROJECT), stateOf()]).toEqual(['open', 'claimed']);
  });

  it('the main agent is warned once, the same close goes through, and the task ends cancelled with its agent told', async () => {
    shared(MAIN);
    openTurnContext(MAIN);
    try {
      const first = await close(MAIN);
      expect(first.isError).toBe(true);
      expect(first.content).toContain('repeat the exact same call');
      expect(stateOf(PROJECT)).toBe('open');
      const second = await close(MAIN);
      expect(second.isError, second.content).toBe(false);
    } finally { endTurnContext(MAIN); }
    expect(decide({ workId: PROJECT, deciderAgentId: null, verdict: 'approve', reason: 'The venue is gone' }).kind).toBe('decided');
    expect([stateOf(PROJECT), stateOf()]).toEqual(['failed', 'abandoned']);
    expect(toldOther()).toHaveLength(1);
  });

  it('a second close written in the same answer is warned too; the next answer\'s goes through', async () => {
    shared(MAIN);
    const bag = openTurnContext(MAIN);
    try {
      bag.refusedOnceSigs.answer = [];
      expect((await close(MAIN)).content).toContain('repeat the exact same call');
      expect((await close(MAIN)).content).toContain('repeat the exact same call');
      bag.refusedOnceSigs.answer = [];
      expect((await close(MAIN)).isError).toBe(false);
    } finally { endTurnContext(MAIN); }
  });

  it('the main agent cancelling on the owner\'s words is warned once too', async () => {
    shared(MAIN);
    const said = ownerSays('Cancel the launch project.');
    openTurnContext(MAIN).root = { kind: 'ask', id: said, sourceMessageId: said };
    const cancel = () => call(MAIN, 'work_validate', { action: 'decide', task_id: PROJECT, verdict: 'cancel', reason: 'The owner called it off', user_quote: 'Cancel the launch project.' });
    try {
      expect((await cancel()).content).toContain('repeat the exact same call');
      expect(stateOf()).toBe('claimed');
      expect((await cancel()).isError).toBe(false);
    } finally { endTurnContext(MAIN); }
    expect([stateOf(PROJECT), stateOf()]).toEqual(['abandoned', 'abandoned']);
  });

  it('the owner\'s cancel from the dashboard goes through at once and the agent is told', () => {
    shared(WORKER);
    expect(closeProjectAndOpenTasks({ projectId: PROJECT, taskStatus: 'cancelled', reason: 'The launch is off' }).projectClosed).toBe(true);
    expect(stateOf()).toBe('abandoned');
    expect(toldOther()).toHaveLength(1);
  });
});
