// Decides what is persisted as the agent's text and promotes text riding a tool call when a person
// waits on it. The ack pair is written on `turnCtx`, not returned, because the timer and later gates read it.

import { v4 as uuidv4 } from 'uuid';
import { INTERNAL_WORKING_NOTE_PREFIX, NO_REPLY_TAIL_RE, WORKING_NOTE_PREFIX, isBareNoReplySentinel, stripMoodMarker } from '@dojo/shared';
import { broadcast } from '../../../../gateway/ws.js';
import { createLogger } from '../../../../logger.js';
import { insertMessageIfAbsent, START_ACK_ORIGIN_INTENT } from '../../../../memory/message-store.js';
import type { AgentTurnState } from '../../state.js';
import { isRoutedHumanCounterparty } from '../../counterparty.js';
import { persistEngineSteer } from '../../engine-steer.js';
import { steerFired } from '../../steer-queue.js';
import { wordsNotYetSent, wordsSentTo } from '../../deliveries.js';
import { userWords } from '../../turn-address.js';
import { wordsToStore } from '../../reply-words.js';
import { silenceIsAsked } from '../../forced-reply.js';
import { outputPersistenceClassifier } from '../../classifiers/output.js';
import { isRowLabelOnly } from '../../../../memory/message-stamp.js';
import { answersALiveAsk, deliverAsAnswerToLiveAsk } from './answer-to-a-live-ask.js';
import { changesSomething, effectsFor } from '../../../tools/registry.js';
import { quoteOf } from './closeout-floors.js';
import { EFFECT_FROM_ARGS } from '../../../tools/types.js';
import { DELIVERABLE_OWING_TASK_KINDS } from '../../../../work/deliverable-declaration.js';
import { proceed, type StepOutcome } from '../step-outcome.js';
import type { PostCallClassifyContext, PostCallScratch } from './index.js';

const logger = createLogger('v2-loop');

/** Decide the turn's persisted text and, when it is a start line, deliver it as one.
 *  No way out of the loop: every arm of this section proceeds. */
export async function runTerminalText(
  state: AgentTurnState,
  ctx: PostCallClassifyContext,
  sc: PostCallScratch,
): Promise<StepOutcome> {
  const {
    agentId, counterparty, deliverEngineUserAck, hasUnansweredUser, isHumanContinuation,
    messageId, noteTerminalAnswer, result, startAckRepliedNow, turnCtx, turnNumber,
  } = ctx;
  const { interAgentTurn } = sc;
  // Silence or a bare [no-reply] after a held reply that stands writes those words again: every check on a reply reads them.
  const standing = state.replyHeld === 'stands' ? { words: turnCtx.deferredUserReplyWithTools, noteId: turnCtx.deferredNoteId } : null;
  const said = standing?.words && result.toolCalls.length === 0 && (!result.content?.trim() || isBareNoReplySentinel(result.content)) ? standing.words : result.content;
  const persistenceDecision = outputPersistenceClassifier({
    responseText: said ?? null,
    toolCallsThisTurn: result.toolCalls,
    isInterAgentTrigger: interAgentTurn,
    sentToAgentThisTurn: state.sentToAgentThisTurn,
  });

  // The single birth point of the tool-less reply: cleaning here covers every downstream row and the channel copy.
  let persistedContent: string | null = said ? wordsToStore(agentId, said) : said;
  // [no-reply] chooses silence only alone and with no tool call; after words or beside a call it is no word for anyone.
  if (persistedContent && (result.toolCalls.length > 0 || !isBareNoReplySentinel(persistedContent))) {
    persistedContent = persistedContent.replace(NO_REPLY_TAIL_RE, '').trimEnd() || null;
  }
  // A final reply, or any answer to the start-line question, replaces the words that rode an earlier tool call, also when a check then holds it;
  // [no-reply] to that question keeps those a caller heard: they are the reply.
  const silent = isBareNoReplySentinel(persistedContent ?? '');
  if (persistedContent && (silent ? turnCtx.startLineWasAnswer === 'asked' && !turnCtx.phoneStreamFlushedAny : turnCtx.startLineWasAnswer === 'asked' || result.toolCalls.length === 0)) turnCtx.deferredUserReplyWithTools = null;
  if (persistedContent && turnCtx.startLineWasAnswer === 'asked') turnCtx.startLineWasAnswer = silent ? 'yes' : 'no';
  // Inter-agent turns suppress text even beside tool calls; other turns only standalone trailing text.
  if (persistenceDecision.decision === 'suppress' && (result.toolCalls.length === 0 || interAgentTurn)) {
    logger.debug('v2: suppressed trailing text', {
      agentId,
      reason: persistenceDecision.reason,
      interAgentTurn,
    }, agentId);
    persistedContent = null;
  }
  // Text riding with tool calls is narration, not the reply; it is demoted unless an arm below delivers it.
  let deliveredAsStartLine = false;
  let deliveredAsAnswerToLiveAsk = false;
  // Words beside a call that changes something may claim it worked, so `execute` says them once the results are in.
  // On a live call they were heard already.
  const waitsForProof = !turnCtx.phoneStreamFlushedAny && result.toolCalls.some((tc) => changesSomething(tc.name, tc.arguments));
  // A command the agent wrote can run for minutes, and a start line is owed now.
  const runsLong = result.toolCalls.some((tc) => effectsFor(tc.name)?.some((e) =>
    (e.kind === 'proc' || e.kind === 'shell' || e.kind === 'applescript') && e.from.startsWith(EFFECT_FROM_ARGS)));
  const say = async (waits: boolean, line: (s: AgentTurnState) => Promise<AgentTurnState>): Promise<void> => {
    if (waits) turnCtx.heldLine = line;
    else state = await line(state);
  };
  turnCtx.heldLine = null;
  if (result.toolCalls.length > 0) turnCtx.callsHeldForLine = null;
  if (persistedContent && result.toolCalls.length > 0) {
    // A person may be waiting on this text: a waiting chat row, or a run declared deliverable-owing (the
    // wake is the ask). It is remembered so finalize/deferred-recovery.ts can deliver it if no reply follows.
    const userDeliverableRunTurn =
      turnCtx.root?.kind === 'occurrence' &&
      DELIVERABLE_OWING_TASK_KINDS.includes(turnCtx.servedWork?.taskKind ?? '');
    const answersLiveAsk = answersALiveAsk({
      interAgentTurn, isHumanContinuation,
      surfacedReplyThisTurn: state.surfacedReplyThisTurn, startAckRepliedNow,
    });
    if ((hasUnansweredUser || userDeliverableRunTurn || answersLiveAsk) && !interAgentTurn) {
      turnCtx.deferredUserReplyWithTools = persistedContent;
      turnCtx.deferredNoteId = null;   // set below if a note is written for THIS text
      // noteTerminalAnswer is required: once the turn ends, settlement refuses an agent-text bubble the
      // turn's answer key does not name. A fresh row id: `messageId` holds this iteration's tool_use row.
      // Start line: when a start ack is owed (the 30-second timer passed with nothing heard), the model's own words
      // riding a tool call are the visible ack, consumed so nothing double-sends.
      if (
        turnCtx.startAckSteerRequested &&
        !turnCtx.engineStartAckDeliveredThisTurn &&
        !startAckRepliedNow()
      ) {
        deliveredAsStartLine = true;
        const startLine = turnCtx.deferredUserReplyWithTools.trim();
        turnCtx.deferredUserReplyWithTools = null;
        await say(waitsForProof && !runsLong, async (s) => {
          turnCtx.engineStartAckDeliveredThisTurn = true;
          turnCtx.deferredDeliveredByAck = true;
          // Stamped as a start line so settlement refuses it as a receipt; 'agent-text' too, or origin_intent
          // alone shows it as fallback.
          await deliverEngineUserAck(startLine, START_ACK_ORIGIN_INTENT, null, 'agent-text');
          logger.info('v2 start-ack steer: model spoke its start line mid-work; delivered as the visible ack', {
            agentId, turnNumber,
          }, agentId);
          return s;
        });
      } else if (answersLiveAsk && turnCtx.deferredUserReplyWithTools) {
        const answer = turnCtx.deferredUserReplyWithTools.trim();
        turnCtx.deferredUserReplyWithTools = null;
        deliveredAsAnswerToLiveAsk = true;
        await say(waitsForProof, async (s) => (await deliverAsAnswerToLiveAsk(s, {
          interAgentTurn, isHumanContinuation,
          surfacedReplyThisTurn: s.surfacedReplyThisTurn, startAckRepliedNow,
          agentId, turnNumber, answer, deliverEngineUserAck, noteTerminalAnswer,
        })).state);
      }
    }
    // A held reply is still owed: words beside a later call never stand in for it while the agent can yet be asked.
    if (standing) { turnCtx.deferredUserReplyWithTools = standing.words; turnCtx.deferredNoteId = standing.noteId; }
    else if (state.replyHeld && !turnCtx.forcedReplySpent && silenceIsAsked(turnCtx, ctx, ctx.inboundChannel)) turnCtx.deferredUserReplyWithTools = null;
    // Demote, don't discard: streamed narration becomes a model-invisible working note and the bubble converts
    // in place. The note is the owner's to read only when the turn serves a waiting person.
    if (!interAgentTurn && !deliveredAsStartLine && !deliveredAsAnswerToLiveAsk && !isRowLabelOnly(persistedContent)) {
      // A routed-channel note was never delivered there, so it is internal (hidden by default).
      const routedHumanChannel = isRoutedHumanCounterparty(counterparty);
      try {
        const noteId = uuidv4();
        const agentOnly = routedHumanChannel || !!turnCtx.servedJob || !(hasUnansweredUser || userDeliverableRunTurn);
        const notePrefix = agentOnly ? INTERNAL_WORKING_NOTE_PREFIX : WORKING_NOTE_PREFIX;
        // No origin stamp: an engine-stamped row would be inter-agent-shaped and belongs in the store.
        insertMessageIfAbsent({
          id: noteId, agentId, role: 'system',
          content: `${notePrefix}${persistedContent}`, turnNumber,
        });
        broadcast({
          type: 'chat:workingnote',
          agentId,
          messageId,
          noteId,
          content: persistedContent,
          ...(agentOnly ? { internal: true } : {}),
        });
        if (turnCtx.deferredUserReplyWithTools === persistedContent) turnCtx.deferredNoteId = noteId;
      } catch { /* cosmetic; never block the turn */ }
      // The model reads its own words back and takes them as said; the person may never have received them.
      // Tell the model that one fact and let it decide: the engine sends nothing itself, the ledger says what
      // the person already has. The tell names one conversation: a turn with no row of its own has none to
      // name, and nothing to say went missing. Ask the latch first: persistEngineSteer writes its row every call.
      const conversationId = turnCtx.root?.conversationId ?? null;
      const words = stripMoodMarker(persistedContent).trim();
      if (
        conversationId !== null && routedHumanChannel && hasUnansweredUser && !turnCtx.servedJob &&
        !steerFired(state.steerQueue, 'words-not-sent') &&
        wordsNotYetSent(words, wordsSentTo(agentId, turnNumber, conversationId)) !== ''
      ) {
        state = persistEngineSteer(state, {
          agentId, turnNumber, atLoop: state.loopCount, floor: 'words-not-sent',
          content: `[Engine record: "${quoteOf(words)}" beside the tool call stayed a working note; `
            + `${userWords(turnCtx.address)} never received it. If it holds something they asked for and do not have yet, `
            + 'put it in the final reply, or send it now with a send tool if they wanted it right away; '
            + 'the same goes for later words beside a tool call. If it was only a working line, leave it out.]',
        }, { broadcast });
      }
    }
    persistedContent = null;
  }

  sc.persistedContent = persistedContent;
  sc.deliveredAsStartLine = deliveredAsStartLine;
  return proceed(state);
}
