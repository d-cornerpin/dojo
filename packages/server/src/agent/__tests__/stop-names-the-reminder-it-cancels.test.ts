// Stop ends the request, and with it a reminder that request had set: the words the owner gets name it.
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../db/connection.js', async () => (await import('../v2/__tests__/helpers/reply-sender.js')).connectionMock());
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../v2/loop.js', () => ({ runV2Turn: async () => {} }));

import { runMigrations } from '../../db/migrations.js';
import { stopByOwner, stopSaid } from '../runtime.js';
import { executeTool, toolResultOf } from '../tools/index.js';
import { endTurnContext } from '../turn-context.js';
import { liveTurn } from '../v2/__tests__/helpers/live-turn.js';
import { claimedAsk } from '../v2/__tests__/helpers/owner-stop.js';
import { freshReplyDb, testDb, AGENT } from '../v2/__tests__/helpers/reply-sender.js';

describe('Stop just after a reminder was set', () => {
  it('cancels it and says so by name', async () => {
    freshReplyDb(runMigrations);
    claimedAsk('ask-1', 'conv-owner', 1);
    liveTurn(AGENT, { turnNumber: 1, root: { kind: 'ask', id: 'ask-1', sourceMessageId: 'ask-1' } });
    const made = toolResultOf(await executeTool(AGENT, { id: 'call-1', name: 'work_open', arguments: {
      kind: 'task', title: 'Get the kids', goal: 'the owner is reminded', scheduled_start: new Date(Date.now() + 3_600_000).toISOString(),
    } }));
    expect(made.isError, made.content).toBeFalsy();

    const r = stopByOwner(AGENT);
    endTurnContext(AGENT);

    expect(testDb().prepare("SELECT state FROM work WHERE title = 'Get the kids'").get()).toEqual({ state: 'abandoned' });
    expect(stopSaid(r)).toBe('Stopped. 1 request ended. The scheduled "Get the kids" was cancelled too.');
  });
});
