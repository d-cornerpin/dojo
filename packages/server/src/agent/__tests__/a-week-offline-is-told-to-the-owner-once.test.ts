// A request a helper never answered, older than the sweep reaches after the Mac was off: the owner is told once.
import { describe, it, expect } from 'vitest';
import { scratchDojo, HELPER, MAIN } from '../tools/__tests__/scratch-dojo.js';
import { getDb } from '../../db/connection.js';
import { resolveJoinsAtBoot, sweepExpiredJoins } from '../a2a-transport.js';

await scratchDojo('week-offline');
const EIGHT_DAYS = 8 * 24 * 60 * 60 * 1000;

describe('a delegation older than a week at boot', () => {
  it('reaches the owner once and sends the asker nothing', async () => {
    const db = getDb();
    const then = Date.now() - EIGHT_DAYS;
    const row = db.prepare(`INSERT INTO work (id, kind, agent_id, root_kind, root_id, parent_id, state, remaining_children, assignee_agent, requester, requester_id, intent, wakes, closes_thread, opened_at, updated_at, ttl_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'agent', ?, 'ASSIGN', 1, 0, ?, ?, ?)`);
    row.run('ask', 'ask', MAIN, 'message', 'm1', null, 'blocked', 1, null, MAIN, then, then, then);
    row.run('piece', 'task', MAIN, 'a2a_thread', 't1', 'ask', 'open', null, HELPER, MAIN, then, then, then);
    const told = (): string[] => (db.prepare("SELECT value FROM healer_state WHERE scope = 'owner_told'").all() as Array<{ value: string }>).map((r) => r.value);

    await resolveJoinsAtBoot();
    await resolveJoinsAtBoot();
    await sweepExpiredJoins();

    expect(told()).toEqual([expect.stringContaining('main was waiting on helper')]);
    expect((db.prepare('SELECT COUNT(*) AS n FROM messages').get() as { n: number }).n).toBe(0);
    expect((db.prepare("SELECT state FROM work WHERE id = 'ask'").get() as { state: string }).state).toBe('blocked');
  });
});
