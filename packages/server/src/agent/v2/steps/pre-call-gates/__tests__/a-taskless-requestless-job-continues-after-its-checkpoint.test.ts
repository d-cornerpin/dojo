// At the checkpoint a job with no task, on a turn that serves a person but no request, continues like any job: the
// checkpoint opens the engine's own task for it, titled as a job with no source message, and dates it. A turn that
// serves no person, with no task and no request, opens no task and stops at the checkpoint.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb: { current: Database.Database | null } = { current: null };
vi.mock('../../../../../db/connection.js', () => ({
  getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
}));
vi.mock('../../../../../gateway/ws.js', () => ({ broadcast: vi.fn(), stampPersistedRow: (e: unknown) => e }));
vi.mock('../../../../runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: async () => undefined }) }));

import { runMigrations } from '../../../../../db/migrations.js';
import { endTurnContext } from '../../../../turn-context.js';
import { liveTurn } from '../../../__tests__/helpers/live-turn.js';
import { advance, initState } from '../../../state.js';
import { runTurnTimeBudget } from '../turn-budget.js';
import { PRE_CALL_GATES_PHASE, type PreCallGatesContext } from '../index.js';

const AGENT = 'agent-own-job';

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  mockDb.current.prepare("INSERT INTO agents (id, name, status) VALUES (?, 'Own Job', 'working')").run(AGENT);
});
const checkpointState = () => advance(initState({
  agentId: AGENT, contextWindow: 128_000, isAutoRouted: false, configuredModelId: 'm', turnNumber: 4,
  triggeredByIMessage: false, triggeredByA2AReplyIntent: null, lastUserMessageContent: null,
  lastUserMessageId: null, inboundChannel: null, inboundContext: null,
}), { phase: PRE_CALL_GATES_PHASE, loopCount: 501 });
afterEach(() => { endTurnContext(AGENT); mockDb.current?.close(); mockDb.current = null; });

describe('a taskless requestless job continues after its checkpoint', () => {
  it('the checkpoint opens the engine task, with no source message, and dates it', async () => {
    liveTurn(AGENT, { turnNumber: 4, convKey: 'owner:dashboard' });
    const out = await runTurnTimeBudget(checkpointState(), { agentId: AGENT, turnNumber: 4, configuredModelId: 'm' } as unknown as PreCallGatesContext);

    expect(out).toMatchObject({ directive: 'exit', reason: 'turn-time-budget' });
    const task = mockDb.current!.prepare("SELECT title, source_message_id, next_attempt_at, state FROM work WHERE agent_id = ? AND root_kind = 'engine_scaffold'").get(AGENT) as Record<string, unknown> | undefined;
    expect(task).toMatchObject({ title: 'Long job (opened by the Dojo)', source_message_id: null, state: 'claimed' });
    expect(task?.next_attempt_at).not.toBeNull();
  });

  it('a turn serving no person opens no task at the checkpoint and still stops there', async () => {
    liveTurn(AGENT, { turnNumber: 4 });
    const out = await runTurnTimeBudget(checkpointState(), { agentId: AGENT, turnNumber: 4, configuredModelId: 'm' } as unknown as PreCallGatesContext);
    expect(out).toMatchObject({ directive: 'exit', reason: 'turn-time-budget' });
    expect(mockDb.current!.prepare("SELECT 1 FROM work WHERE agent_id = ? AND root_kind = 'engine_scaffold'").get(AGENT)).toBeUndefined();
  });
});
