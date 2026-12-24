// A turn that dies because the provider has no key is a provider failure the engine placed, like a cut: the turn
// records it, the request goes back to wait, and no silence rung is spent, so the agent is not walked toward a pause.
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../../../../../db/connection.js', async () => (await import('../../../__tests__/helpers/reply-sender.js')).connectionMock());

import { runMigrations } from '../../../../../db/migrations.js';
import { finalizeTurnRecord } from '../finalize-record.js';
import { classifyThrownCut, latchEngineCut } from '../../../engine-exit.js';
import { initState } from '../../../state.js';
import type { TeardownContext } from '../index.js';
import { AgentError } from '../../../../errors.js';
import { RE_SERVE_MARKER } from '../../../../../work/ask-settlement.js';
import { freshReplyDb, testDb, AGENT } from '../../../__tests__/helpers/reply-sender.js';
import { claimedAsk } from '../../../__tests__/helpers/owner-stop.js';
import { turnRow } from '../../../__tests__/helpers/live-turn.js';

beforeEach(() => freshReplyDb(runMigrations));

describe('a turn with no key backs off and does not pause the agent', () => {
  it('recorded as a provider failure; the request waits again and spends no silence rung', async () => {
    const ask = claimedAsk('m-ask', 'conv-dashboard', 1);
    turnRow(AGENT, 1, { kind: 'ask', id: 'm-ask' }, true);
    const cut = classifyThrownCut(new AgentError('No credential found for provider: p', '', { code: 'NO_API_KEY', retryable: false }), AGENT);
    expect(cut).toBe('provider_error');
    const state = latchEngineCut(initState({ agentId: AGENT, turnNumber: 1, inboundChannel: 'dashboard' } as never), cut!);
    await finalizeTurnRecord(state, { agentId: AGENT, turnCtx: { agentId: AGENT, keptOnDelivery: [] } as never, turnNumber: 1, db: testDb(), chosenConvKey: null, chosenConversationId: null,
      counterparty: { kind: 'user', relation: 'owner', channel: 'dashboard' }, reArmIfStrandedNoAnswer: vi.fn(), stopStatusHeartbeat: vi.fn() } as unknown as TeardownContext);
    expect(testDb().prepare('SELECT exit_reason AS r FROM turns WHERE agent_id = ?').get(AGENT)).toEqual({ r: 'provider_error' });
    expect(testDb().prepare('SELECT state FROM work WHERE id = ?').get(ask)).toEqual({ state: 'open' });
    expect(testDb().prepare(`SELECT COUNT(*) AS n FROM work_events WHERE work_id = ? AND kind = 'audit' AND json_extract(payload, '$.marker') = ?
      AND COALESCE(json_extract(payload, '$.cause'), 'silence') = 'silence'`).get(ask, RE_SERVE_MARKER)).toEqual({ n: 0 });
  });
});
