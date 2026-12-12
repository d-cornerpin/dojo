// A send to a person from a turn whose run already stands delivered is refused once, naming where and when it went;
// the identical repeat goes. A run reached only on the dashboard for a text request is not delivered, so its text goes.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import Database from 'better-sqlite3';
import { randomUUID } from 'node:crypto';

const mockDb: { current: Database.Database | null } = { current: null };
vi.mock('../../../../../db/connection.js', () => ({ getDb: () => mockDb.current!, closeDb: vi.fn(), getDbPath: () => ':memory:' }));
vi.mock('../../../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

import { runMigrations } from '../../../../../db/migrations.js';
import { initState } from '../../../state.js';
import { runRefusalGates } from '../refusal-gates.js';
import { turnRow } from '../../../__tests__/helpers/live-turn.js';

const AGENT = randomUUID();
const RUN = 'run-reminder-1';
const TEXT = { recipient: '+16065550101', message: 'Time to call the vet.' };

/** The reminder's run, its delivery on `channel` when `delivered`, and the turn serving it. */
function reminderRun(delivered: boolean): void {
  const db = mockDb.current!;
  db.prepare(`INSERT INTO deliveries (id, agent_id, tool, channel, outcome, created_at, updated_at)
    VALUES ('d-1', ?, 'auto-route', 'imessage', 'delivered', '2026-11-20 17:00:00', datetime('now'))`).run(AGENT);
  const row = db.prepare(`INSERT INTO work (id, kind, parent_id, agent_id, requester, root_kind, root_id, state, intent, wakes, closes_thread, title,
    result_delivery_id, opened_at, updated_at, closed_at) VALUES (?, ?, ?, ?, 'owner', 'tracker', ?, ?, 'DO', 0, 0, 'Call the vet', ?, ?, ?, ?)`);
  row.run('task-reminder', 'task', null, AGENT, 'task-reminder', 'claimed', null, Date.now(), Date.now(), null);
  row.run(RUN, 'occurrence', 'task-reminder', AGENT, RUN, delivered ? 'done' : 'claimed', delivered ? 'd-1' : null, Date.now(), Date.now(), delivered ? Date.now() : null);
  turnRow(AGENT, 2, { kind: 'occurrence', id: RUN }, true);
}
const send = (seen: Set<string>): string | null => runRefusalGates(initState({ agentId: AGENT, turnNumber: 2, lastUserMessageContent: null } as never) as never,
  { id: randomUUID(), name: 'imessage_send', arguments: TEXT } as never,
  { agentId: AGENT, turnNumber: 2, turnCtx: { root: { kind: 'occurrence', id: RUN, sourceMessageId: null }, turnNumber: 2 }, refusedOnceSigs: seen, result: { toolCalls: [] } } as never).refusal?.content ?? null;

beforeEach(() => { mockDb.current = new Database(':memory:'); runMigrations(); });

describe('a delivered reminder is not texted again without a choice', () => {
  it('refused once with where and when it went; the repeat goes', () => {
    reminderRun(true);
    const seen = new Set<string>();
    expect(send(seen)).toMatch(/^\[Engine: nothing ran\] Not sent\. This run was already delivered on imessage at .+\. If it should go as it is, repeat the exact same call now and it will go\.$/);
    expect(send(seen)).toBeNull();
  });

  it('a run not yet delivered on its text channel is not refused', () => {
    reminderRun(false);
    expect(send(new Set())).toBeNull();
  });
});
