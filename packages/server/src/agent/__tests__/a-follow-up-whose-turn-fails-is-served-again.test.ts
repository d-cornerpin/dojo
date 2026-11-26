// A reply counts for a request only from a turn that picked the request up: a follow-up that arrived while the helper
// was answering the first one is still owed after the turn that took it up fails.
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../../db/connection.js', async () => (await import('./helpers/agent-requests.js')).connectionMock());
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: async () => 'ran' }) }));

import { runMigrations } from '../../db/migrations.js';
import { insertMessage } from '../../memory/message-store.js';
import { deliverA2AMessage } from '../a2a-transport.js';
import { openTurnContext, endTurnContext } from '../turn-context.js';
import { runPreflight } from '../v2/steps/preflight/index.js';
import { agentRequests } from '../v2/owed.js';
import { freshAgentsDb, preflightCtx, askerDelegates, replyLands, helperTurn, HELPER, ASKER } from './helpers/agent-requests.js';

const THREAD = 'thread-follow-0001';
beforeEach(() => freshAgentsDb(runMigrations));

describe('a follow-up whose turn fails is served again', () => {
  it('the answer written before the follow-up was picked up does not settle it', async () => {
    await askerDelegates('QUESTION', THREAD);
    const bag = openTurnContext(HELPER);
    expect((await runPreflight(bag, preflightCtx())).directive).toBe('proceed');
    await deliverA2AMessage({ intent: 'QUESTION', threadId: THREAD, requiresResponse: true, payload: 'and the second figure?', toAgent: HELPER, fromAgent: ASKER });
    await replyLands(HELPER, ASKER, THREAD);   // the first turn answers the first request, and records its own line
    insertMessage({ agentId: HELPER, role: 'assistant', content: 'Sent the first figure.' });
    endTurnContext(HELPER);

    const followUp = agentRequests(HELPER).map((r) => r.messageId);
    expect(followUp).toHaveLength(1);
    expect(await helperTurn('crash')).toBe(followUp[0]);
    expect(agentRequests(HELPER).map((r) => r.messageId)).toEqual(followUp);
  });
});
