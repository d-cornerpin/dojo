// A helper's hand-in made while the owner's request is still owed waits (8.4.12); the request's close ends that hold and
// starts the project manager's review through its one trigger, at once and once, not at the ladder's next sweep.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../../../db/connection.js', async () => (await import('./helpers/done-db.js')).connectionMock());
vi.mock('../../../gateway/ws.js', async () => (await import('./helpers/ladder-world.js')).wsMock());
vi.mock('../../../agent/runtime.js', async () => (await import('./helpers/ladder-world.js')).runtimeMock());
vi.mock('../../../memory/embeddings.js', () => ({ generateEmbedding: async () => { throw new Error('no embeddings here'); }, queueEmbedding: () => {}, storeEmbedding: async () => {}, refreshEmbedding: () => {} }));
const arms = vi.hoisted(() => [] as Array<[string, string]>);
vi.mock('../../../logger.js', async (orig) => {
  const real = await orig<typeof import('../../../logger.js')>();
  return { ...real, createLogger: (name: string) => {
    const l = real.createLogger(name);
    return { ...l, info: (msg: string, data?: { taskId?: string; why?: string }) => { if (msg === 'PM review armed') arms.push([data!.taskId!, data!.why!]); l.info(msg, data); } };
  } };
});
vi.setConfig({ testTimeout: 120_000 });

import { recordDelivery } from '../../../agent/v2/deliveries.js';
import { endTurnContext } from '../../../agent/turn-context.js';
import { liveTurn } from '../../../agent/v2/__tests__/helpers/live-turn.js';
import { askIdForMessage, claimAsk, stampClaimingTurn, openDelegationJoin } from '../../store.js';
import { insertMessage } from '../../../memory/message-store.js';
import { newestPutBack, recordPiecesShown } from '../../ask-settlement.js';
import { freshBoard, call, PM, MAIN, WORKER } from './helpers/decision-world.js';
import { doneDb } from './helpers/done-db.js';
import { pmCanRun, resetLadderWorld, pmTurn, turn, lastReport } from './helpers/ladder-world.js';

const ASK = askIdForMessage('m-ask');
const reports = (): number => (doneDb().prepare("SELECT COUNT(*) AS n FROM messages WHERE agent_id = ? AND origin_intent = 'pm_review'").get(PM) as { n: number }).n;
/** Lets the woken trigger run, then the review's debounce pass, its PM turn included. */
const debounce = async (): Promise<void> => { for (let i = 0; i < 5; i++) await Promise.resolve(); await vi.advanceTimersByTimeAsync(10_000); };
const inTurn = (): void => { liveTurn(MAIN, { turnNumber: 7, root: { kind: 'ask', id: 'm-ask', sourceMessageId: 'm-ask', conversationId: 'conv-dash' } }); };
const thread = (): string => (doneDb().prepare("SELECT a2a_thread_id AS t FROM messages WHERE agent_id = ? AND a2a_intent = 'ASSIGN' ORDER BY rowid DESC LIMIT 1").get(WORKER) as { t: string }).t;

beforeEach(() => {
  resetLadderWorld(); freshBoard(); pmCanRun(PM); pmCanRun(MAIN); arms.length = 0;
  doneDb().prepare("INSERT INTO conversations (id, agent_id, channel, counterparty_id) VALUES ('conv-dash', ?, 'dashboard', 'owner')").run(MAIN);
  insertMessage({
    id: 'm-ask', agentId: MAIN, role: 'user', content: 'Make me a beach packing list', lane: 'owner', channel: 'dashboard',
    senderId: 'owner', authorized: true, conversationId: 'conv-dash', inboundMeta: JSON.stringify({ channel: 'dashboard', relation: 'owner' }),
  } as Parameters<typeof insertMessage>[0]);
  claimAsk(ASK, MAIN);
  stampClaimingTurn(ASK, 7);
  inTurn();
  turn.during = async (agentId) => { if (agentId === PM) await pmTurn(PM, async () => {}); };
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
});
afterEach(() => { vi.useRealTimers(); turn.during = () => {}; endTurnContext(MAIN); vi.restoreAllMocks(); });

describe('a held hand-in is reviewed when its request closes', () => {
  it('held while the request is owed; the close arms the review once, and the review shows it', async () => {
    expect((await call(MAIN, 'send_to_agent', { agent: WORKER, intent: 'ASSIGN', payload: 'Write a beach packing list.' })).isError).toBe(false);
    openDelegationJoin({ parentWorkId: ASK, agentId: MAIN, replyConversationId: 'conv-dash', ttlAt: Date.now() + 3_600_000,
      threads: [{ threadId: thread(), assigneeAgent: WORKER, intent: 'ASSIGN', hopCount: 0 }] });
    endTurnContext(MAIN);
    expect((await call(WORKER, 'send_to_agent', { agent: MAIN, intent: 'COMPLETE', thread_id: thread(), payload: 'Sunscreen, towels, water.' })).isError).toBe(false);
    const job = (doneDb().prepare("SELECT id FROM work WHERE kind = 'task' AND agent_id = ? AND state = 'handed_in'").get(WORKER) as { id: string }).id;
    await debounce();
    expect(arms, 'the hand-in arms its review').toEqual([[job, 'hand-in']]);
    expect(reports(), 'held: that review has nothing to decide while the owner waits').toBe(0);
    arms.length = 0;

    inTurn();
    const putBack = newestPutBack(ASK);
    if (putBack) recordPiecesShown(ASK, MAIN, 7, putBack.id);   // the relay turn was shown the helper's answer
    expect(recordDelivery({ agentId: MAIN, tool: 'dashboard', channel: 'dashboard', outcome: 'delivered', conversationId: 'conv-dash', messageId: 'm-reply', recipientDisplay: 'the owner' }).kind).toBe('applied');
    endTurnContext(MAIN);
    await debounce();
    expect(arms, 'the close starts the review, once').toEqual([[job, 'request closed']]);
    expect(reports(), 'one review').toBe(1);
    expect(lastReport(PM)).toContain(`[${job}]`);
  });
});
