// The pickup mark is the last message row that existed when the turn picked up, in any store: a reply the Dojo wrote
// into the asker's store just before the helper's turn picked the request up is read as already there, not as that
// turn's answer, so the request stays owed.
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../../db/connection.js', async () => (await import('./helpers/agent-requests.js')).connectionMock());
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: async () => 'ran' }) }));

import { runMigrations } from '../../db/migrations.js';
import { openTurnContext, endTurnContext } from '../turn-context.js';
import { runPreflight } from '../v2/steps/preflight/index.js';
import { agentRequests } from '../v2/owed.js';
import { freshAgentsDb, preflightCtx, askerDelegates, replyLands, HELPER, ASKER } from './helpers/agent-requests.js';

const THREAD = 'thread-before-0001';
beforeEach(() => freshAgentsDb(runMigrations));

describe('a reply written before the pickup is not its answer', () => {
  it('the request is still owed after the turn picks it up', async () => {
    await askerDelegates('QUESTION', THREAD);
    await replyLands(HELPER, ASKER, THREAD);
    expect((await runPreflight(openTurnContext(HELPER), preflightCtx())).directive).toBe('proceed');
    expect(agentRequests(HELPER).map((r) => r.threadId)).toEqual([THREAD]);
    endTurnContext(HELPER);
  });
});
