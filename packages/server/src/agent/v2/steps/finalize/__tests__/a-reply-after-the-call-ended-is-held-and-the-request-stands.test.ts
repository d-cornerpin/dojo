// A phone reply written after the call ended is recorded as held in the dashboard, like the other held replies, and
// the request on the call is not failed for it: the dashboard copy can still answer it.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../../../../db/connection.js', () => ({
  getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
  closeDb: vi.fn(), getDbPath: () => ':memory:',
}));
vi.mock('../../../../access/engine-route.js', () => ({ engineMayRouteTo: () => true, engineRouteRefusalReason: () => 'withheld' }));
vi.mock('../../../../agent-notice.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), postAgentNotice: () => 'notice' }));
vi.mock('../../../../../logger.js', () => ({ createLogger: () => ({ info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() }) }));
vi.mock('../../../../../config/platform.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), isPrimaryAgent: () => true }));
vi.mock('../../../../../services/presence.js', () => ({ getPresence: () => 'in_dojo', isImessageConfigured: () => false }));
vi.mock('../link-backstop.js', () => ({ appendUndeliveredLinks: async (s: unknown) => s }));
vi.mock('../../../../../gateway/ws.js', () => ({ broadcast: () => {} }));
vi.mock('../../../../../twilio/call-session.js', () => ({ getCallSession: () => undefined }));

import { runMigrations } from '../../../../../db/migrations.js';
import { routeTerminalReply } from '../route-reply.js';
import { openTurnContext, endTurnContext } from '../../../../turn-context.js';
import { insertMessage } from '../../../../../memory/message-store.js';
import { claimAsk, stampClaimingTurn } from '../../../../../work/store.js';
import { settleAsksAtTurnFinalize } from '../../../../../work/ask-settlement.js';

const AGENT = 'agent-phone';
const CONV = 'conv-phone';

beforeEach(() => {
  mockDb.current = new Database(':memory:'); runMigrations();
  mockDb.current.prepare("INSERT INTO agents (id, name, status, classification) VALUES (?, 'main', 'idle', 'standard')").run(AGENT);
  mockDb.current.prepare("INSERT INTO conversations (id, agent_id, channel, provider, counterparty_id, created_at) VALUES (?, ?, 'phone', 'twilio', 'owner', datetime('now'))").run(CONV, AGENT);
});
afterEach(() => { endTurnContext(AGENT); mockDb.current?.close(); mockDb.current = null; });

describe('a reply after the call ended is held and the request stands', () => {
  it('a held row on the phone, and the request is not failed', async () => {
    insertMessage({ id: 'm-call', agentId: AGENT, role: 'user', content: 'Remind me to call the vet', channel: 'phone', conversationId: CONV });
    mockDb.current!.prepare("INSERT INTO turns (agent_id, turn_number, started_at, answered) VALUES (?, 1, datetime('now'), 0)").run(AGENT);
    claimAsk('ask:m-call', AGENT);
    stampClaimingTurn('ask:m-call', 1);
    const root = { kind: 'ask' as const, id: 'm-call', sourceMessageId: 'm-call', conversationId: CONV };
    Object.assign(openTurnContext(AGENT), { turnNumber: 1, root });
    const state = { lastAssistantTextForIM: 'I will remind you at five.', explicitSendThisTurn: {}, repliedToCounterpartyThisTurn: {}, steerQueue: { pending: [], fired: [] },
      inboundContext: { phoneCallSid: 'CA-ended' }, inboundChannel: 'phone' } as never;
    const ctx = { agentId: AGENT, turnNumber: 1, turnCtx: { address: { kind: 'person', isOwner: true, boundChannel: 'phone', autoRoutes: true }, root, replyFiles: [] },
      counterparty: { kind: 'user', channel: 'phone', senderId: 'owner', relation: 'owner' }, chosenConvKey: 'c', settledContextWakeTurn: false, isEngineTurn: false,
      persistRoutingMarker: () => {} } as never;
    await routeTerminalReply(state, ctx);
    endTurnContext(AGENT);
    mockDb.current!.prepare("UPDATE turns SET ended_at = datetime('now'), exit_reason = 'answered' WHERE agent_id = ?").run(AGENT);

    expect(mockDb.current!.prepare('SELECT channel, outcome FROM deliveries WHERE agent_id = ?').all(AGENT)).toEqual([{ channel: 'phone', outcome: 'held' }]);
    settleAsksAtTurnFinalize({ agentId: AGENT, turnNumber: 1, retryAt: null, paidBeforeLimit: false, parkedTask: null, jobTurn: false, forcedEmpty: false, silenceAllowed: false, peerBox: false });
    expect((mockDb.current!.prepare("SELECT state FROM work WHERE id = 'ask:m-call'").get() as { state: string }).state).not.toBe('failed');
  });
});
