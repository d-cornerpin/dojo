// A helper's answer settles the asker's piece only from a turn that picked up the asker's newest request on that
// thread: an answer written by a turn that never saw the follow-up leaves the piece open for the real one.
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../../db/connection.js', async () => (await import('./helpers/agent-requests.js')).connectionMock());
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../runtime.js', async (orig) => ({ ...(await orig<object>()), getAgentRuntime: () => ({ handleMessage: async () => 'ran' }) }));

import { runMigrations } from '../../db/migrations.js';
import { deliverA2AMessage } from '../a2a-transport.js';
import { openTurnContext, endTurnContext } from '../turn-context.js';
import { runPreflight } from '../v2/steps/preflight/index.js';
import { freshAgentsDb, preflightCtx, askerDelegates, pieceState, HELPER, ASKER } from './helpers/agent-requests.js';

const THREAD = 'thread-late-0001';
const answer = (payload: string) => deliverA2AMessage({ intent: 'ANSWER', threadId: THREAD, requiresResponse: false, payload, toAgent: ASKER, fromAgent: HELPER });
async function helperPicksUp(): Promise<void> {
  endTurnContext(HELPER);
  expect((await runPreflight(openTurnContext(HELPER), preflightCtx())).directive).toBe('proceed');
}
beforeEach(() => freshAgentsDb(runMigrations));

describe('a late answer to an old request does not settle the new one', () => {
  it('the piece waits for a turn that saw the follow-up', async () => {
    const ask = await askerDelegates('QUESTION', THREAD);
    await helperPicksUp();
    await deliverA2AMessage({ intent: 'QUESTION', threadId: THREAD, requiresResponse: true, payload: 'and for next week?', toAgent: HELPER, fromAgent: ASKER });
    await answer('This week is free.');
    expect(pieceState(ask)).toBe('open');

    await helperPicksUp();
    await answer('Both weeks are free.');
    expect(pieceState(ask)).toBe('done');
    endTurnContext(HELPER);
  });
});
