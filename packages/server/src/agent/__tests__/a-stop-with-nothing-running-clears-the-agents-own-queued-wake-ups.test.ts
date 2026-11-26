// A Stop pressed while nothing runs still clears the wake-ups the agent queued for itself, so no turn starts after it.
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../../db/connection.js', async () => (await import('./helpers/agent-requests.js')).connectionMock());
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../v2/loop.js', () => ({ runV2Turn: async () => {} }));

import { runMigrations } from '../../db/migrations.js';
import { stopByOwner } from '../runtime.js';
import { pendingWakeups, queueSelfWake, stoppedAgents } from '../shared-state.js';
import { freshAgentsDb, HELPER } from './helpers/agent-requests.js';

beforeEach(() => { freshAgentsDb(runMigrations); stoppedAgents.clear(); pendingWakeups.clear(); });

describe("a stop with nothing running clears the agent's own queued wake-ups", () => {
  it('the queued self wake is gone and Stop says nothing was running', () => {
    expect(queueSelfWake(HELPER, 'a follow-up it set itself')).toBe(true);
    expect(stopByOwner(HELPER)).toMatchObject({ nothingRunning: true });
    expect(pendingWakeups.has(HELPER)).toBe(false);
  });
});
