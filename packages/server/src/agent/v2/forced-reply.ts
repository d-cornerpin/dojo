import { broadcast } from '../../gateway/ws.js';
import { owedAtTurnEnd } from '../../work/ask-settlement.js';
import { DELIVERABLE_OWING_TASK_KINDS } from '../../work/deliverable-declaration.js';
import type { TurnContext } from '../turn-context.js';
import { turnDeliveredToPerson } from './answered-edge.js';
import { inboundAsksNothing } from './classifiers/inbound-routing.js';
import { personShownALineThisTurn, startLineHeard } from './person-shown-this-turn.js';
import { persistEngineSteer } from './engine-steer.js';
import { turnParkedTheJob } from './engine-exit.js';
import { advance } from './state.js';
import { userWords } from './turn-address.js';
import { channelOfConversation } from '../../memory/conversations.js';

type TurnRequest = Pick<TurnContext, 'conversationId' | 'address'>;

/** May this request end with no reply: a peer box (two boxes made to answer each other never stop), or mail (its own
 *  conversation's channel, wherever the reply may go), unless the owner's own confirmed words to the agent alone. */
export const silenceIsAnAnswer = (turn: TurnRequest, peerBox: boolean): boolean =>
  peerBox || (channelOfConversation(turn.conversationId) === 'email' && (turn.address?.isOwner !== true || turn.address.inboundContext?.chatType === 'group'));

/** A live call (voice, phone) and a request that may end with no reply are never given the must-answer call. */
export const replyCanBeRequired = (latestUserSource: string | null, inboundChannel: string | null, turn: TurnRequest, peerBox: boolean): boolean =>
  latestUserSource !== 'voice' && inboundChannel !== 'phone' && !silenceIsAnAnswer(turn, peerBox);

/** The required reply: a turn ending silent with someone owed makes one more call, steered so the model writes the answer; after a
 *  start line it is asked with that line quoted, and may choose silence. Armed spent first, so it never arms twice; it re-enters past the gates. */
export async function forcedReplyDue(
  turnCtx: TurnContext,
  p: { agentId: string; turnNumber: number; latestUserSource: string | null; counterpartyIsAgentSender: boolean },
): Promise<boolean> {
  const state = turnCtx.state!;
  if (turnCtx.forcedReplySpent || state.engineCutExit !== null || turnParkedTheJob(p.agentId)) return false;
  const told = startLineHeard(p.agentId, p.turnNumber);
  if (state.lastAssistantTextForIM || turnCtx.deferredUserReplyWithTools || (told === null && personShownALineThisTurn(p.agentId, p.turnNumber)) || turnDeliveredToPerson(p.agentId, p.turnNumber, turnCtx.root?.conversationId)) return false;
  if (!replyCanBeRequired(p.latestUserSource, state.inboundChannel, turnCtx, p.counterpartyIsAgentSender)) return false;
  const owesItsDeliverable = turnCtx.root?.kind === 'occurrence'
    && DELIVERABLE_OWING_TASK_KINDS.includes(turnCtx.servedWork?.taskKind ?? '')
    && !turnDeliveredToPerson(p.agentId, p.turnNumber, turnCtx.root?.conversationId);
  const aPersonWaits = owedAtTurnEnd(p.agentId, p.turnNumber).length > 0;
  if (!aPersonWaits && !owesItsDeliverable) return false;
  if (await inboundAsksNothing(turnCtx)) return false;
  const kind = turnCtx.servedWork?.taskKind === 'notify' ? 'message' : turnCtx.servedWork?.taskKind;
  const owed = aPersonWaits ? `${userWords(turnCtx.address)} is waiting for your answer to their message`
    : `this run is due to deliver its ${kind} and has said nothing yet`;
  turnCtx.forcedReplySpent = true;
  turnCtx.state = persistEngineSteer(advance(state, { phase: 'preCallGates' }), {
    agentId: p.agentId, turnNumber: p.turnNumber, floor: 'forced-reply', atLoop: state.loopCount,
    content: told === null ? `[Engine: ${owed}. Write it now.]`
      : `[Engine: all ${userWords(turnCtx.address)} has from you on their message is this line: "${told}" If it only says you are starting or looking, they still have nothing: `
        + 'write the answer or the result now. If it already confirms what they asked for, they need nothing more: reply [no-reply], do not confirm it again.]',
  }, { broadcast });
  turnCtx.forceReplyPending = told === null;
  if (told !== null) { turnCtx.startLineWasAnswer = 'asked'; turnCtx.deferredDeliveredByAck = false; }
  turnCtx.repeatGraceCalls = 0;
  return true;
}
