// A task an agent moves in the last moment of a turn counts as worked by that turn, even when the next turn starts in
// the same second, and not by the next one.
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../../db/connection.js', async () => (await import('../../agent/__tests__/helpers/agent-requests.js')).connectionMock());

import { runMigrations } from '../../db/migrations.js';
import { transition } from '../store.js';
import { servedBy } from '../task-turns.js';
import { endTurnContext } from '../../agent/turn-context.js';
import { liveTurn } from '../../agent/v2/__tests__/helpers/live-turn.js';
import { freshAgentsDb, testDb, HELPER } from '../../agent/__tests__/helpers/agent-requests.js';

const worked = (n: number): string[] => servedBy(HELPER, n).filter((s) => s.how === 'worked').map((s) => s.id);
beforeEach(() => { freshAgentsDb(runMigrations); vi.useFakeTimers({ toFake: ['Date'] }); });

describe('work at the end of a turn counts for that turn', () => {
  it('the move counts for its own turn, not the one that starts in the same second', () => {
    vi.setSystemTime(1_800_000_000_100);
    testDb().prepare(`INSERT INTO work (id, kind, agent_id, requester, root_kind, root_id, state, intent, wakes, closes_thread, title, opened_at, updated_at)
      VALUES ('task-1', 'task', ?, 'agent', 'tracker', 'task-1', 'open', 'ASSIGN', 0, 0, 'Sort the files', ?, ?)`).run(HELPER, Date.now(), Date.now());
    liveTurn(HELPER, { turnNumber: 1 });
    vi.setSystemTime(1_800_000_000_800);
    expect(transition('task-1', { to: 'claimed', by: 'agent', actorId: HELPER, reason: 'working on it' }).kind).toBe('applied');
    endTurnContext(HELPER);
    vi.setSystemTime(1_800_000_000_900);
    liveTurn(HELPER, { turnNumber: 2 });
    expect([worked(1), worked(2)]).toEqual([['task-1'], []]);
    endTurnContext(HELPER);
    vi.useRealTimers();
  });
});
