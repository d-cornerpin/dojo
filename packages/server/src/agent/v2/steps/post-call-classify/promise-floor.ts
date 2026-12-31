// The promise floor: a user turn whose reply only promises, with nothing behind it, gets one more
// round to do the work, record it, or check it.

import { createLogger } from '../../../../logger.js';
import { changesSomething } from '../../../tools/registry.js';
import { CLOSING_WORK_OPS, isWorkVerb, toolOpKey } from '../../../../tools/work-verbs.js';
import { normalizeTaskStatus } from '../../../../tracker/task-status-words.js';
import { broadcast } from '../../../../gateway/ws.js';
import { workGoesOn } from '../../../turn-context.js';
import { type AgentTurnState } from '../../state.js';
import { persistEngineSteer } from '../../engine-steer.js';
import { mayHold } from '../../steer-queue.js';
import { namesOpenWork, openBoardTitlesBefore } from '../../open-work-names.js';
import { replyClaim } from '../../reply-claims.js';
import { commandBringsBack, linkedTaskOf, joinOutstanding } from '../../../../work/ask-settlement.js';
import { standing } from '../../work-lineage.js';
import { servedBy } from '../../../../work/task-turns.js';
import { continueLoop, proceed, type StepOutcome } from '../step-outcome.js';
import type { PostCallClassifyContext, PostCallScratch } from './index.js';
import { turnWindow } from './job-turn-end.js';
import { isTextChannel, userWords } from '../../turn-address.js';
import { wordsNotYetSent, wordsSentTo } from '../../deliveries.js';

const logger = createLogger('v2-loop');

/** Memory writes that outlive a session reset. `scratchpad_set` is excluded: the pad does not
 *  survive a reset. */
const DURABLE_MEMORY_WRITES: ReadonlySet<string> = new Set([
  'vault_remember',
  'vault_update',
  'update_agent',
]);

/** Board contact this turn, read or write. The calendar side is a name prefix on purpose: a missed
 *  member only narrows this exemption, so a new `calendar_*` tool joining it is the safe default. */
function isBoardContact(name: string): boolean {
  return isWorkVerb(name) || name.startsWith('calendar_');
}

const GIVES_A_TIME = ['resume_at', 'scheduled_start', 'anchor_time', 'repeat_interval', 'repeat_unit', 'repeat_days_of_week'];
/** Does this call bring the agent back later, or the calendar its person? A time given to a row, work set going (a blocked
 *  task is asked about again), or an entry written. Work opened this turn answers by its row (`reply-claims.ts`). */
function setsLater(name: string, args: Record<string, unknown> = {}): boolean {
  const op = toolOpKey(name, args);
  if (op === 'work_schedule:resume' || op === 'work_schedule:run_now') return true;
  if (op === 'work_update:status' && ['in_progress', 'blocked'].includes(normalizeTaskStatus(args.status) ?? '')) return true;
  if (['work_update:status', 'work_update:edit', 'work_schedule:pause'].includes(op)) return GIVES_A_TIME.some((k) => !!args[k]);
  return /^calendar_(create|update)/.test(name) && changesSomething(name, args);
}

/** The promise floor: a turn that only promised gets one more round to deliver. */
export function runPromiseFloor(
  state: AgentTurnState,
  ctx: PostCallClassifyContext,
  sc: PostCallScratch,
): StepOutcome {
  const { agentId, chosenConvKey, counterparty, db, isEngineTurn, turnNumber } = ctx;
  const { persistedContent } = sc;
  // Four classes share the guards and one steer per turn: a promise to start with no work done, a standing promise
  // with nothing durable written, a claim about live state with no board read, and a later follow-up nothing scheduled.
  // Earlier classes take precedence. Exemptions are receipts (rows, tool results), never the reply's prose.
  const forwardPromise = replyClaim(ctx, 'only_promises_to_start') === true;
  const standingPromise = !forwardPromise && replyClaim(ctx, 'standing_promise') === true;
  const standingStateClaim = !forwardPromise && !standingPromise && replyClaim(ctx, 'asserts_board_state') === true ? persistedContent : null;
  const laterPromise = !forwardPromise && !standingPromise && standingStateClaim === null && replyClaim(ctx, 'promises_later_follow_up') === true;
  if (
    counterparty.kind === 'user' &&
    !isEngineTurn &&
    persistedContent && persistedContent.trim().length > 0 &&
    turnWindow(state, agentId, 1) !== 'checkpoint' &&
    chosenConvKey &&
    chosenConvKey !== 'engine' &&
    (forwardPromise || standingPromise || standingStateClaim !== null || laterPromise)
  ) {
    const didEffectfulWorkThisTurn = state.toolResults.some(
      (tr) => !tr.isError && !!tr.name && changesSomething(tr.name, tr.arguments),
    );
    const transitionedATaskThisTurn = state.toolResults.some(
      (tr) => !tr.isError && CLOSING_WORK_OPS.has(toolOpKey(tr.name, tr.arguments)),
    );
    // A promise to start is not pushed on a request the turn served that waits on helpers, has ended, or whose task the
    // owner holds.
    const requests = forwardPromise || laterPromise ? servedBy(agentId, turnNumber).filter((s) => s.id.startsWith('ask:') && ['root', 'claimed', 'forwarded'].includes(s.how)) : [];
    const helperAnswers = requests.some((s) => joinOutstanding(s.id));
    const notThisTurns = helperAnswers || (forwardPromise && workGoesOn(ctx.turnCtx)) || requests.some((s) => !['live', 'answered', null].includes(standing(s.id)));
    const ownerHoldsItsTask = requests.some((s) => !!linkedTaskOf(agentId, s.id.slice(4)) && !linkedTaskOf(agentId, s.id.slice(4), { ownerHeldEnds: true }));
    // A promise backed by a row this turn opened with a future fire is the scheduler's to keep;
    // `origin_turn` is stamped on every tracker open, and a failed open leaves no row.
    let openedFutureScheduledWorkThisTurn = false;
    if (forwardPromise && !didEffectfulWorkThisTurn && !transitionedATaskThisTurn) {
      try {
        openedFutureScheduledWorkThisTurn = !!db.prepare(
          'SELECT 1 AS ok FROM work w WHERE (w.agent_id = ? OR w.requester_id = ?)'
          + ' AND w.origin_turn = ? AND COALESCE(w.scheduled_start, w.next_run_at) > ? LIMIT 1',
        ).get(agentId, agentId, turnNumber, Date.now());
      } catch (err) {
        // A read that cannot run must not manufacture an exemption.
        logger.warn('promise floor: could not read this turn\'s opened work; falling back to the pre-exemption floor', {
          agentId, turnNumber, error: err instanceof Error ? err.message : String(err),
        }, agentId);
      }
    }
    // Durable: a successful call to a memory door above (a turn that opened a work row is never asked, `reply-claims.ts`).
    const wroteSomethingDurableThisTurn = standingPromise && !didEffectfulWorkThisTurn && !transitionedATaskThisTurn
      && state.toolResults.some((tr) => !tr.isError && !!tr.name && DURABLE_MEMORY_WRITES.has(tr.name));
    // Read from tool results, not rows: the question is about looking, and a read leaves no row.
    let readTheBoardThisTurn = false;
    if (standingStateClaim !== null && !didEffectfulWorkThisTurn && !transitionedATaskThisTurn) {
      readTheBoardThisTurn = state.toolResults.some(
        (tr) => !tr.isError && !!tr.name && isBoardContact(tr.name),
      );
    }
    // A later follow-up is kept only by what comes back: a helper's answer, work that goes on, an earlier request's command, a call this turn that sets it up, or work the reply names.
    const laterUnkept = laterPromise && !helperAnswers && !workGoesOn(ctx.turnCtx) && !commandBringsBack(agentId, ctx.turnCtx.root?.conversationId ?? null, counterparty.relation === 'owner') && !state.toolResults.some((tr) => !tr.isError && !!tr.name && setsLater(tr.name, tr.arguments))
      && !namesOpenWork(persistedContent, openBoardTitlesBefore(agentId, Date.now(), true));
    if (laterUnkept || (!laterPromise && !didEffectfulWorkThisTurn && !transitionedATaskThisTurn && !openedFutureScheduledWorkThisTurn
      && !wroteSomethingDurableThisTurn && !readTheBoardThisTurn && !ownerHoldsItsTask && !notThisTurns)) {
      const quoted = persistedContent.replace(/\s+/g, ' ').trim().slice(0, 200);
      if (!mayHold(state.steerQueue, 'promise-floor')) {
        logger.warn('promise floor: the turn may not be held again, letting it end', {
          agentId, turnNumber, convKey: chosenConvKey,
        }, agentId);
      } else {
        // A text reply that has not left yet would be replaced by a bare correction, so it is asked for whole.
        const unsent = isTextChannel(ctx.turnCtx.address?.deliveryChannel)
          && wordsNotYetSent(persistedContent, wordsSentTo(agentId, turnNumber, ctx.turnCtx.root?.conversationId ?? null)) !== '';
        const who = userWords(ctx.turnCtx.address);
        const notGone = unsent ? ` Your reply has not gone to ${who} yet: [no-reply] sends it as written; otherwise write the ` +
          `complete corrected answer, which replaces it.` : '';
        const steer = standingStateClaim !== null ? (
          // Check before asserting. The round ends with [no-reply] or a correction, and is bounded to that
          // answer so it does not pick up other work.
          `[System] Your reply told ${userWords(ctx.turnCtx.address)} what is currently scheduled or owed ('${quoted}'), ` +
          `but nothing this turn read the board, so that came from memory rather than from a row. ` +
          `Check it before you assert it: work_update(action="list") for the live tracker, plus ` +
          `calendar_agenda if you named a calendar event. ` +
          (unsent
            ? `If every line matches what the board actually holds, end the turn with [no-reply].${notGone} And `
            : `${userWords(ctx.turnCtx.address, true)} already has your reply, so do ` +
              `not say it again: if every line matches what the board actually holds, end the turn ` +
              `with [no-reply]; if a line is wrong, send ${userWords(ctx.turnCtx.address)} only that correction, starting with "Correction:", in a line or ` +
              `two, without repeating the lines that were right: `) +
          `a row that is abandoned, closed, or was never created is not "on deck" and will not fire. This round is for checking THAT ` +
          `answer: do not pick up new work you were not asked for.`
        ) : standingPromise ? (
          `[System] Your reply made a STANDING promise to ${userWords(ctx.turnCtx.address)} ('${quoted}'), a commitment ` +
          `about every future occasion, but nothing durable was written this turn, so nothing ` +
          `will carry it out. A promise that lives only in this conversation does not survive a ` +
          `session reset. Either record what you can actually deliver where it will be kept ` +
          `(vault_remember with verbatim:true and pin:true for a standing instruction; work_open ` +
          `for a tracked task or a scheduled reminder), or ${unsent ? 'say in your answer' : `tell ${who}`} honestly what you can ` +
          `and cannot do. Do not repeat the promise without recording it.${notGone}`
        ) : laterPromise ? (
          `[System] Your reply to ${userWords(ctx.turnCtx.address)} promised to follow up later ('${quoted}'), but nothing this turn scheduled it, ` +
          `so nothing will do it. Set it up now with work_open (a scheduled reminder) and end the turn with [no-reply], or ` +
          `${unsent ? 'say in your answer' : `tell ${who} in one line`} that no reminder is set, so the follow-up will not happen by itself. ` +
          `If a reminder for this is already on your board, end the turn with [no-reply].${notGone}`
        ) : (
          `[System] Your reply to ${userWords(ctx.turnCtx.address)} read as a promise to start ('${quoted}') but the turn ` +
          `was about to end with no work done. Do the work NOW with tool calls and deliver the result. If you will not, say so plainly. ` +
          `Only if your reply asked ${userWords(ctx.turnCtx.address)} something and waits for the answer, end the turn with [no-reply]; saying you are starting is not that.`
        );
        // persistEngineSteer files the queue entry and the durable system row; the promise row the
        // user already saw is never deleted.
        state = persistEngineSteer(
          state,
          { agentId, content: steer, turnNumber, floor: 'promise-floor', atLoop: state.loopCount, key: forwardPromise ? 'start' : undefined },
          { broadcast },
        );
        logger.info('v2 promise floor: the reply cleared none of this class\'s receipts; steering the model', {
          agentId, turnNumber, convKey: chosenConvKey,
          floorClass: standingStateClaim !== null ? 'standing-state-claim'
            : standingPromise ? 'standing-promise' : laterPromise ? 'later-promise' : 'forward-promise',
        }, agentId);
        return continueLoop(state); // one more round to actually do the work and deliver
      }
    }
  }

  return proceed(state);
}
