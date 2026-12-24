// A2A missed-reply: a peer's question needs a `send_to_agent` reply and the agent wrote prose instead.
// The enforcer steers once per assign id.

import { broadcast } from '../../../../gateway/ws.js';
import { repliedOnThread } from '../../../../memory/message-store.js';
import { type AgentTurnState } from '../../state.js';
import { steerFired } from '../../steer-queue.js';
import { persistEngineSteer } from '../../engine-steer.js';
import { a2aReplyEnforcer } from '../../classifiers/a2a.js';
import { continueLoop, proceed, type StepOutcome } from '../step-outcome.js';
import type { PostCallClassifyContext } from './index.js';

/** The A2A missed-reply nudge. */
export function runMissedReply(
  state: AgentTurnState,
  ctx: PostCallClassifyContext,
): StepOutcome {
  const {
    a2aReplyAssignMessageId, a2aReplyContext, agentId, result, turnNumber,
    unrepliedAssign,
  } = ctx;

  // The settled-context tripwire lives only at the end-of-turn route site; do not add a second copy here.

  const replyDecision = a2aReplyEnforcer({
    triggeredByReplyNeededIntent: a2aReplyContext !== null,
    sentToAgentThisTurn: state.sentToAgentThisTurn,
    alreadyNudgedForMissedReply:
      !!a2aReplyAssignMessageId && steerFired(state.steerQueue, 'a2a-missed-reply', a2aReplyAssignMessageId),
    // Raw text, not `persistedContent` (nulled on inter-agent turns): prose instead of a send still counts.
    agentProducedText: !!(result.content && result.content.trim().length > 0),
    intent: a2aReplyContext?.intent,
    threadShort: a2aReplyContext?.threadShort,
    fromName: a2aReplyContext?.fromName,
    // Softer nudge when the asker's store already holds a row from this agent on the thread, so a reply that
    // landed is never called "got nothing".
    priorReplyOnSameThread:
      !!unrepliedAssign && repliedOnThread(agentId, unrepliedAssign.fromId, unrepliedAssign.threadId, 0),
  });
  if (replyDecision.decision === 'nudge') {
    // Keyed on the assign id, so the next pass's enforcer finds it fired and does not ask twice.
    state = persistEngineSteer(
      state,
      {
        agentId,
        content: replyDecision.nudgeText,
        turnNumber,
        floor: 'a2a-missed-reply',
        atLoop: state.loopCount,
        key: a2aReplyAssignMessageId ?? '',
      },
      { broadcast },
    );
    return continueLoop(state);
  }

  return proceed(state);
}
