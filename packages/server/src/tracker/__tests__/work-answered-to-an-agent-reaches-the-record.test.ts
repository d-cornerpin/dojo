// C4 (PM-CANNOT-APPROVE.md): REAL WORK DONE AS AN ANSWER TO ANOTHER AGENT REACHES THE RECORD THE PM READS.
//
// Measured on the owner's box: three of the main agent's tasks were real work, answered over agent-to-
// agent mail (`send_to_agent`, the engine's verified receipt on record), then closed from a later turn,
// and the PM's door refused the uphold for "nothing on record". The answer to the agent that asked for
// the task is a delivery to the asker, and the one proof check (`work/done/proof.ts`) finds it whatever
// the close pointed at. What must stay true: nothing the engine did not see is counted. A send that did
// not land, a tool-call chip and the engine's own lines are never proof. Reads are the worker's process,
// not proof; the answer they produced is.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb: { current: Database.Database | null } = { current: null };
vi.mock('../../db/connection.js', async () => {
  const os = await import('node:os');
  const p = await import('node:path');
  return {
    getDb: () => {
      if (!mockDb.current) throw new Error('test DB not initialized');
      return mockDb.current;
    },
    closeDb: vi.fn(),
    getDbPath: () => p.join((process.env.DOJO_TEST_HOME_ROOT || os.tmpdir()), 'dojo-c4-test', 'dojo.db'),
  };
});
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => { /* no-op */ } }));
vi.mock('../../agent/a2a-transport.js', () => ({ deliverA2AMessage: async () => ({ delivered: true, threadId: 't' }) }));

import { runMigrations } from '../../db/migrations.js';
import { appendWorkEvent } from '../../work/store.js';
import { proofDelivery } from '../../work/done/proof.js';
import { openTrackerProject, openTrackerTask } from '../../work/tracker-store.js';
import { openTurnContext, endTurnContext } from '../../agent/turn-context.js';

const WORKER = 'main-agent';
const PM = 'pm-agent';
const REQUESTER = 'helper-agent';
const PM_TURN = 6434;
let projectId = '';
let n = 0;

const db = (): Database.Database => mockDb.current!;
function newTask(): string {
  return openTrackerTask({
    projectId, title: 'Establish the real disposal path for the blocked fixture rows', status: 'in_progress',
    assignedTo: WORKER, createdBy: REQUESTER, origin: { kind: 'agent', sourceMessageId: null, turn: null, convKey: null },
  });
}
/** The close (Key 1), filed from a LATER turn, pointing at the delivery G7 resolved for it. */
function fileClose(t: string, deliveryId: string): void {
  appendWorkEvent(t, 'validation_requested', WORKER, { requested_state: 'done', reason: 'complete', from: 'claimed', result_delivery_id: deliveryId }, Date.now() + (++n));
}
/** A delivery row, with the message it carried: on the a2a lane to the requesting agent unless the channel says otherwise. */
function delivery(id: string, message: { id: string; content: string; displayKind?: string } | null,
  o: { channel?: string; outcome?: string; receiptId?: string } = {}): string {
  const channel = o.channel ?? 'a2a';
  if (message) {
    db().prepare(`INSERT INTO messages (id, agent_id, lane, role, content, display_kind, turn_number, created_at, sent_at) VALUES (?, ?, ?, 'assistant', ?, ?, 1794, ?, ?)`)
      .run(message.id, WORKER, channel === 'a2a' ? 'a2a' : 'owner', message.content, message.displayKind ?? 'agent-text', Date.now() + (++n), Date.now() + n);
  }
  db().prepare(`INSERT INTO deliveries (id, agent_id, turn_number, tool, channel, recipient_id, message_id, receipt_id, detail, outcome, created_at)
    VALUES (?, ?, 1794, ?, ?, ?, ?, ?, ?, ?, datetime('now'))`)
    .run(id, WORKER, channel === 'a2a' ? 'send_to_agent' : 'dashboard', channel, channel === 'a2a' ? REQUESTER : null, message?.id ?? null,
      o.receiptId ?? null, channel === 'a2a' ? 'A2A ANSWER' : null, o.outcome ?? 'delivered');
  return id;
}
const ANSWER = 'The cancel is refused on blocked work; the decider is the owner.';

beforeEach(() => {
  n = 0;
  mockDb.current = new Database(':memory:');
  runMigrations();
  for (const id of [WORKER, PM, REQUESTER]) db().prepare("INSERT INTO agents (id, name, classification) VALUES (?, ?, 'apprentice')").run(id, id);
  projectId = openTrackerProject({ name: 'p', createdBy: WORKER, origin: { kind: 'agent', sourceMessageId: null, turn: null, convKey: null } } as never) as string;
  openTurnContext(PM).turnNumber = PM_TURN;
});
afterEach(() => { endTurnContext(PM); mockDb.current?.close(); mockDb.current = null; });

describe('C4: an answer sent to the agent that asked, on the engine\'s verified receipt, is on the record', () => {


  it('NEGATIVE CONTROL: a tool-call chip, or a line to someone who did not ask, is never the answer', () => {
    const a = newTask();
    fileClose(a, delivery('d-chip', { id: 'm-chip', content: '[{"type":"tool_use"}]', displayKind: 'tool-turn' }));
    expect(proofDelivery(a)).toBeNull();
    const b = newTask();
    fileClose(b, delivery('d-owner', { id: 'm-owner', content: ANSWER }, { channel: 'dashboard' }));
    expect(proofDelivery(b)).toBeNull();
  });
});
