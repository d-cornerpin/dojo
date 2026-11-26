// A reminder whose turn met a rate limit on its first call, with every model limited, is handed back and served
// again at the provider's reset; it is not left as served.
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../../db/connection.js', async () => (await import('./helpers/agent-requests.js')).connectionMock());
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: async () => 'ran' }) }));

import { runMigrations } from '../../db/migrations.js';
import { insertEngineEvent } from '../../memory/message-store.js';
import { openTurnContext, endTurnContext } from '../turn-context.js';
import { runPreflight } from '../v2/steps/preflight/index.js';
import { finalizeTurnRecord } from '../v2/steps/teardown/finalize-record.js';
import { latchEngineCut } from '../v2/engine-exit.js';
import { advance } from '../v2/state.js';
import { freshAgentsDb, preflightCtx, testDb, HELPER } from './helpers/agent-requests.js';

beforeEach(() => freshAgentsDb(runMigrations));

describe('a reminder held for a rate limit is served at the reset', () => {
  it('the reminder waits for the reset instead of standing served', async () => {
    insertEngineEvent({ id: 'ev-reminder', agentId: HELPER, content: '[SOURCE: SCHEDULER] [Reminder due] Call the vet.', originIntent: 'scheduler',
      turnNumber: null, work: { taskId: null, runId: null, rootKind: null, rootId: null } } as never);
    const bag = openTurnContext(HELPER);
    const out = await runPreflight(bag, preflightCtx());
    if (out.directive !== 'proceed') throw new Error('the reminder turn did not start');
    bag.retryAt = Date.now() + 120_000;   // every model limited on the first call: wait for the reset
    await finalizeTurnRecord(advance(latchEngineCut(bag.state!, 'provider_error'), { loopCount: 1 }), out.outputs.teardownContext());
    endTurnContext(HELPER);
    expect(testDb().prepare("SELECT served_by_turn AS served, next_attempt_at AS due FROM messages WHERE id = 'ev-reminder'").get())
      .toEqual({ served: null, due: bag.retryAt });
  });
});
