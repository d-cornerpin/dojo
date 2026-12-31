// The empty-response ladder: a grind rung for a response cut off at the output cap, then a silent retry, then
// for a person waiting the turn ends into the required reply, and otherwise a nudge and a give-up. Work done with
// nobody waiting is a clean exit, not a failure.

import { broadcast } from '../../../../gateway/ws.js';
import { createLogger } from '../../../../logger.js';
import { contractForConfiguredModel } from '../../../model.js';
import { advance, type AgentTurnState } from '../../state.js';
import { opensWrittenCall } from '../../../text-tool-fallback.js';
import { persistEngineSteer } from '../../engine-steer.js';
import { clearSteerQueueFor, steerFired, type SteerFloorId } from '../../steer-queue.js';
import { outputTruncationClassifier } from '../../classifiers/output.js';
import { continueLoop, proceed, requestExit, type StepOutcome } from '../step-outcome.js';
import type { PostCallClassifyContext } from './index.js';
import { silenceIsAnAnswer, silenceIsAsked } from '../../forced-reply.js';
import { messageKeptWords } from '../../error-format.js';
import { fileHandoverWords } from '../../turn-address.js';
import { wordsToStore } from '../../reply-words.js';
import { saveReceivedAttachment } from '../../../../services/safe-attachment-name.js';

const logger = createLogger('v2-loop');

/** The only steer entries the ladder's give-up rungs may abandon: they speak about this model call
 *  producing nothing usable, and must not abandon other floors' undelivered steers. */
const EMPTY_LADDER_FAMILY: readonly SteerFloorId[] = ['output-grind', 'empty-response'];

/** Where a text may be continued: after a line break or a finished sentence (a list number is neither). */
const FINISHED = /\n|(?<!\d)[.!?]["'”’)\]*_]*(?=\s)|[。！？]/g;

/** The cut words, to their last finished sentence or line, as a new file in the agent's folder;
 *  null when it could not be written. A file_append starts a new line, so a half word is never kept. */
function saveCutWords(agentId: string, words: string): { path: string; saved: string } | null {
  const last = [...words.matchAll(FINISHED)].at(-1);
  const saved = last ? words.slice(0, last.index + last[0].length) : words;
  try {
    return { path: saveReceivedAttachment(agentId, 'cut-reply.md', Buffer.from(saved)).outPath, saved };
  } catch (err) {
    logger.warn('v2: the cut reply was not saved', { error: err instanceof Error ? err.message : String(err) }, agentId);
    return null;
  }
}

/** The empty-response ladder. `proceed` means the response was not empty. */
export function runEmptyResponse(state: AgentTurnState, ctx: PostCallClassifyContext): StepOutcome {
  const { agentId, turnNumber, result, reArmIfStrandedNoAnswer } = ctx;

  // Grind rung: the provider reports the response hit the model's own output cap (a fact, not a
  // threshold). It runs before the empty ladder, which would misname a grind and retry it silently and
  // never sees a grind that wrote a fragment. Steered once, by the queue's per-floor latch.
  const grindTrunc = outputTruncationClassifier({
    stopReason: result.stopReason,
    contentLength: result.content?.length ?? 0,
    currentBudget: result.outputRoom?.sent ?? 0,
    ceiling: result.outputRoom?.ceiling,
    alreadyEscalated: state.outputTokensEscalated > 0,
  });
  // Any cut response takes this rung, tool call or not: it returns before the row persists or any call runs.
  if (grindTrunc.truncated) {
    // The engine saves cut words itself: the model is never shown them again.
    const words = result.content ? wordsToStore(agentId, result.content) : null;
    // A call cut while being written as text is no report: nothing of it is saved.
    const cutCall = result.toolCalls.length > 0 || opensWrittenCall(result.content ?? '');
    const draft = words && !cutCall ? saveCutWords(agentId, words) : null;
    if (!steerFired(state.steerQueue, 'output-grind')) {
      // The first grind also gets real extra room: `call-llm/model-call.ts` reads the ask and
      // `resolveOutputBudget` sizes it against the model and the window.
      if (grindTrunc.escalateTo !== null) {
        state = advance(state, { outputTokensEscalated: grindTrunc.escalateTo });
      }
      logger.warn('v2: the model spent its whole output budget (cut off): steering, not re-running', {
        loopCount: state.loopCount, stopReason: result.stopReason,
        contentChars: result.content?.length ?? 0, cutToolCalls: result.toolCalls.length,
      }, agentId);
      state = persistEngineSteer(state, {
        agentId, turnNumber, floor: 'output-grind', atLoop: state.loopCount,
        content: cutCall
          ? '[System: Your last response was CUT OFF by the output limit, so its tool call did NOT run and nothing was sent. Do not shorten the work. '
            + 'Build it in a file one part per step (file_write the first part, file_append each next part), then reply in a few lines and '
            + fileHandoverWords(ctx.turnCtx.address).trimEnd() + ']'
          : words ? '[System: Your last reply was CUT OFF by the output limit; what you wrote so far did not reach anyone. '   // a cut with content
            + (draft ? `It is saved in ${draft.path} and stops after: "${draft.saved.trimEnd().slice(-200)}". Do not write it again: file_append only the rest to that file, a part at a time, `
              : 'Put it in a file: file_write the first part, file_append each next part, ')
            + 'then reply in a few lines and ' + fileHandoverWords(ctx.turnCtx.address).trimEnd() + ']'
          : '[System: Your last response used your ENTIRE output budget thinking and produced no tool call and no answer, so none of it reached anyone. '
            + 'Do not plan further. Take the single next concrete step now: make ONE tool call, or give the short answer you already have. Keep it brief.]',
      }, { broadcast });
      return continueLoop(state);
    }
    // A second grind after the steer: the person is told, a claimed engine event is put back, and the turn
    // exits with the reason; the required reply may still follow.
    logger.warn('v2: the output budget was spent grinding a SECOND time after the steer: giving up on this turn', {
      loopCount: state.loopCount, stopReason: result.stopReason,
    }, agentId);
    state = advance(state, { steerQueue: clearSteerQueueFor(state.steerQueue, EMPTY_LADDER_FAMILY) });
    broadcast({
      type: 'chat:error', cardClass: 'informational',
      agentId,
      error: `${words ? 'Agent ran out of room twice without finishing its answer.' : 'Agent kept thinking until it ran out of room, twice, without answering.'}${draft ? ` What it wrote last is saved in ${draft.path}.` : ''}`,
      code: 'MODEL_FAILED',
      severity: 'warning',
      retryable: true,
    });
    reArmIfStrandedNoAnswer();
    return requestExit(state, 'output-grind-gave-up');
  }

  if (result.toolCalls.length === 0 && (!result.content || result.content.trim().length === 0)) {
    // After its one silent retry, silence sends a held reply that stands (`terminal-text.ts`).
    if (state.replyHeld === 'stands' && ctx.turnCtx.deferredUserReplyWithTools && (state.retriedEmptyResponse || ctx.turnCtx.forcedReplySpent || ctx.counterpartyIsAgentSender)) return proceed(state);
    // The required reply came back empty: no retry, the turn ends and finalize holds the request.
    if (ctx.turnCtx.forcedReplySpent) return requestExit(state, 'forced-reply-empty');
    // Who is waiting, read once for the whole ladder and for every model, not only reasoning ones.
    const contract = contractForConfiguredModel(ctx.configuredModelId);
    const startAckOwed = ctx.turnCtx.startAckSteerRequested && !ctx.turnCtx.engineStartAckDeliveredThisTurn;
    const owesAPerson =
      !ctx.isA2ATurn && !ctx.isEngineTurn && !ctx.counterpartyIsAgentSender
      && (startAckOwed || ctx.hasUnansweredUser || !!ctx.triggerRow);

    if (state.toolCallsExecutedThisTurn > 0) {
      // A thinking model that owed a person a reply may have answered in its reasoning channel instead;
      // that spends the ladder's one silent retry (the same `retriedEmptyResponse` latch).
      const reasoningBody = (result.reasoningContent ?? '').trim();

      if (
        contract.answersInReasoning
        && owesAPerson
        && !silenceIsAnAnswer(ctx.turnCtx, ctx.counterpartyIsAgentSender)
        && reasoningBody.length > 0
        && !state.retriedEmptyResponse
        && contract.emptyRetryBudget > 0
      ) {
        logger.warn('v2: answer-in-wrong-channel: this turn owed a person a reply, returned no visible content, and left a substantive body in the reasoning channel; spending the ladder\'s silent retry', {
          reason: 'answer-in-wrong-channel',
          loopCount: state.loopCount, stopReason: result.stopReason,
          reasoningChars: reasoningBody.length,
          owedVia: startAckOwed ? 'start-ack' : (ctx.hasUnansweredUser ? 'unanswered-user' : 'trigger-row'),
          contract: contract.id, emptyRetryBudget: contract.emptyRetryBudget,
        }, agentId);
        state = advance(state, { retriedEmptyResponse: true });
        return continueLoop(state);
      }
      // Work done with nobody waiting is a clean exit; an owed person falls into the ladder below.
      if (!owesAPerson) return requestExit(state, 'empty-response-after-tools');
    }
    // Silence where it is an allowed answer (another Dojo box, mail) ends the turn: no retry, no nudge; finalize settles it.
    if (silenceIsAnAnswer(ctx.turnCtx, ctx.counterpartyIsAgentSender)) return requestExit(state, 'empty-response-silence-allowed');
    // Silent retry first, since many empties are transient; a contract `emptyRetryBudget` of 0 forbids it.
    if (!state.retriedEmptyResponse && contract.emptyRetryBudget > 0) {
      logger.warn('v2: model returned empty response, retrying silently', {
        loopCount: state.loopCount, stopReason: result.stopReason,
      }, agentId);
      state = advance(state, { retriedEmptyResponse: true });
      return continueLoop(state);
    }
    // The nudge asks for a reply to someone: an engine or notification turn addresses nobody and ends instead.
    const to = ctx.turnCtx.address;
    if (!to || to.kind === 'engine' || to.kind === 'notification') return requestExit(state, 'empty-response-no-person');
    // A person still owed: the loop's exit asks the agent, where it can.
    if (owesAPerson && silenceIsAsked(ctx.turnCtx, ctx, ctx.inboundChannel)) return requestExit(state, 'empty-response-owed');
    // Then one explicit nudge, as a steer.
    if (!steerFired(state.steerQueue, 'empty-response')) {
      logger.warn('v2: model returned empty after silent retry, nudging', {
        loopCount: state.loopCount, stopReason: result.stopReason,
      }, agentId);
      state = persistEngineSteer(state, {
        agentId, turnNumber, floor: 'empty-response', atLoop: state.loopCount,
        content: `[System: You returned an empty response. Please respond to ${to.name}'s last message or call a tool to continue your task. If you are finished, say so clearly.]`,
      }, { broadcast });
      return continueLoop(state);
    }
    logger.warn('v2: model returned empty after nudge, breaking', {
      loopCount: state.loopCount, stopReason: result.stopReason,
    }, agentId);
    // Abandon only this ladder's own steers (recorded); other floors' steers stay queued.
    state = advance(state, { steerQueue: clearSteerQueueFor(state.steerQueue, EMPTY_LADDER_FAMILY) });
    broadcast({
      type: 'chat:error', cardClass: 'informational',
      agentId,
      error: `Agent gave an empty reply.${ctx.hasUnansweredUser ? ` ${messageKeptWords('next-message')}` : ''}`,
      code: 'MODEL_FAILED',
      severity: 'warning',
      retryable: true,
    });
    // Puts a claimed engine event back on a clean retry; a person's message is not served again by itself.
    reArmIfStrandedNoAnswer();
    return requestExit(state, 'empty-response-gave-up');
  }

  return proceed(state);
}
