// The "respond once" floors: a short closeout after a delivered answer, a second answer to a mid-turn
// arrival, a still-going job's progress, and the proactive-send backoff; then the surfaced-reply arm.

import { v4 as uuidv4 } from 'uuid';
import { WORKING_NOTE_PREFIX } from '@dojo/shared';
import { broadcast } from '../../../../gateway/ws.js';
import { createLogger } from '../../../../logger.js';
import { insertMessageIfAbsent } from '../../../../memory/message-store.js';
import { isRowLabelOnly } from '../../../../memory/message-stamp.js';
import { advance, type AgentTurnState } from '../../state.js';
import { turnDeliveredToPerson } from '../../answered-edge.js';
import { wordsSentTo, wordsNotYetSent } from '../../deliveries.js';
import { answerHeardSince, startLineHeard } from '../../person-shown-this-turn.js';
import { PROACTIVE_SEND_DEMOTE_THRESHOLD, bumpProactiveSendStreak, getProactiveSendStreak } from '../../proactive-budget.js';
import { continueLoop, proceed, type StepOutcome } from '../step-outcome.js';
import { mayHold, steerFired, type SteerFloorId } from '../../steer-queue.js';
import { persistEngineSteer } from '../../engine-steer.js';
import { jobTaskOf } from './job-turn-end.js';
import { noteDeliveryHeld, taskOwesDelivery, tasksOwingADelivery } from '../../../../tracker/owed-delivery.js';
import { recordTurnOnTasks } from '../../../../work/task-turns.js';
import { recordOwedInterruptSubjects } from '../../../../work/ask-settlement.js';
import { isPrimaryAgent } from '../../../../config/platform.js';
import { initiativeOn } from '../../../../services/owner-now.js';
import type { TurnContext } from '../../../turn-context.js';
import type { PostCallClassifyContext, PostCallScratch } from './index.js';

const logger = createLogger('v2-loop');

/** A length, never a reading of the text: bounds the delivered-answer arm; a whole repeat of sent words is held at any length. */
const REDUNDANT_CLOSEOUT_MAX_CHARS = 30;

/** Demote, don't discard: persist the words as a `[working-note]` system row (outside model context) and
 *  convert the streamed bubble in place. Cosmetic: a failure never blocks the turn. */
function demoteToWorkingNote(
  p: { agentId: string; messageId: string; turnNumber: number; text: string },
  /** Why the Dojo held this line, recorded on every task the turn works that still owes a delivery. The turn goes
   *  on those tasks too, so a line it did send or sends later settles them. */
  held?: { why: string; owed: () => string[] },
): string | null {
  if (isRowLabelOnly(p.text)) return null; // only the turn's label text, nothing to note
  if (held) {
    try {
      const tasks = held.owed();
      recordTurnOnTasks(p.agentId, p.turnNumber, tasks);
      noteDeliveryHeld(tasks.filter(taskOwesDelivery), { turnNumber: p.turnNumber, why: held.why, text: p.text });
    } catch { /* the record never blocks the turn */ }
  }
  try {
    const noteId = uuidv4();
    insertMessageIfAbsent({
      id: noteId, agentId: p.agentId, role: 'system',
      content: `${WORKING_NOTE_PREFIX}${p.text}`, turnNumber: p.turnNumber,
    });
    broadcast({ type: 'chat:workingnote', agentId: p.agentId, messageId: p.messageId, noteId, content: p.text });
    return noteId;
  } catch { return null; /* cosmetic; never block the turn */ }
}

/** Steer, don't suppress: hold the agent's final reply (its bubble becomes a working note), steer the agent with
 *  the finding, and run the loop again so the agent decides. Returns null when this floor may not hold (`mayHold`),
 *  and the reply goes out as written. */
export function holdAndSteer(
  state: AgentTurnState,
  at: { agentId: string; messageId: string; turnNumber: number; sc: PostCallScratch; db?: PostCallClassifyContext['db'] },
  /** `unsent`: the reply stays owed, and the agent is shown the words nobody has; false when a live call heard them. Absent: the person has the answer.
   *  `standsFor`: the turn whose reply these words stay, in place of any before them, when the agent adds none; sends count from here. */
  p: { floor: SteerFloorId; text: string; steer: string; key?: string; also?: readonly SteerFloorId[]; unsent?: boolean; standsFor?: TurnContext },
): StepOutcome | null {
  if (!mayHold(state.steerQueue, p.floor, p.key)) return null;
  at.sc.persistedContent = null;
  broadcast({ type: 'chat:chunk', agentId: at.agentId, messageId: at.messageId, content: '', done: true });
  const noteId = demoteToWorkingNote({ agentId: at.agentId, messageId: at.messageId, turnNumber: at.turnNumber, text: p.text }, at.db ? {
    why: `held once by the reply check "${p.floor}"; the agent was told and decides whether to send it`,
    owed: () => tasksOwingADelivery(at.agentId, state.turnStartMs, jobTaskOf(at.agentId, at.db!)?.id ?? null),
  } : undefined);
  if (p.standsFor) Object.assign(p.standsFor, { deferredUserReplyWithTools: p.text, deferredNoteId: noteId });
  const owed = p.standsFor ? { replyHeld: 'stands', lastAssistantTextForIM: null, repliedToCounterpartyThisTurn: {} } as const : { replyHeld: p.unsent === undefined ? state.replyHeld : true };
  return continueLoop(persistEngineSteer(advance(state, owed), {
    agentId: at.agentId, content: p.unsent ? `[Engine: nobody has received this reply you just wrote: "${p.text}"]\n${p.steer}\n[Engine: only you have seen that draft, so a correction would make no sense to them: give the whole reply, with no word about the draft.]` : p.steer, rowContent: p.steer, turnNumber: at.turnNumber, floor: p.floor, atLoop: state.loopCount, key: p.key, also: p.also,
  }, { broadcast }));
}

export const quoteOf = (text: string): string => {
  const t = text.replace(/\s+/g, ' ').trim();
  return t.length > 120 ? `${t.slice(0, 120)}…` : t;
};

/** "Respond once": the closeout floors and the surfaced-reply arm. No way out. */
export function runCloseoutFloors(
  state: AgentTurnState,
  ctx: PostCallClassifyContext,
  sc: PostCallScratch,
): StepOutcome {
  const { agentId, messageId, result, settledContextWakeTurn, turnCtx, turnNumber, db } = ctx;
  const { deliberateSurfaceTurn, interAgentTurn } = sc;
  let { persistedContent } = sc;
  // Tasks this turn works that still owe their owner a delivery, read once and only when asked.
  let owedMemo: string[] | null = null;
  const owed = (): string[] => (owedMemo ??= tasksOwingADelivery(agentId, state.turnStartMs, jobTaskOf(agentId, db)?.id ?? null));
  // Asked whether what the person has says it all: the start line, else the answer given since they wrote.
  const startLine = turnCtx.startLineWasAnswer ? startLineHeard(agentId, turnNumber) : null;
  const given = turnCtx.startLineWasAnswer && startLine === null ? answerHeardSince(agentId, turnCtx.root) : null;
  // Redundant closeout: hold once on a whole repeat of the words this turn already texted the person, a short closing
  // line after a delivered answer, or a reply on the channel one of this turn's send tools already reached them on.
  const wholeRepeat = persistedContent !== null
    && wordsNotYetSent(persistedContent, turnCtx.startLineWasAnswer ? [startLine ?? given ?? ''] : wordsSentTo(agentId, turnNumber, turnCtx.root?.conversationId ?? null)) === '';
  const replyChannel = turnCtx.address?.deliveryChannel;
  const sendReachedPerson = !!replyChannel && !!state.repliedToCounterpartyThisTurn[replyChannel];
  if (
    persistedContent &&
    result.toolCalls.length === 0 &&
    !state.toolResults.some((r) => r.missedFile) &&
    // After a held reply that stands, only words that follow a later send may be such a line.
    (state.replyHeld !== 'stands' || sendReachedPerson) &&
    (wholeRepeat || sendReachedPerson
      // What was delivered is no answer when the promise floor found in it only a promise to start.
      || (persistedContent.trim().length <= REDUNDANT_CLOSEOUT_MAX_CHARS && !steerFired(state.steerQueue, 'promise-floor', 'start')
        && turnDeliveredToPerson(agentId, turnNumber, turnCtx.root?.conversationId ?? null, true)))
  ) {
    // A hold returns before the persist step: carry the held words as the turn's iMessage text, so the end router still promotes and settles them; a start line the agent was asked about settles nothing by being repeated.
    const heldState = wholeRepeat && !turnCtx.startLineWasAnswer ? advance(state, { lastAssistantTextForIM: persistedContent }) : state;
    const firstSentence = wholeRepeat
      ? `this turn already gave the person "${quoteOf(persistedContent)}".`
      : sendReachedPerson
        ? 'this turn already sent the person a message with a send tool; if the reply holds anything they do not have yet, write that part again as the final reply and it is sent.'
        : `this turn already delivered its answer to the person, and the line "${quoteOf(persistedContent)}" has not been sent.`;
    const held = holdAndSteer(heldState, { agentId, messageId, turnNumber, sc, db }, {
      floor: 'redundant-closeout', text: persistedContent,
      steer: `[Engine record: ${firstSentence} The reply you wrote has not been sent; `
        + 'a final reply of [no-reply] sends nothing, and anything new you write is sent.]',
    });
    if (held) {
      if (wholeRepeat && (given !== null || turnCtx.callsHeldForLine)) turnCtx.startLineWasAnswer = 'asked';   // an answer, or a line for calls that never ran, said again is no new one: the question stands
      logger.info('v2: held a redundant closeout and told the agent', {
        agentId, turnNumber, loopCount: state.loopCount,
      }, agentId);
      return held;
    }
  }

  // A round granted after a reply had landed was bought to ask about the arrival, which its own turn answers: its text
  // becomes a note and its voice burst (spoken before this hold) is no answer, though a send it made still is.
  // `afterReply` guards the mirror case: a round granted before any reply carries the turn's one answer.
  const grant = state.owedInterruptGrant;
  if (
    grant &&
    grant.afterReply &&
    state.loopCount > grant.atLoop &&
    persistedContent && persistedContent.trim().length > 0
  ) {
    logger.info('v2: the owed-interrupt round produced a second user-facing answer to the arrival; holding it as a working note: the arrival is served by its own turn', {
      agentId, turnNumber, loopCount: state.loopCount, grantedAtLoop: grant.atLoop,
      owedCount: grant.messageIds.length,
    }, agentId);
    demoteToWorkingNote({ agentId, messageId, turnNumber, text: persistedContent }, {
      why: 'a second answer to a message that arrived mid-turn; that message is answered by its own turn', owed,
    });
    try { recordOwedInterruptSubjects(agentId, grant.messageIds, turnNumber, true); } catch { /* the hold still stands */ }
    persistedContent = null;
  }

  // Proactive-send backoff: past the threshold of consecutive unprompted settled-wake replies, the next stays in
  // chat and is not pushed. The main agent with the owner's switch on is not held and not counted. Deliberate
  // surfaces are exempt, and so is a turn working a task that owes its owner a delivery
  // (`tracker/owed-delivery.ts`): the owner asked for that line.
  if (
    settledContextWakeTurn &&
    !deliberateSurfaceTurn &&
    !interAgentTurn &&
    !(isPrimaryAgent(agentId) && initiativeOn()) &&
    result.toolCalls.length === 0 &&
    persistedContent && persistedContent.trim().length > 0
  ) {
    const streak = getProactiveSendStreak(agentId);
    if (owed().length > 0) {
      // Solicited: neither demoted nor counted toward the streak of unprompted pings. Recorded on the tasks
      // here: the turn's end writes none for a reminder's answer or command-only work, and the line must settle them.
      recordTurnOnTasks(agentId, turnNumber, owed());
      if (streak >= PROACTIVE_SEND_DEMOTE_THRESHOLD) {
        logger.info('v2: budget reached, but this turn is working a task that owes its owner a delivery; the line goes out', {
          agentId, turnNumber, streak, tasks: owed(),
        }, agentId);
      }
    } else if (streak >= PROACTIVE_SEND_DEMOTE_THRESHOLD) {
      logger.info('v2: proactive-send limit reached; the reply stays in chat and its push is held', {
        agentId, turnNumber, streak, threshold: PROACTIVE_SEND_DEMOTE_THRESHOLD,
      }, agentId);
      turnCtx.pushHeld = "the owner has not answered the agent's last unprompted messages";
    } else {
      // An allowed proactive delivery counts toward the streak and pings as normal.
      bumpProactiveSendStreak(agentId);
    }
  }

  // Marks a reply surfaced this turn; after the holds above, so a held line (now null) does not count.
  if (persistedContent && persistedContent.trim().length > 0 && !state.surfacedReplyThisTurn) {
    state = advance(state, { surfacedReplyThisTurn: true });
  }

  sc.persistedContent = persistedContent;
  return proceed(state);
}
