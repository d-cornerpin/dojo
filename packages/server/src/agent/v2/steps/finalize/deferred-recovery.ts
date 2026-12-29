// Deferred-reply recovery: a waiting human whose only reply text rode with a tool call (so it was
// not shown mid-turn) gets that text delivered here instead of silence.

import { v4 as uuidv4 } from 'uuid';
import { stripMoodMarker } from '@dojo/shared';
import { createLogger } from '../../../../logger.js';
import { insertMessageIfAbsent, retireById } from '../../../../memory/message-store.js';
import { advance, type AgentTurnState } from '../../state.js';
import { turnParkedTheJob } from '../../engine-exit.js';
import { turnDeliveredToPerson } from '../../answered-edge.js';
import type { FinalizeContext } from './index.js';

const logger = createLogger('v2-loop');

/** Returns the advanced state; a whole-state `advance`, so `validate()` still runs. */
export function recoverDeferredReply(state: AgentTurnState, ctx: FinalizeContext): AgentTurnState {
  const { agentId, turnNumber, turnCtx, broadcast, noteTerminalAnswer } = ctx;

  // Runs only when no tool-less reply landed (lastAssistantTextForIM unset), so never a double reply.
  // Skipped when the turn parked the job: the work goes on, its continuation gives the real answer,
  // and the held-back line stays a working note.
  const continuing = turnParkedTheJob(agentId);
  if (turnCtx.deferredUserReplyWithTools && !state.lastAssistantTextForIM && continuing) {
    logger.info('v2 deferred-reply recovery skipped: the engine is continuing this work; the held-back line stays a working note', {
      agentId, turnNumber,
    }, agentId);
  }
  if (turnCtx.deferredUserReplyWithTools && !state.lastAssistantTextForIM && !continuing
    && (state.replyHeld === 'stands' || !turnDeliveredToPerson(agentId, turnNumber, turnCtx.root?.conversationId ?? null))) {
    const recoveredId = uuidv4();
    try {
      insertMessageIfAbsent({
        id: recoveredId, agentId, role: 'assistant',
        content: turnCtx.deferredUserReplyWithTools, turnNumber,
      });
      // Retire the working note the seam recorded, by id, never by text.
      if (turnCtx.deferredNoteId) { try { retireById(turnCtx.deferredNoteId); } catch { /* answer already stored */ } }
      broadcast({
        type: 'chat:message',
        agentId,
        message: {
          id: recoveredId, agentId, role: 'assistant' as const, content: turnCtx.deferredUserReplyWithTools,
          tokenCount: null, modelId: null, cost: null, latencyMs: null, createdAt: new Date().toISOString(),
        },
      });
      state = advance(state, { lastAssistantTextForIM: stripMoodMarker(turnCtx.deferredUserReplyWithTools) });
      noteTerminalAnswer(recoveredId, 'recovered reply delivered');
      logger.info('v2 deferred-reply recovery: delivered deferred text-with-tools reply (turn ended with no tool-less reply)', {
        agentId, turnNumber,
      }, agentId);
    } catch (err) {
      logger.warn('v2 deferred-reply recovery failed', { agentId, error: err instanceof Error ? err.message : String(err) }, agentId);
    }
  }

  return state;
}
