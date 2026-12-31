// Teardown, the turn record: write how the turn ended, then everything that reads it in the same span.

import { NO_REPLY_CLOSED_MARKER } from '@dojo/shared';
import { createLogger } from '../../../../logger.js';
import { occurrenceOwesDeliverable } from '../../../../work/deliverable-declaration.js';
import { runHasCall } from '../../../../work/occurrences.js';
import { getDb } from '../../../../db/connection.js';
import { markServedByRowid, releaseEngineEventByRowid, setAnswerMessageId, sweepByRowid } from '../../../../memory/message-store.js';
import { taskScope } from '../../../../work/tracker-view.js';
import { heldExpr } from '../../../../work/done/hold.js';
import { joinState } from '../../../../work/store.js';
import { settleAsksAtTurnFinalize, type TurnEnd } from '../../../../work/ask-settlement.js';
import { assembledContextAsks, recordEngineEventDeliveryFailure } from '../../counterparty.js';
import { serveLater } from '../../serve-later.js';
import { queueSelfWake } from '../../../shared-state.js';
import { handBackCauseOf, turnExitReason } from '../../../../work/exit-attribution.js';
import { askedAndNotAnswered, inboundAsksNothing } from '../../classifiers/inbound-routing.js';
import { silenceIsAnAnswer } from '../../forced-reply.js';
import { startLineHeard } from '../../person-shown-this-turn.js';
import {
  pauseDriveWorkWaitingOnOwner, stillClaimedWork, terminalDeliveryForTurn,
} from '../../answered-edge.js';
import { finalizeTurn, type TurnExitReason } from '../../turn-record.js';
import { turnParkedTheJob } from '../../engine-exit.js';
import { stretchMoved } from '../post-call-classify/job-turn-end.js';
import type { AgentTurnState } from '../../state.js';
import type { TeardownContext } from './index.js';

const logger = createLogger('v2-loop');

export async function finalizeTurnRecord(
  state: AgentTurnState,
  ctx: TeardownContext,
): Promise<void> {
  const {
    agentId, turnCtx, turnNumber, chosenConvKey, chosenConversationId,
    terminalAnswerRowId, triggerWorkId, claimedWake,
    toolPhaseEndedByRepeats, counterparty, isA2ATurn, isEngineTurn, turnStartedAt,
    db,
  } = ctx;

  // Turns that threw before reaching this `finally` are closed by the runtime recovery site.
  try {
    // Answered means a genuine user-facing reply was delivered, as recorded at the delivery sites.
    const answerRow = terminalAnswerRowId ? { id: terminalAnswerRowId } : undefined;
    // The deliveries row proving it left; logged beside the key so a missing receipt is visible.
    const terminalDeliveryId = answerRow
      ? terminalDeliveryForTurn(agentId, turnNumber, turnCtx.root?.conversationId ?? null)
      : null;
    // Parked: the trigger ask has a join. Read once so the exit reason and disposition cannot disagree.
    const delegatedThisTurn = triggerWorkId ? joinState(triggerWorkId) !== null : false;
    const parkedRow = !answerRow && delegatedThisTurn ? { parked: 1 } : undefined;
    // A handoff wrote to the a2a lane; inbound peer rows (role='user') are not a handoff.
    const handoffRow = !answerRow && !parkedRow ? db.prepare(
      `SELECT 1 FROM messages WHERE agent_id = ? AND turn_number = ? AND lane = 'a2a'
          AND role IN ('assistant','tool') LIMIT 1`,
    ).get(agentId, turnNumber) : undefined;
    // ORDER IS THE GUARD (coerced-reply-not-a-delivery.test.ts): `brake` and the engine's own cut come
    // before `answerRow` because they are why the turn ended (delivery is the separate `answered` column);
    // `identical_call` is last since it is not the ending event. Meanings: work/exit-attribution.ts.
    const exitReason: TurnExitReason = toolPhaseEndedByRepeats ? 'brake'
      : state.engineCutExit ? state.engineCutExit
      : answerRow ? 'answered'
      : parkedRow ? 'park'
      : handoffRow ? 'handoff'
      : state.repeatRefusedThisTurn ? 'identical_call'
      : 'no_reply_intended';
    const outcome = exitReason;
    if (answerRow && !terminalDeliveryId) {
      logger.warn('v2: the turn recorded an ANSWER with no delivery receipt behind it: the answered edge has only one of its two halves for this turn', {
        agentId, turnNumber, answerMessageId: answerRow.id, exitReason,
      }, agentId);
    }
    finalizeTurn(
      agentId, turnNumber, exitReason, answerRow !== undefined, answerRow?.id ?? null,
      // Persisted: the claim may be reverted only with no answer and zero non-idempotent calls.
      state.nonIdempotentCallsThisTurn,
    );
    // A reminder wake declined with [no-reply], nothing said after it, closes here; one said closes on its delivery.
    const run = turnCtx.root?.kind === 'occurrence' && exitReason === 'no_reply_intended' && !turnCtx.forceReplyPending && !runHasCall(turnCtx.root.id, 'pending') ? occurrenceOwesDeliverable(turnCtx.root.id) : null;
    if (run?.taskKind === 'reminder' && run.taskId && db.prepare('SELECT 1 FROM messages WHERE agent_id = ? AND turn_number = ? AND content = ?').get(agentId, turnNumber, NO_REPLY_CLOSED_MARKER))
      await (await import('../../../../scheduler/runner.js')).onTaskRunComplete(run.taskId, 'complete', 'its wake was answered with [no-reply]');
    // How the turn ended, as the exit table reads it (`work/exit-attribution.ts`); the asks and the event share it.
    const turnEnd: TurnEnd = {
      retryAt: turnCtx.retryAt, againAtOnce: turnCtx.againAtOnce && exitReason !== 'stop', paidBeforeLimit: turnCtx.retryAt !== null && state.loopCount > 1,
      parkedTask: turnParkedTheJob(agentId) ? turnCtx.jobParked : null, jobTurn: turnCtx.servedJob !== null, commandOut: turnCtx.commandOut,
      // The required call returned (a throw or a Stop leaves it pending), nothing cut the turn after it, no answer.
      forcedEmpty: turnCtx.forcedReplySpent && (!turnCtx.startLineWasAnswer || (turnCtx.startLineWasAnswer === 'asked' && startLineHeard(agentId, turnNumber) === null)) && !turnCtx.forceReplyPending && state.engineCutExit === null && !answerRow,
      silenceAllowed: silenceIsAnAnswer(turnCtx, ctx.counterpartyIsAgentSender) || turnCtx.startLineWasAnswer === 'yes', peerBox: ctx.counterpartyIsAgentSender,
    };
    const cause = handBackCauseOf(exitReason, turnEnd);
    // A job turn the engine cut: a job that moved resumes at the provider's reset or in a minute, as does one whose
    // first call met the limit; one that moved nothing stops, and the PM's ladder takes it. One recovery corrected goes on now.
    if (turnCtx.servedJob && !turnEnd.parkedTask && (turnEnd.againAtOnce || cause === 'wait' || (cause === 'cut' && exitReason !== 'iteration_cap' && exitReason !== 'park'))) {
      const at = turnEnd.againAtOnce ? Date.now() : cause === 'wait' ? turnCtx.retryAt : stretchMoved(state, agentId) ? (turnCtx.retryAt ?? Date.now() + 60_000) : null;
      try { if (at !== null) serveLater({ kind: 'task', id: turnCtx.servedJob }, at, 'the job turn was cut; it resumes'); } catch (err) {
        logger.warn('v2: a cut job turn could not re-park its task', { agentId, turnNumber, error: String(err) }, agentId);
      }
    }
    // Settle every ask this turn claimed or assembled (work/ask-settlement.ts). Must precede the answer
    // stamp below, which keys on the served_by_turn the settlement writes.
    try {
      const assembled = (chosenConvKey && chosenConversationId && state.lastResponse)
        ? assembledContextAsks(agentId, chosenConvKey, turnCtx.pickupSeq ?? 0)
        : [];
      const askedNothing = triggerWorkId && await inboundAsksNothing(turnCtx) ? triggerWorkId : null;
      // Not asked after a send by tool: what answered may be in it, and the turn's own words would not show it.
      const bySend = Object.values(state.explicitSendThisTurn).some(Boolean);
      const leftOut = await askedAndNotAnswered(agentId, turnNumber, triggerWorkId, bySend ? [] : assembled);
      settleAsksAtTurnFinalize({ agentId, turnNumber, assembled: assembled.filter((a) => !leftOut.has(a.workId)), askedNothing, ...turnEnd });
    } catch (err) {
      logger.warn('v2: the turn-finalize ask adjudication FAILED: an owner ask may be left mid-flight', {
        agentId, turnNumber, error: err instanceof Error ? err.message : String(err),
      }, agentId);
    }
    // Another agent's request this turn served is marked served here, and only here. When nothing was served (the
    // provider's limit met the first call, a barge-in, a spending stop) its serve is given back: due at the reset,
    // or now. A Stop and a turn that parked its job keep the mark.
    const request = turnCtx.servedRequest;
    const nothingServed = cause === 'wait' || (cause === 'free' && exitReason !== 'stop' && !turnEnd.parkedTask);
    try {
      if (request && nothingServed) serveLater({ kind: 'row', agentId, rowid: request.rowid, attempts: request.attempts }, turnCtx.retryAt ?? Date.now(), 'nothing was served; the request is owed again');
      else if (request) {
        markServedByRowid(request.rowid, turnNumber);
        if (turnEnd.againAtOnce) serveLater({ kind: 'row', agentId, rowid: request.rowid }, Date.now(), 'its failed call is tried again at once');
      }
    } catch (err) {
      logger.warn('v2: another agent\'s request was not marked at finalize; it stays unserved', { agentId, turnNumber, error: String(err) }, agentId);
    }
    // The engine event or helper's result this turn took: swept on Stop; released after an abort or a counted cut
    // that made no side effect, to wait for the provider's reset when the limit met the first call; else it stays served.
    let released = false;
    if (claimedWake) {
      try {
        const { rowid } = claimedWake;
        if (exitReason === 'stop') {
          sweepByRowid({ rowid, agentId });
        } else if ((turnCtx.abortHandBack || cause === 'cut' || cause === 'wait') && state.nonIdempotentCallsThisTurn === 0
            // A brake turn that went on to answer has served it: handing it back would answer twice.
            && !(exitReason === 'brake' && answerRow)
            && releaseEngineEventByRowid({ rowid, agentId, turnNumber: claimedWake.turnNumber }) > 0) {
          released = true;
          if (cause === 'wait') serveLater({ kind: 'row', agentId, rowid }, turnCtx.retryAt, 'the provider asked to wait; the event is served at its reset');
          else recordEngineEventDeliveryFailure(agentId, rowid, turnCtx.retryAt, turnEnd.againAtOnce);
        }
        // A promise's time ends with its due turn served on its own record or having acted, or with the owner's Stop.
        if (!released && (state.nonIdempotentCallsThisTurn > 0
            || (exitReason !== 'preempt' && turnExitReason(agentId, turnNumber) === exitReason))) {
          promiseTurnFinished(agentId, rowid);
        }
      } catch (err) {
        logger.warn('v2: the event hand-back at finalize failed; it stays served', {
          agentId, turnNumber, error: err instanceof Error ? err.message : String(err),
        }, agentId);
      }
    }
    // Nothing this turn served is owed again (its event stays served after a side effect): the agent goes on by itself.
    if (turnEnd.againAtOnce && !released && !request && !triggerWorkId && !turnCtx.servedJob) queueSelfWake(agentId, 'recovery-goes-on');
    // Closeout: warn when an unanswered turn leaves work claimed, and hand work back to the owner when a
    // user turn talked but did not act. Records only, no prose; the rules live in answered-edge.ts.
    try {
      const claimedAtTurnEnd = stillClaimedWork(agentId, { turnNumber });
      if (claimedAtTurnEnd.length > 0 && !answerRow) {
        logger.warn('v2 closeout miss: the turn ended without delivering, and work is still claimed', {
          agentId, turnNumber, exitReason,
          claimed: claimedAtTurnEnd.map((w) => ({ id: w.workId, kind: w.kind, conversation: w.conversationId })),
        }, agentId);
      }
      if (counterparty.kind === 'user' && !isA2ATurn && !isEngineTurn) {
        pauseDriveWorkWaitingOnOwner(agentId, turnNumber, {
          transitionedThisTurn: state.trackerStatusUpdatedThisTurn,
          conversationId: turnCtx.root?.conversationId ?? null,
          // A delegating turn waits on the delegated pieces, not on the owner.
          delegatedThisTurn,
          // Work-classified but nothing effectful: its work is not parked on the owner. Read here, after the asks are
          // settled, which waits for the judgment: on a spoken turn it may land after the answer.
          startLineOnly: turnCtx.inboundClassifiedAsWork && state.nonIdempotentCallsThisTurn === 0,
          trackerWriteThisTurn: state.trackerWriteThisTurn,
          servedSourceMessageId: turnCtx.root?.sourceMessageId ?? null,
          queuedOwnContinuation: turnEnd.parkedTask != null,
          // Only work this turn touched; untouched backlog belongs to the poke ladder.
          touchedSince: turnStartedAt,
        });
      }
    } catch (err) {
      logger.warn('v2: turn-end obligation disposition failed (non-fatal)', {
        agentId, turnNumber, error: err instanceof Error ? err.message : String(err),
      }, agentId);
    }
    // The one task-stamping point: what the engine observed goes onto every task this turn served.
    try {
      const { stampTasksAtTurnFinalize } = await import('../../../../tracker/task-stamps.js');
      stampTasksAtTurnFinalize({
        agentId, turnNumber, outcome,
        answerMessageId: answerRow?.id ?? null,
        servedTaskId: turnCtx.servedWork?.taskId ?? null,
      });
    } catch (err) {
      logger.warn('v2: ticket stamps at turn finalize failed (non-fatal, the turn record is already written)', {
        agentId, turnNumber, error: err instanceof Error ? err.message : String(err),
      }, agentId);
    }
    // Engine hand-in for a task opened and delivered this turn that it can count as finished (a charged
    // file, or its measure at 0), not on hold and not a paused schedule: delivered work is never steered back to the model.
    if (answerRow && terminalDeliveryForTurn(agentId, turnNumber)) {
      try {
        const { engineHandIn } = await import('../../../../work/done/hand-in.js');
        const { engineProof } = await import('../../../../work/done/proof.js');
        const sameTurnOpen = db.prepare(
          `SELECT w.id AS id FROM work w WHERE ${taskScope('w')} AND w.agent_id = ? AND w.origin_turn = ? AND w.state = 'claimed' AND w.is_paused = 0 AND NOT ${heldExpr('w')}`,
        ).all(agentId, turnNumber) as Array<{ id: string }>;
        for (const t of sameTurnOpen) {
          const counted = engineProof(t.id).map(({ kind, ref }) => ({ kind, ref }));
          if (counted.length > 0) engineHandIn(t.id, `turn ${turnNumber} opened this task and delivered it`, { outcome: 'finished', items: counted });
        }
      } catch { /* best effort; the ladder remains the backup */ }
    }
    // Per-ask outcome: every row this turn served records the reply that answered it.
    if (answerRow) {
      setAnswerMessageId({ agentId, servedByTurn: turnNumber, answerMessageId: answerRow.id });
    }
  } catch { /* best effort, turn teardown must not throw */ }
}

/** The claimed event was a promise's due event: the promise's time ends here, its row stays open. */
function promiseTurnFinished(agentId: string, rowid: number): void {
  const row = getDb().prepare(
    `SELECT task_id FROM messages WHERE rowid = ? AND agent_id = ? AND origin_intent = 'promise_due'`,
  ).get(rowid, agentId) as { task_id: string | null } | undefined;
  if (row?.task_id) serveLater({ kind: 'task', id: row.task_id }, null, 'its due turn finished');
}
