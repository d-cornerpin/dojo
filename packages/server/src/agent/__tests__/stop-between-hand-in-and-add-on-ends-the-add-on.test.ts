// Stop reads "was this answered" by the pickup rule: an add-on that came after the helper's answer, before any turn
// took it up, is not answered by that answer, so the owner's Stop ends it.
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../../db/connection.js', async () => (await import('./helpers/agent-requests.js')).connectionMock());
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../v2/loop.js', () => ({ runV2Turn: async () => {} }));

import { runMigrations } from '../../db/migrations.js';
import { stopByOwner } from '../runtime.js';
import { stoppedAgents } from '../shared-state.js';
import { deliverA2AMessage } from '../a2a-transport.js';
import { openTurnContext, endTurnContext } from '../turn-context.js';
import { runPreflight } from '../v2/steps/preflight/index.js';
import { freshAgentsDb, preflightCtx, askerDelegates, replyLands, testDb, HELPER, ASKER } from './helpers/agent-requests.js';

const THREAD = 'thread-addon-0001';
beforeEach(() => { freshAgentsDb(runMigrations); stoppedAgents.clear(); });

describe('stop between hand-in and add-on ends the add-on', () => {
  it('the add-on is swept by the Stop', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });   // the answer and the add-on land in the same instant
    await askerDelegates('QUESTION', THREAD);
    const bag = openTurnContext(HELPER);
    expect((await runPreflight(bag, preflightCtx())).directive).toBe('proceed');
    await replyLands(HELPER, ASKER, THREAD);
    endTurnContext(HELPER);
    await deliverA2AMessage({ intent: 'QUESTION', threadId: THREAD, requiresResponse: true, payload: 'one more thing', toAgent: HELPER, fromAgent: ASKER });

    expect(stopByOwner(HELPER)).toMatchObject({ ended: 1 });
    const addOn = testDb().prepare(`SELECT swept_at AS swept FROM messages WHERE agent_id = ? AND a2a_thread_id = ? AND role = 'user'
      ORDER BY seq DESC LIMIT 1`).get(HELPER, THREAD) as { swept: number | null };
    expect(addOn.swept).not.toBeNull();
    vi.useRealTimers();
  });
});
