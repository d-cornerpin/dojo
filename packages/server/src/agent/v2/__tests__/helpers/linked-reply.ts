// A person's text turn that runs real tools and then routes its reply through the real router and sender.
// The test file brings the reply-sender mocks, plus a primary agent and an open engine route.
import { vi } from 'vitest';
import { runMigrations } from '../../../../db/migrations.js';
import { deliverDueReplies } from '../../channel-sender.js';
import { asTurn, openTurnContext, endTurnContext } from '../../../turn-context.js';
import { routeTerminalReply } from '../../steps/finalize/route-reply.js';
import { recordToolResultEffects } from '../../steps/execute/post-result.js';
import { executeTool } from '../../../tools/index.js';
import { toolResultOf } from '../../../tool-outcome.js';
import { initState, type AgentTurnState } from '../../state.js';
import { freshReplyDb, imessage, personTurn, testDb, AGENT } from './reply-sender.js';

const root = { kind: 'ask' as const, id: 'ask-1', sourceMessageId: null, conversationId: 'conv-1' };
let calls = 0;

/** A fresh database with turn 1 open; call it before each test. */
export function freshLinkTurn(): void {
  // The clock runs on: checking a written page in a real browser waits on it.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], shouldAdvanceTime: true });
  vi.setSystemTime(new Date());
  freshReplyDb(runMigrations);
  endTurnContext(AGENT);
  Object.assign(openTurnContext(AGENT), { turnNumber: 1, root });
}

/** Runs a real tool inside the turn and answers its result text. */
export async function useTool(name: string, args: Record<string, unknown>): Promise<string> {
  const call = { id: `call-${++calls}`, name, arguments: args };
  return String(toolResultOf(await asTurn(AGENT, { turnNumber: 1, root, convKey: null }, () => executeTool(AGENT, call))).content);
}

/** The engine's record of a send tool that succeeded; nothing leaves the Mac. */
export async function sendSucceeded(name: string, args: Record<string, unknown>): Promise<void> {
  const call = { id: `call-${++calls}`, name, arguments: args };
  const ctx = { agentId: AGENT, turnNumber: 1, counterparty: { kind: 'user', channel: 'sms' }, persistRoutingMarker: () => {} };
  const result = { toolCallId: call.id, name, content: 'sent', isError: false };
  await recordToolResultEffects(initState({ agentId: AGENT, turnNumber: 1 } as never), call, result, ctx as never);
}

/** Ends the turn on `text` and answers what reached the person's phone. */
export async function textReply(text: string, relation = 'known_contact'): Promise<string> {
  const [fake, bare] = personTurn(text, { channel: 'imessage' }, 1) as unknown as [Partial<AgentTurnState>, { counterparty: object }];
  const ctx = { ...bare, counterparty: { ...bare.counterparty, relation }, broadcast: () => {} } as never;
  const state = { ...initState({ agentId: AGENT, turnNumber: 1 } as never), ...fake } as AgentTurnState;
  await asTurn(AGENT, { turnNumber: 1, root, convKey: null }, () => routeTerminalReply(state, ctx));
  endTurnContext(AGENT);
  await deliverDueReplies(Date.now());
  return imessage.sent.join('\n');
}

/** Ends a dashboard turn of the owner on `text` and answers what the engine added to the chat. */
export async function dashboardReply(text: string): Promise<string> {
  const address = { kind: 'person', isOwner: true, boundChannel: 'dashboard', autoRoutes: true, deliveryChannel: 'dashboard', inboundChannel: 'dashboard' };
  const ctx = { agentId: AGENT, turnNumber: 1, turnCtx: { address, root, replyFiles: [] }, counterparty: { kind: 'user', relation: 'owner' }, broadcast: () => {} };
  const state = { ...initState({ agentId: AGENT, turnNumber: 1 } as never), lastAssistantTextForIM: text, inboundChannel: 'dashboard' } as AgentTurnState;
  await asTurn(AGENT, { turnNumber: 1, root, convKey: null }, () => routeTerminalReply(state, ctx as never));
  return (testDb().prepare("SELECT content FROM messages WHERE agent_id = ? AND role = 'assistant'").all(AGENT) as Array<{ content: string }>)
    .map((r) => r.content).join('\n');
}
