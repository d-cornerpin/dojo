// The person asks two things at once; the model answers the first one as plain text beside its tool call. That text
// stays a working note, because nothing here can tell an answer from "let me look", so it reached nobody: the model
// read its own words back on the next call, took them as said, and closed with the second part alone. The engine now
// tells the model those words were never sent, and the model decides what to do about it. The note, its prefix and
// its frame are unchanged, and the engine sends nothing by itself. Real imessage_send (stand-in `imsg`), result step,
// reply checks, router and sender.
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../../db/connection.js', async () => (await import('./helpers/reply-sender.js')).connectionMock());
vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../../config/platform.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), isPrimaryAgent: () => true }));
vi.mock('../../../services/imessage-bridge.js', async (orig) => {
  const real = await orig<typeof import('../../../services/imessage-bridge.js')>();
  return { ...real, getIMBridgeStatus: () => ({ ...real.getIMBridgeStatus(), running: true, enabled: true, connected: true }) };
});

import { WORKING_NOTE_PREFIX } from '@dojo/shared';
import '../../tools/cat/comms.js';
import { toolResultOf } from '../../tool-outcome.js';
import { turnContext } from '../../turn-context.js';
import { initState, advance, type AgentTurnState } from '../state.js';
import { recordToolResultEffects } from '../steps/execute/post-result.js';
import { routeTerminalReply } from '../steps/finalize/route-reply.js';
import { deliverDueReplies } from '../channel-sender.js';
import { endTurn, steered } from '../steps/post-call-classify/__tests__/post-call-kit.js';
import { testDb, AGENT, PERSON } from './helpers/reply-sender.js';
import { imsgToolWorld, imsgCalls, requestByIMessage, imessageSend } from './helpers/imsg-tool-send.js';

imsgToolWorld();

const EARLY = 'Paris.';
const REST = 'You have 12 files in that folder.';
const BOTH = `${EARLY} ${REST}`;
const counterparty = { kind: 'user', name: 'a person', relation: 'known_contact', channel: 'imessage', senderId: PERSON, threadId: null, senderIsAgent: false };
const dashboardCounterparty = { ...counterparty, channel: 'dashboard' };
const address = { kind: 'person', name: 'a person', isOwner: false, boundChannel: 'imessage', autoRoutes: true, deliveryChannel: 'imessage', routed: true, inboundChannel: 'imessage', senderId: PERSON };
const triggerRow = { rowid: 1, id: 'm-im', content: 'tell me the capital of France right away, then count my files' } as never;
/** Only ever a shape here: a tool-call pass is classified, its calls are never run by `endTurn`. */
const countTc = { id: 'call-count', name: 'bash', arguments: { command: 'ls -1 | wc -l' } };
const readTc = { id: 'call-read', name: 'bash', arguments: { command: 'ls -1' } };

const sentTexts = (): string[] => imsgCalls().filter((c) => c.includes('--text'));
const systemRows = (): string[] => testDb().prepare("SELECT content FROM messages WHERE role = 'system' ORDER BY rowid")
  .all().map((r) => (r as { content: string }).content);
/** The steer a floor left, or null when it never fired. */
const steerOf = (state: AgentTurnState, floor: string): string | null =>
  state.steerQueue.fired.find((e) => e.floor === floor)?.content ?? null;

const over = () => ({ agentId: AGENT, turnNumber: 7, db: testDb(), counterparty });
const startState = (channel = 'imessage'): AgentTurnState => advance(initState({ agentId: AGENT, turnNumber: 7 } as never), {
  inboundChannel: channel, inboundContext: channel === 'imessage' ? { chatType: 'dm', recipientAddress: PERSON } : null,
} as never);
const newTurnCtx = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  agentId: AGENT, kind: 'user', convKey: 'ck-1', conversationId: 'conv-1',
  address, root: turnContext(AGENT)!.root, replyFiles: [], ...extra,
});

/** A pass that writes `text` and calls a tool: the turn's state carries in and out. */
const toolPass = (
  text: string, tc: object, state: AgentTurnState, turnCtx: Record<string, unknown>, extra: Record<string, unknown> = {},
) => endTurn(text, [], undefined, {}, {
  ...over(), turnCtx, triggerRow, ...extra,
  result: { content: text, toolCalls: [tc], inputTokens: 10, outputTokens: 5, stopReason: 'tool_use' },
}, state);

/** The agent's own `imessage_send` of `text`, recorded on the turn state it rides. */
async function agentSent(text: string, state: AgentTurnState) {
  const tc = { id: 'call-im', name: 'imessage_send', arguments: { recipient: PERSON, message: text } };
  const result = toolResultOf(await imessageSend(tc.arguments));
  const ctx = { agentId: AGENT, turnNumber: 7, db: testDb(), counterparty, persistRoutingMarker: () => {} };
  const sent = (await recordToolResultEffects(state, tc, result, ctx as never)).state;
  return { sent, result, ctx };
}

/** Route the final reply as the end of the turn would, then send what was queued. */
async function routeAndSend(state: AgentTurnState, turnCtx: Record<string, unknown>, text: string, cp = counterparty) {
  await routeTerminalReply(advance(state, { lastAssistantTextForIM: text }), {
    agentId: AGENT, turnNumber: 7, db: testDb(), counterparty: cp, turnCtx,
    chosenConvKey: 'c', settledContextWakeTurn: false, isEngineTurn: false, persistRoutingMarker: () => {},
  } as never);
  await deliverDueReplies(Date.now() + 60_000);
}

describe('an answer written beside a tool call is told as not sent', () => {
  it('the early answer is told as a note that never went, and the final reply holding both parts is texted once', async () => {
    requestByIMessage();
    const turnCtx = newTurnCtx();
    const first = await toolPass(EARLY, countTc, startState(), turnCtx);
    const steer = steerOf(first.state, 'words-not-sent');
    expect(steer).not.toBeNull();
    expect(steer).toContain(EARLY);
    // The fact is told; the engine sends nothing of its own.
    expect(sentTexts()).toEqual([]);
    const done = await endTurn(BOTH, [], undefined, {}, { ...over(), turnCtx, triggerRow }, first.state);
    expect(steered(done)).not.toContain('redundant-closeout');
    await routeAndSend(done.state, turnCtx, BOTH);
    expect(sentTexts()).toHaveLength(1);
    expect(sentTexts()[0]).toContain('Paris');
    expect(sentTexts()[0]).toContain('12 files');
  });

  it('a later line beside another tool call is not told a second time, and the person gets only the final reply', async () => {
    requestByIMessage();
    const turnCtx = newTurnCtx();
    const first = await toolPass('Let me count them.', countTc, startState(), turnCtx);
    expect(steerOf(first.state, 'words-not-sent')).not.toBeNull();
    const second = await toolPass('Now the capital.', readTc, first.state, turnCtx);
    expect(second.state.steerQueue.fired.filter((e) => e.floor === 'words-not-sent')).toHaveLength(1);
    const done = await endTurn(BOTH, [], undefined, {}, { ...over(), turnCtx, triggerRow }, second.state);
    await routeAndSend(done.state, turnCtx, BOTH);
    expect(sentTexts()).toHaveLength(1);
    expect(imsgCalls().join('\n')).not.toContain('Let me count them');
    expect(imsgCalls().join('\n')).not.toContain('Now the capital');
  });

  it('answer words the agent already sent with its own tool are not told again', async () => {
    requestByIMessage();
    const turnCtx = newTurnCtx();
    const { sent } = await agentSent(EARLY, startState());
    const first = await toolPass(EARLY, countTc, sent, turnCtx);
    expect(steerOf(first.state, 'words-not-sent')).toBeNull();
  });

  it('told, the agent sends the early answer itself, and the final reply repeating it is held once', async () => {
    requestByIMessage();
    const turnCtx = newTurnCtx();
    const first = await toolPass(EARLY, countTc, startState(), turnCtx);
    expect(steerOf(first.state, 'words-not-sent')).toContain(EARLY);
    const { sent, result } = await agentSent(EARLY, first.state);
    const held = await endTurn(BOTH, [{ ...result }], undefined, {}, { ...over(), turnCtx, triggerRow }, sent);
    expect(steered(held)).toContain('redundant-closeout');
    const again = await endTurn(BOTH, [{ ...result }], undefined, {}, { ...over(), turnCtx, triggerRow }, held.state);
    expect(again.state.steerQueue.fired.filter((e) => e.floor === 'redundant-closeout')).toHaveLength(1);
    await routeAndSend(again.state, turnCtx, BOTH);
    expect(sentTexts().filter((c) => c.includes('Paris'))).toHaveLength(1);
    const rest = sentTexts().filter((c) => c.includes('12 files'));
    expect(rest).toHaveLength(1);
    expect(rest[0]).not.toContain('Paris');
  });

  it('on the dashboard chat, where the person reads the note, nothing is queued', async () => {
    const turnCtx = newTurnCtx({
      conversationId: 'conv-dash',
      root: { kind: 'ask', id: 'm-dash', sourceMessageId: 'm-dash', conversationId: 'conv-dash' },
    });
    const first = await toolPass(EARLY, countTc, startState('dashboard'), turnCtx, { counterparty: dashboardCounterparty });
    expect(steerOf(first.state, 'words-not-sent')).toBeNull();
    // The person watching the dashboard already sees these words: the note there is not an internal one.
    expect(systemRows().some((c) => c.startsWith(WORKING_NOTE_PREFIX) && c.includes(EARLY))).toBe(true);
  });
});
