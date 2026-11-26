// A phone reply written after the call ended is recorded as held in the dashboard, like the other held replies, and
// the request on the call is not failed for it: the dashboard copy can still answer it.
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../../../../../db/connection.js', async () => (await import('../../../__tests__/helpers/reply-sender.js')).connectionMock());
vi.mock('../../../../access/engine-route.js', () => ({ engineMayRouteTo: () => true, engineRouteRefusalReason: () => 'withheld' }));
vi.mock('../../../../../config/platform.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), isPrimaryAgent: () => true }));
vi.mock('../../../../../services/presence.js', () => ({ getPresence: () => 'in_dojo', isImessageConfigured: () => false }));
vi.mock('../link-backstop.js', () => ({ appendUndeliveredLinks: async (s: unknown) => s }));
vi.mock('../../../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../../../../twilio/call-session.js', () => ({ getCallSession: () => undefined }));

import { runMigrations } from '../../../../../db/migrations.js';
import { routeTerminalReply } from '../route-reply.js';
import { endTurnContext } from '../../../../turn-context.js';
import { settleAsksAtTurnFinalize } from '../../../../../work/ask-settlement.js';
import { freshReplyDb, personTurn, testDb, AGENT } from '../../../__tests__/helpers/reply-sender.js';
import { claimedAsk } from '../../../__tests__/helpers/owner-stop.js';
import { liveTurn } from '../../../__tests__/helpers/live-turn.js';
import { CONV } from '../../../__tests__/helpers/text-request.js';

beforeEach(() => freshReplyDb(runMigrations));

describe('a reply after the call ended is held and the request stands', () => {
  it('a held row on the phone, and the request is not failed', async () => {
    const ask = claimedAsk('m-call', CONV, 1);
    liveTurn(AGENT, { turnNumber: 1, root: { kind: 'ask', id: 'm-call', sourceMessageId: 'm-call', conversationId: CONV } });
    await routeTerminalReply(...personTurn('I will remind you at five.', { channel: 'phone' } as never, 1, { phoneCallSid: 'CA-ended' }));
    endTurnContext(AGENT);
    testDb().prepare("UPDATE turns SET ended_at = datetime('now'), exit_reason = 'answered' WHERE agent_id = ?").run(AGENT);

    expect(testDb().prepare('SELECT channel, outcome FROM deliveries WHERE agent_id = ?').all(AGENT)).toEqual([{ channel: 'phone', outcome: 'held' }]);
    settleAsksAtTurnFinalize({ agentId: AGENT, turnNumber: 1 });
    expect((testDb().prepare('SELECT state FROM work WHERE id = ?').get(ask) as { state: string }).state).not.toBe('failed');
  });
});
