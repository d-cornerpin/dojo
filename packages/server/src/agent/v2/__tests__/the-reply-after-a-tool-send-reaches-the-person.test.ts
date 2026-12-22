// The person asks a two-part question; the agent texts part one with its own send tool and writes part two as its
// final reply. The closeout floor holds that part once, saying this turn already sent the person a message, and the
// reply written again reaches the person once, stripped of what they already have. Real imessage_send (stand-in
// `imsg`), result step, reply checks, router and sender.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../../db/connection.js', async () => (await import('./helpers/reply-sender.js')).connectionMock());
vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../../config/platform.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), isPrimaryAgent: () => true }));
vi.mock('../../../services/imessage-bridge.js', async (orig) => {
  const real = await orig<typeof import('../../../services/imessage-bridge.js')>();
  return { ...real, getIMBridgeStatus: () => ({ ...real.getIMBridgeStatus(), running: true, enabled: true, connected: true }) };
});

import '../../tools/cat/comms.js';
import { executeTool } from '../../tools/index.js';
import { toolResultOf } from '../../tool-outcome.js';
import { turnContext } from '../../turn-context.js';
import { initState, advance, type AgentTurnState } from '../state.js';
import { recordToolResultEffects } from '../steps/execute/post-result.js';
import { routeTerminalReply } from '../steps/finalize/route-reply.js';
import { deliverDueReplies } from '../channel-sender.js';
import { endTurn, steered } from '../steps/post-call-classify/__tests__/post-call-kit.js';
import { testDb, AGENT, PERSON, OTHER, setApproved } from './helpers/reply-sender.js';
import { drainTurnLinkArtifacts } from '../../pending-attachments.js';
import { imsgToolWorld, imsgCalls, requestByIMessage, imessageSend } from './helpers/imsg-tool-send.js';

imsgToolWorld();

const PART1 = 'Paris is the capital.';
const PART2 = 'The Eiffel Tower was built for the 1889 World Fair.';
const counterparty = { kind: 'user', name: 'a person', relation: 'known_contact', channel: 'imessage', senderId: PERSON, threadId: null, senderIsAgent: false };
const address = { kind: 'person', isOwner: false, boundChannel: 'imessage', autoRoutes: true, deliveryChannel: 'imessage', routed: true, inboundChannel: 'imessage', senderId: PERSON };

const sentTexts = (): string[] => imsgCalls().filter((c) => c.includes('--text'));

/** Part one goes out with a real `imessage_send`; the live turn state carries the send. */
async function textedPartOne() {
  requestByIMessage();
  const tc = { id: 'call-im', name: 'imessage_send', arguments: { recipient: PERSON, message: PART1 } };
  const result = toolResultOf(await imessageSend(tc.arguments));
  const start = advance(initState({ agentId: AGENT, turnNumber: 7 } as never), {
    inboundChannel: 'imessage', inboundContext: { chatType: 'dm', recipientAddress: PERSON },
  } as never);
  const ctx = { agentId: AGENT, turnNumber: 7, db: testDb(), counterparty, persistRoutingMarker: () => {} };
  const turn = (await recordToolResultEffects(start, tc, result, ctx as never)).state;
  return { turn, result, ctx, turnCtx: { address, root: turnContext(AGENT)!.root, replyFiles: [] } };
}

const over = () => ({ agentId: AGENT, turnNumber: 7, db: testDb(), counterparty });

/** Route the final reply as the end of the turn would, then send what was queued. */
async function routeAndSend(state: AgentTurnState, ctx: Record<string, unknown>, turnCtx: Record<string, unknown>, text: string) {
  await routeTerminalReply(advance(state, { lastAssistantTextForIM: text }), { ...ctx, turnCtx, chosenConvKey: 'c', settledContextWakeTurn: false, isEngineTurn: false } as never);
  await deliverDueReplies(Date.now() + 60_000);
}

describe('the reply after a tool send reaches the person', () => {
  it('part two is held once by the closeout floor, and the reply written again is texted once', async () => {
    const { turn, result, ctx, turnCtx } = await textedPartOne();
    const held = await endTurn(PART2, [{ ...result }], undefined, turnCtx, over(), turn);
    expect(steered(held)).toContain('redundant-closeout');
    expect(held.directive).toBe('continue');
    const again = await endTurn(PART2, [{ ...result }], undefined, turnCtx, over(), held.state);
    // The held reply is not held a second time: the turn ends on it as on any unwritten-again closing reply.
    expect(again.directive === 'exit' && again.reason).toBe('no-tool-calls-turn-is-done');
    expect(steered(again)).toEqual(['redundant-closeout']);
    await routeAndSend(again.state, ctx, turnCtx, PART2);
    expect(sentTexts()).toHaveLength(2);
    expect(sentTexts().filter((c) => c.includes('Eiffel'))).toHaveLength(1);
  });

  it('the reply written again opens with the words already texted: only what follows them is sent', async () => {
    const { turn, result, ctx, turnCtx } = await textedPartOne();
    const held = await endTurn(PART2, [{ ...result }], undefined, turnCtx, over(), turn);
    expect(steered(held)).toContain('redundant-closeout');
    const rewrite = `${PART1} ${PART2}`;
    const again = await endTurn(rewrite, [{ ...result }], undefined, turnCtx, over(), held.state);
    await routeAndSend(again.state, ctx, turnCtx, rewrite);
    const second = sentTexts().filter((c) => c.includes('Eiffel'));
    expect(second).toHaveLength(1);
    expect(second[0]).not.toContain('Paris');
    expect(sentTexts().filter((c) => c.includes('Paris is the capital'))).toHaveLength(1);
  });

  it('after the hold the agent writes nothing more: only the first text went', async () => {
    const { turn, result, ctx, turnCtx } = await textedPartOne();
    const held = await endTurn(PART2, [{ ...result }], undefined, turnCtx, over(), turn);
    expect(steered(held)).toContain('redundant-closeout');
    const silent = await endTurn('[no-reply]', [{ ...result }], undefined, turnCtx, over(), held.state);
    await routeTerminalReply(silent.state, { ...ctx, turnCtx, chosenConvKey: 'c', settledContextWakeTurn: false, isEngineTurn: false } as never);
    await deliverDueReplies(Date.now() + 60_000);
    expect(sentTexts()).toHaveLength(1);
  });

  it('the line that rode the send is held, and a later [no-reply] sends nothing', async () => {
    const { turn, result, ctx } = await textedPartOne();
    const WORKING = 'Looking both parts up for you now.';
    const turnCtx: Record<string, unknown> = {
      agentId: AGENT, kind: 'user', convKey: 'ck-1', conversationId: 'conv-1',
      address, root: turnContext(AGENT)!.root, replyFiles: [],
    };
    const triggerRow = { rowid: 1, id: 'm-im', content: 'what are the two facts?' } as never;
    const sendTc = { id: 'call-im', name: 'imessage_send', arguments: { recipient: PERSON, message: PART1 } };
    const first = await endTurn(WORKING, [{ ...result }], undefined, {}, {
      ...over(), turnCtx, triggerRow,
      result: { content: WORKING, toolCalls: [sendTc], inputTokens: 10, outputTokens: 5, stopReason: 'tool_use' },
    }, turn);
    expect(turnCtx.deferredUserReplyWithTools).toBe(WORKING);
    const held = await endTurn(PART2, [{ ...result }], undefined, {}, { ...over(), turnCtx, triggerRow }, first.state);
    expect(steered(held)).toContain('redundant-closeout');
    expect(turnCtx.deferredUserReplyWithTools).toBeNull();
    const silent = await endTurn('[no-reply]', [{ ...result }], undefined, {}, { ...over(), turnCtx, triggerRow }, held.state);
    await routeTerminalReply(silent.state, { ...ctx, turnCtx, chosenConvKey: 'c', settledContextWakeTurn: false, isEngineTurn: false } as never);
    await deliverDueReplies(Date.now() + 60_000);
    expect(sentTexts()).toHaveLength(1);
  });

  it('the picture sent with the tool is not surfaced a second time by [no-reply]', async () => {
    requestByIMessage();
    const pic = path.join(fs.mkdtempSync(path.join(process.env.DOJO_TEST_HOME_ROOT || os.tmpdir(), 'shown-')), 'map.png');
    fs.writeFileSync(pic, 'PNGDATA');
    await executeTool(AGENT, { id: 'call-show', name: 'show_to_user', arguments: { file_paths: [pic] } });
    const args = { recipient: PERSON, message: PART1, attachments: [pic] };
    const result = toolResultOf(await imessageSend(args));
    const start = advance(initState({ agentId: AGENT, turnNumber: 7 } as never), {
      inboundChannel: 'imessage', inboundContext: { chatType: 'dm', recipientAddress: PERSON },
    } as never);
    const ctx = { agentId: AGENT, turnNumber: 7, db: testDb(), counterparty, persistRoutingMarker: () => {} };
    const turn = (await recordToolResultEffects(start, { id: 'call-im', name: 'imessage_send', arguments: args }, result, ctx as never)).state;
    const turnCtx: Record<string, unknown> = {
      agentId: AGENT, kind: 'user', convKey: 'ck-1', conversationId: 'conv-1',
      address, root: turnContext(AGENT)!.root, replyFiles: [],
    };
    const silent = await endTurn('[no-reply]', [{ ...result }], undefined, {}, {
      ...over(), turnCtx, triggerRow: { rowid: 1, id: 'm-im', content: 'send me the map' } as never,
    }, turn);
    await routeTerminalReply(silent.state, { ...ctx, turnCtx, chosenConvKey: 'c', settledContextWakeTurn: false, isEngineTurn: false } as never);
    await deliverDueReplies(Date.now() + 60_000);
    expect(imsgCalls().filter((c) => c.includes('--file'))).toHaveLength(1);
  });

  it('the written file sent with the tool gets no second Download line in the closing reply', async () => {
    requestByIMessage();
    const dir = fs.mkdtempSync(path.join(process.env.DOJO_TEST_HOME_ROOT || os.tmpdir(), 'send-link-'));
    const written = path.join(dir, 'note.txt');
    await executeTool(AGENT, { id: 'call-w', name: 'file_write', arguments: { path: written, content: 'soup, bread' } });
    const args = { recipient: PERSON, message: PART1, attachments: [written] };
    const result = toolResultOf(await imessageSend(args));
    const start = advance(initState({ agentId: AGENT, turnNumber: 7 } as never), {
      inboundChannel: 'imessage', inboundContext: { chatType: 'dm', recipientAddress: PERSON },
    } as never);
    const ctx = { agentId: AGENT, turnNumber: 7, db: testDb(), counterparty, persistRoutingMarker: () => {} };
    const turn = (await recordToolResultEffects(start, { id: 'call-im', name: 'imessage_send', arguments: args }, result, ctx as never)).state;
    const turnCtx: Record<string, unknown> = {
      agentId: AGENT, kind: 'user', convKey: 'ck-1', conversationId: 'conv-1',
      address, root: turnContext(AGENT)!.root, replyFiles: [],
    };
    const held = await endTurn(PART2, [{ ...result }], undefined, {}, { ...over(), turnCtx }, turn);
    expect(steered(held)).toContain('redundant-closeout');
    const again = await endTurn(PART2, [{ ...result }], undefined, {}, { ...over(), turnCtx }, held.state);
    await routeAndSend(again.state, ctx, turnCtx, PART2);
    expect(sentTexts().filter((c) => c.includes('Eiffel'))).toHaveLength(1);
    // The whole imsg log, not one line of it: a multi-line text is logged on several lines.
    expect(imsgCalls().join('\n')).not.toContain('Download');
  });

  it('a file texted to someone else still rides the reply to the person who asked by SMS', async () => {
    requestByIMessage();
    setApproved([PERSON, OTHER]);
    // The live turn answers by SMS: the iMessage below reaches neither them nor the dashboard.
    Object.assign(turnContext(AGENT)!, { address: { ...address, boundChannel: 'sms', deliveryChannel: 'sms', inboundChannel: 'sms' } });
    const dir = fs.mkdtempSync(path.join(process.env.DOJO_TEST_HOME_ROOT || os.tmpdir(), 'sms-send-link-'));
    const written = path.join(dir, 'note.txt');
    await executeTool(AGENT, { id: 'call-w', name: 'file_write', arguments: { path: written, content: 'soup, bread' } });
    const args = { recipient: OTHER, message: PART1, attachments: [written] };
    const result = toolResultOf(await imessageSend(args));
    const start = advance(initState({ agentId: AGENT, turnNumber: 7 } as never), {
      inboundChannel: 'sms', inboundContext: { smsFromNumber: PERSON },
    } as never);
    const ctx = { agentId: AGENT, turnNumber: 7, db: testDb(), counterparty: { ...counterparty, channel: 'sms' }, persistRoutingMarker: () => {} };
    await recordToolResultEffects(start, { id: 'call-im', name: 'imessage_send', arguments: args }, result, ctx as never);
    // The person who asked never got this file, so the turn's drain must still hold it for them.
    expect(drainTurnLinkArtifacts(AGENT, 7).map((l) => l.path)).toEqual([written]);
  });
});
