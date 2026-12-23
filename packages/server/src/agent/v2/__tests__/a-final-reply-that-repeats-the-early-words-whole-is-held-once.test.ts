// A final reply that is the whole of the words this turn already texted the person is held once: the person is
// not texted the same words twice, the request stays waiting on the agent, and a reply written after the steer
// goes by beside the early words.
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../../../db/connection.js', async () => (await import('./helpers/reply-sender.js')).connectionMock());
vi.mock('../../../services/imessage-bridge.js', async (orig) => (await import('./helpers/reply-sender.js')).bridgeMock(await orig()));
vi.mock('../../../services/presence.js', () => ({ getPresence: () => 'in_dojo', isImessageConfigured: () => true }));
vi.mock('../../../config/platform.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), isPrimaryAgent: () => true }));
vi.mock('../../access/engine-route.js', () => ({ engineMayRouteTo: () => true, engineRouteRefusalReason: () => 'no grant' }));
vi.mock('../steps/finalize/link-backstop.js', () => ({ appendUndeliveredLinks: async (s: unknown) => s }));
vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

import { runMigrations } from '../../../db/migrations.js';
import { initState, advance } from '../state.js';
import { steerFired } from '../steer-queue.js';
import { runCloseoutFloors } from '../steps/post-call-classify/closeout-floors.js';
import { routeTerminalReply } from '../steps/finalize/route-reply.js';
import { deliverDueReplies } from '../channel-sender.js';
import { queueReply } from '../deliveries.js';
import { freshReplyDb, imessage, personTurn, testDb, AGENT, PERSON } from './helpers/reply-sender.js';
import { imessageTurn } from './helpers/imessage-turn.js';
import { claimedAsk } from './helpers/owner-stop.js';
import { pickedUp } from './helpers/live-turn.js';
import { CONV, askRow, turnRow } from './helpers/text-request.js';
import { settleAsksAtTurnFinalize } from '../../../work/ask-settlement.js';

const EARLY = "I don't have a dinner plan on file, so I can't give you a time.";
const NEW = 'Nothing is planned for tonight.';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  vi.setSystemTime(new Date());
  freshReplyDb(runMigrations);
});

describe('a final reply that repeats the early words whole is held once', () => {
  it('holds the whole repeat, keeps the request waiting, sends the new words, and holds once only', async () => {
    const ask = claimedAsk('msg-1', CONV, 7);
    pickedUp(AGENT, 7);
    await queueReply({
      agentId: AGENT,
      turnNumber: 7,
      root: { kind: 'ask', id: 'msg-1', sourceMessageId: 'msg-1', conversationId: CONV },
      text: EARLY,
      address: { channel: 'imessage', to: PERSON },
    });

    const state = advance(initState({ agentId: AGENT, turnNumber: 7 } as Parameters<typeof initState>[0]), { loopCount: 2 });
    const ctx = {
      agentId: AGENT, turnNumber: 7, db: testDb(), messageId: 'msg-repeat', settledContextWakeTurn: false,
      turnCtx: { root: { kind: 'ask', id: 'msg-1', sourceMessageId: 'msg-1', conversationId: CONV } },
      result: { content: EARLY, toolCalls: [], stopReason: 'end_turn' },
    };
    const sc = { persistedContent: EARLY, deliberateSurfaceTurn: false, interAgentTurn: false };
    const out = runCloseoutFloors(state, ctx as never, sc as never);
    expect(steerFired(out.state.steerQueue, 'redundant-closeout')).toBe(true);
    expect(sc.persistedContent).toBeNull();
    expect(askRow(ask).state).toBe('claimed');

    await routeTerminalReply(...personTurn(NEW, { channel: 'imessage' }, 7));
    await deliverDueReplies(Date.now());
    expect(imessage.sent).toEqual([EARLY, NEW]);

    const sc2 = { persistedContent: EARLY, deliberateSurfaceTurn: false, interAgentTurn: false };
    runCloseoutFloors(out.state, ctx as never, sc2 as never);
    expect(sc2.persistedContent).toBe(EARLY);
  });

  it('a whole repeat of the early words is held once, and the request still closes on its answer', async () => {
    const ask = claimedAsk('m-1', CONV, 1);
    turnRow(1, false);
    const turn = imessageTurn();
    await turn.startLine('Paris.');
    turn.closeout('Paris.');
    await turn.finalize();
    turnRow(1, true);
    pickedUp(AGENT, 1);
    settleAsksAtTurnFinalize({ agentId: AGENT, turnNumber: 1 });
    await deliverDueReplies(Date.now());
    expect(imessage.sent).toEqual(['Paris.']);
    expect(askRow(ask).state).toBe('done');
  });
});
