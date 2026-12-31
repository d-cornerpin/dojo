// One steer for a person who spoke mid-turn: adjust the work now, leave the answer to its own turn.

import { createLogger } from '../../../../logger.js';
import { broadcast } from '../../../../gateway/ws.js';
import { advance, type AgentTurnState } from '../../state.js';
import { persistEngineSteer } from '../../engine-steer.js';
import { steerFired } from '../../steer-queue.js';
import { getOwedMidTurnArrivals, ownWords } from '../../counterparty.js';
import { fenceExternal, fenceRanges, unfenceExternal } from '../../../../tools/external-content.js';
import { continueLoop, proceed, type StepOutcome } from '../step-outcome.js';
import type { PostCallClassifyContext, PostCallScratch } from './index.js';
import { turnWindow } from './job-turn-end.js';
import { userWords } from '../../turn-address.js';
import { requestsClaimedBy } from '../../../../work/task-turns.js';

const logger = createLogger('v2-loop');

export async function runOwedInterrupt(
  state: AgentTurnState,
  ctx: PostCallClassifyContext,
  sc: PostCallScratch,
): Promise<StepOutcome> {
  const {
    agentId, chosenConvKey, counterparty, isEngineTurn, turnCtx, turnNumber,
  } = ctx;
  const { persistedContent } = sc;

  // A row written after pick-up is never in the view; this steer tells the model it came, so the work can
  // change now. Steering may precede the reply; recording may not: its delivery high water, taken before
  // the answer, would let that answer close an owed ask it never addressed.
  // An answer already delivered this turn counts, though its text waits for no insert.
  const hasReply = state.surfacedReplyThisTurn || (!!persistedContent && persistedContent.trim().length > 0);
  const mayRecord = hasReply && !state.owedInterruptSubjectsRecorded;
  // Riding tool calls must not take the loop: continuing would skip the execute phase and drop them.
  const ridingToolCalls = ctx.result.toolCalls.length > 0;
  // After the final reply there is no work left to change; a steer would only buy a round (spoken on a call).
  const maySteer = !(hasReply && !ridingToolCalls) && !steerFired(state.steerQueue, 'owed-interrupt') && turnWindow(state, agentId, 1) !== 'checkpoint';
  if (
    counterparty.kind === 'user' &&
    !isEngineTurn &&
    (maySteer || mayRecord) &&
    chosenConvKey &&
    chosenConvKey !== 'engine'
  ) {
    const owed = getOwedMidTurnArrivals(agentId, chosenConvKey, turnCtx.pickupSeq ?? 0);
    if (owed.length > 0) {
      // A contact's stored row is a fence: a cut through it leaves the head open, so the engine's own
      // sentences after the quote would read to the model as outside text. Cut the words, re-fence whole.
      const quote = (m: { content: string }): string => {
        const words = ownWords(m.content);
        const flat = unfenceExternal(words).replace(/\s+/g, ' ').trim();
        const cut = flat.length > 2000 ? `${flat.slice(0, 2000)}…` : flat;
        const [fence] = fenceRanges(words);
        return fence ? fenceExternal(fence.kind, fence.from, cut, { addressedToAgent: fence.addressedToAgent }) : `"${cut}"`;
      };
      const quotedOnes = owed.slice(0, 3);
      const quoted = quotedOnes.map(quote).join('; ') + (owed.length > 3 ? `; and ${owed.length - 3} more, not quoted here` : '');
      const itThem = owed.length === 1 ? 'it' : 'them';
      // The arrival is not this turn's to answer: its own turn serves it, and closeout-floors.ts holds
      // whatever this round writes as a working note, so it cannot reach the person as a duplicate.
      const isAre = owed.length === 1 ? 'it is' : 'they are';
      const itsTheir = owed.length === 1 ? 'its' : 'their';
      // The steer is persisted, so it is still in the tail on the arrival's own turn; it must say
      // when it stops applying or that turn will not answer.
      const laterTurnRelease =
        ` (If you are reading this on a LATER turn, that turn IS ${itsTheir} turn: answer ${itThem} normally.)`;
      const afterReplyPrompt = (
        `[System] While you were working, ${userWords(turnCtx.address)} also sent: ${quoted}. ` +
        `Do NOT answer ${itThem} in this turn: ${isAre} queued and will be served on ${itsTheir} own turn next, ` +
        `and a second answer from you now would reach ${userWords(turnCtx.address)} as a duplicate.${laterTurnRelease} ` +
        `Do not re-run the tools you used for the main task; that work is done and delivered. ` +
        `Do NOT repeat, summarize, or re-deliver ANY part of your earlier reply; ${userWords(turnCtx.address)} already has it. ` +
        `If what they sent CANCELS or CHANGES work you are still doing, stop that work now and record it; otherwise finish this turn without adding anything.`
      );
      // In-flight form: nothing has reached the person yet, so finish or abort the turn's own work.
      // The serving ask's id is supplied because OPEN WORK does not list a claimed ask: the one request the turn claimed.
      const taken = requestsClaimedBy(agentId, turnNumber);
      const servingAskId = taken.length === 1 ? taken[0] : null;
      const inFlightPrompt = (
        `[System] While you are working, ${userWords(turnCtx.address)} also sent: ${quoted}. ` +
        `Nothing has reached them yet this turn. Do NOT answer ${itThem} in this turn: ${isAre} queued and will be served on ${itsTheir} own turn next.${laterTurnRelease} ` +
        `What this changes is the work you are doing RIGHT NOW: if it cancels or replaces that work, STOP: do not finish it and do not deliver its answer, ` +
        `and record the cancellation with work_close_request(action="commitment", disposition="dropped"` +
        `${servingAskId ? `, id="${servingAskId}"` : ', id=<the id in [brackets] from your OPEN WORK block>'}` +
        `, note="<${userWords(turnCtx.address)}'s own words>"). ` +
        `If it only adds to the work, carry on and cover it when its turn comes. ` +
        `Whatever you say in your one reply this turn, do not deliver the cancelled task's answer as though they had not spoken.`
      );
      const rePrompt = hasReply ? afterReplyPrompt : inFlightPrompt;
      // Record the owed subjects by id on their spine rows for settlement; best effort, so a
      // bookkeeping failure never costs the re-prompt. Only on a pass with a reply (see above).
      if (mayRecord) {
        try {
          const { recordOwedInterruptSubjects } = await import('../../../../work/ask-settlement.js');
          recordOwedInterruptSubjects(agentId, owed.map((m) => m.id), turnNumber);
        } catch (err) {
          logger.warn('owed-interrupt subjects not recorded; settlement will fall back to its other narrowings', {
            agentId, turnNumber, error: err instanceof Error ? err.message : String(err),
          }, agentId);
        }
        state = advance(state, { owedInterruptSubjectsRecorded: true });
      }
      if (!maySteer) return proceed(state);
      // When the model was shown these asks goes on their own ledger.
      try { (await import('../../../../work/delegated-relay-evidence.js')).recordOwedAskShown(agentId, quotedOnes.map((m) => m.id), turnNumber); } catch { /* best effort: without the mark the relay closes nothing */ }
      // persistEngineSteer files the queue entry (the model-facing channel) and the durable system row.
      state = persistEngineSteer(
        state,
        { agentId, content: rePrompt, turnNumber, floor: 'owed-interrupt', atLoop: state.loopCount },
        { broadcast },
      );
      state = advance(state, {
        // What the round is for; downstream floors read this to tell the arrival's answer from the turn's.
        owedInterruptGrant: {
          atLoop: state.loopCount,
          messageIds: owed.map((m) => m.id),
          afterReply: hasReply,
        },
      });
      logger.info('v2 owed-interrupt steer: a person wrote after pick-up; the model is told, and the message keeps its own turn', {
        agentId, turnNumber, owedCount: owed.length, convKey: chosenConvKey,
        inFlight: !hasReply, ridingToolCalls,
      }, agentId);
      return ridingToolCalls ? proceed(state) : continueLoop(state);
    }
  }

  return proceed(state);
}
