import { FROM_MAC, macRequests, openRequest } from '../browser/handoff.js';
import { broadcast } from '../../gateway/ws.js';
import { owedAtTurnEnd } from '../../work/ask-settlement.js';
import { DELIVERABLE_OWING_TASK_KINDS } from '../../work/deliverable-declaration.js';
import type { TurnContext } from '../turn-context.js';
import { turnDeliveredToPerson } from './answered-edge.js';
import { inboundAsksNothing } from './classifiers/inbound-routing.js';
import { quoteOf } from './steps/post-call-classify/closeout-floors.js';
import { answerHeardSince, heardBeside, personShownALineThisTurn, startLineHeard } from './person-shown-this-turn.js';
import { persistEngineSteer } from './engine-steer.js';
import { mayHold } from './steer-queue.js';
import { turnParkedTheJob } from './engine-exit.js';
import { advance } from './state.js';
import { userWords } from './turn-address.js';
import { channelOfConversation } from '../../memory/conversations.js';
import { runHasCall } from '../../work/occurrences.js';

type TurnRequest = Pick<TurnContext, 'conversationId' | 'address'> & Partial<Pick<TurnContext, 'state'>>;

/** May this request end with no reply: a peer box (two boxes made to answer each other never stop), or mail (its own
 *  conversation's channel, wherever the reply may go), unless the owner's own confirmed words to the agent alone
 *  or a reply was written and held. */
export const silenceIsAnAnswer = (turn: TurnRequest, peerBox: boolean): boolean =>
  peerBox || (!turn.state?.replyHeld && channelOfConversation(turn.conversationId) === 'email' && (turn.address?.isOwner !== true || turn.address.inboundContext?.chatType === 'group'));

/** The person hears this turn's words as they are written. */
export const onLiveCall = (latestUserSource: string | null, inboundChannel: string | null): boolean => latestUserSource === 'voice' || inboundChannel === 'phone';

interface AskAt { agentId: string; turnNumber: number; latestUserSource: string | null; counterpartyIsAgentSender: boolean }

/** The line that is all the person has: the start line, else the answer they were given since they wrote, unless an event
 *  or another agent started this turn, words of it still wait to go or its silence needs no question. Null: none, or a reply is held. */
function lineAlone(turnCtx: TurnContext, p: AskAt): string | null {
  if (turnCtx.state?.replyHeld) return null;
  const start = startLineHeard(p.agentId, p.turnNumber);
  if (start !== null || turnCtx.triggerMessageId || turnCtx.deferredUserReplyWithTools || silenceIsAnAnswer(turnCtx, p.counterpartyIsAgentSender)) return start;
  const answer = answerHeardSince(p.agentId, turnCtx.root);
  return answer && quoteOf(answer);
}

/** Does a silent end get its one question: the required reply (never on a live call, nor where silence is an answer), or
 *  whether a start line, an answer given since they wrote, or on a phone call the words spoken beside a tool call, said it all. */
export const silenceIsAsked = (turnCtx: TurnContext, p: AskAt, inboundChannel: string | null): boolean =>
  (!onLiveCall(p.latestUserSource, inboundChannel) && !silenceIsAnAnswer(turnCtx, p.counterpartyIsAgentSender)) || lineAlone(turnCtx, p) !== null
    || (turnCtx.phoneStreamFlushedAny && !!turnCtx.deferredUserReplyWithTools && !turnCtx.state?.replyHeld);

/** The required reply: a turn ending silent with someone owed makes one more call, steered so the model writes the answer; after a
 *  start line, or an answer given since the message was written, it is asked with those words quoted, and may choose silence. Armed spent first, so it never arms twice; it re-enters past the gates. */
export async function forcedReplyDue(
  turnCtx: TurnContext,
  p: AskAt,
): Promise<boolean> {
  const state = turnCtx.state!;
  if (!mayHold(state.steerQueue, 'forced-reply') || state.engineCutExit !== null || turnParkedTheJob(p.agentId)) return false;
  // A line just written may still be on its way to a text channel; what a caller heard is known at once.
  const line = lineAlone(turnCtx, p) ?? (onLiveCall(p.latestUserSource, state.inboundChannel) ? null : turnCtx.callsHeldForLine || null);
  // Words beside a call may be the answer or only a working line: the agent is asked, with all a caller heard quoted.
  const beside = state.replyHeld ? '' : await heardBeside(p.agentId, turnCtx, line);
  const told = [line, beside].filter(Boolean).join(' ') || null;
  if (state.lastAssistantTextForIM || (told === null && !turnCtx.phoneStreamFlushedAny && (turnCtx.deferredUserReplyWithTools || (!state.replyHeld && personShownALineThisTurn(p.agentId, p.turnNumber)))) || turnDeliveredToPerson(p.agentId, p.turnNumber, turnCtx.root?.conversationId)) return false;
  if ((told !== null && turnCtx.commandOut) || !silenceIsAsked(turnCtx, p, state.inboundChannel)) return false;
  const owesItsDeliverable = turnCtx.root?.kind === 'occurrence' && !runHasCall(turnCtx.root.id, 'pending')
    && DELIVERABLE_OWING_TASK_KINDS.includes(turnCtx.servedWork?.taskKind ?? '');
  const aPersonWaits = owedAtTurnEnd(p.agentId, p.turnNumber).length > 0;
  const macWaits = macRequests().some((r) => r.agentId === p.agentId && r.turn === p.turnNumber);
  const handAsked = macWaits || openRequest(p.agentId)?.turn === p.turnNumber;
  const returned=turnCtx.triggerMessageId?.startsWith('browser-return:');
  if (!aPersonWaits && !owesItsDeliverable && !handAsked && !returned) return false;
  if (!handAsked&&!returned&&!turnCtx.callsHeldForLine&&await inboundAsksNothing(turnCtx)) return false;
  const kind = turnCtx.servedWork?.taskKind === 'notify' ? 'message' : turnCtx.servedWork?.taskKind;
  const lent = macWaits || state.lastUserMessageContent?.startsWith(FROM_MAC) ? 'Mac' : 'browser';
  const owed = aPersonWaits ? `${userWords(turnCtx.address)} is waiting for your answer to their message`
    : returned ? `the owner returned the ${lent} and needs the result or the next step`
    : handAsked ? `the ${lent} waits for the owner, and nothing tells them what to do there yet`
    : `this run is due to deliver its ${kind} and has said nothing yet`;
  turnCtx.forcedReplySpent = true;
  turnCtx.state = persistEngineSteer(advance(state, { phase: 'preCallGates' }), {
    agentId: p.agentId, turnNumber: p.turnNumber, floor: 'forced-reply', atLoop: state.loopCount, key: told === null ? undefined : 'asked',
    content: told === null ? `[Engine: ${owed}. Write it now.]`
      : `[Engine: all ${userWords(turnCtx.address)} has from you since their message is this: "${told}" If it only says you are starting or looking, or leaves out what that message asks, they still have nothing: `
        + (turnCtx.callsHeldForLine && !turnCtx.toolPhaseEndedByRepeats ? 'the calls you made before it did not run, so unless it asks them something, make those calls again now, finish the work and then ' : '') + 'write the answer or the result now. If it already answers them or confirms what they asked for, they need nothing more: reply [no-reply], do not confirm it again.]',
  }, { broadcast });
  turnCtx.forceReplyPending = told === null;
  if (told !== null) { turnCtx.startLineWasAnswer = 'asked'; turnCtx.deferredDeliveredByAck = false; }
  if (turnCtx.phoneStreamFlushedAny) turnCtx.deferredUserReplyWithTools = beside || null;   // the reply, if the agent adds nothing
  turnCtx.repeatGraceCalls = 0;
  return true;
}
