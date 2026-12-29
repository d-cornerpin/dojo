// The `execute` step: run each batch of the model's tool calls through `run-one.ts` (gates, once-guard,
// repeat rule, executor, recording), then the tracker accounting and the turn-ending checks.
// The driver advances into this phase itself, so `validate()` runs on the transition.

import type { ToolCall, ToolErrorCode } from '@dojo/shared';
import type { ModelCallResult } from '../../../model.js';
import type { Database } from 'better-sqlite3';
import { clearErrors } from '../../../errors.js';
import { partitionTools } from '../../classifiers/concurrency.js';
import { advance, type AgentTurnState } from '../../state.js';
import { isStopFenced } from '../../../shared-state.js';
import type { TurnContext } from '../../../turn-context.js';
import type { TurnCounterparty } from '../../counterparty.js';
import { anyRepeatRefused } from '../../repeat-rule.js';
import { latchEngineCut } from '../../engine-exit.js';
import { createLogger } from '../../../../logger.js';
import { foldCounts, noCounts, type ExecuteCounts } from './counts.js';
import { runOneToolCall } from './run-one.js';
import { effectsFor } from '../../../tools/index.js';   // already loaded by run-one above: no new edge
import { CANCELLED_BY_STOP } from './stop-race.js';
import { persistXmlFallbackCollapse } from './xml-fallback.js';
import { admitBatchToRoom } from './batch-admission.js';
import { countTrackerWorkThisIteration } from './tracker-counting.js';
import { endAfterGenerator } from './media-words-step.js';
import { runDelegationTurnEnd } from './delegation-exit.js';
import { proceed, requestExit } from '../step-outcome.js';

const logger = createLogger('v2-loop');

/** The phase the driver advances INTO before calling this step. It never writes it. */
export const EXECUTE_PHASE = 'execute' as const;

/** The shape every tool result takes on its way back to the model. */
export interface PendingToolResult {
  toolCallId: string;
  name: string;
  content: string;
  isError: boolean;
  errorCode?: ToolErrorCode;
  missedFile?: true;
  goneFiles?: string[];
  tried?: string;
  contentBlocks?: Array<{ type: string; [key: string]: unknown }>;
  keptWhole?: string;   // the whole result when `content` is its pointer; the recorder keeps it
  sameAs?: string;      // the earlier call's id when `content` is the pointer to its identical result
}
export type TurnToolResult = PendingToolResult;

/** The provider's result shape, imported from the module that owns it so two shapes cannot drift. */
export type ExecuteModelResult = ModelCallResult;

/** Everything the step reads from the driver. */
export interface ExecuteContext {
  readonly agentId: string;
  readonly turnCtx: TurnContext;
  readonly turnNumber: number;
  readonly db: Database;
  readonly agent: { name?: string | null; [key: string]: unknown };
  readonly counterparty: TurnCounterparty;
  readonly chosenConvKey: string | null;
  readonly hasUnansweredUser: boolean;
  readonly triggerRow: { rowid: number } | null;
  readonly triggerWorkId: string | null;
  readonly triggerConversationId: string | null;
  readonly turnStartedAt: string;
  readonly persistRoutingMarker: (label: string) => void;
  /** Both pass by value: their one write is in `postCallClassify`, before this step runs.
   *  `anyToolStartedThisTurn` lives on the turn bag instead because a timer callback reads it. */
  readonly engineStartAckDeliveredThisTurn: boolean;
  readonly deferredDeliveredByAck: boolean;
  readonly startAckArmed: boolean;
  readonly startAckArmedAtMs: number;
  readonly fireStartAckIfOwed: (via: 'timer' | 'first-tool') => Promise<void>;
  /** Produced by `postCallClassify`, in this same iteration. */
  readonly result: ExecuteModelResult;
  readonly messageId: string;
  readonly persistedContent: string | null;
  readonly interAgentTurn: boolean;
  readonly hasXmlFallbackTools: boolean;
  readonly effectiveModelIdForPersist: string;
  /** Passed in, not copied: declared at `loop.ts` module level and read outside this step too. */
  readonly engineStartAckAfterMs: number;
}

/** What the whole response shares across its calls: this step's own scratch, made and used in one run. */
export interface ExecuteScratch {
  state: AgentTurnState;
  readonly onceGuardExecuted: Map<string, string>;
  calledCompleteTask: boolean;
  calledFireAndForgetGen: boolean;
  /** Did a send_to_agent / broadcast_to_group call run this response, and did one go to the agent this turn answers
   *  (refusals never count)? Here, not on `state`: the parallel `runOne` callbacks clobber each other's writes there. */
  sentToAgent: boolean;
  answeredCounterparty: boolean;
  /** What the calls since the last fold counted: beside `state`, for the same clobbering. */
  counted: ExecuteCounts;
}

/** The step's outcome; the proceed arm carries the tool results the driver hands to `postExecution`. */
export type ExecuteOutcome =
  | { readonly directive: 'proceed'; readonly state: AgentTurnState; readonly turnToolResults: TurnToolResult[] }
  | { readonly directive: 'continue'; readonly state: AgentTurnState }
  | { readonly directive: 'exit'; readonly state: AgentTurnState; readonly reason: string };

export async function runExecute(state: AgentTurnState, ctx: ExecuteContext): Promise<ExecuteOutcome> {
  const { agentId, result } = ctx;

  const batches = partitionTools(result.toolCalls);
  const turnToolResults: PendingToolResult[] = [];

  let calledCompleteTask = false;
  let calledFireAndForgetGen = false;
  // Once-per-response guard: a non-idempotent signature (generation, people send) runs at most once per
  // response; a repeat gets a note naming the first run. Repeats across responses belong to the repeat rule.
  const onceGuardExecuted = new Map<string, string>();

  const sc: ExecuteScratch = {
    state, onceGuardExecuted, calledCompleteTask, calledFireAndForgetGen,
    sentToAgent: false, answeredCounterparty: false, counted: noCounts(),
  };
  const runOne = (tc: ToolCall): Promise<PendingToolResult> => runOneToolCall(tc, ctx, sc);

  // Honour a stop between calls: the ones in flight cannot be unsent, the rest never start. Read the run's stop fence, not
  // the raw flag, which reset-session can lift mid-run; the run's own exit path clears it (`shared-state.ts`).
  for (const batch of batches) {
    if (isStopFenced(agentId)) break;
    if (batch.category === 'safe') {
      turnToolResults.push(...await Promise.all(batch.calls.map(runOne)));
      foldCounts(sc);
    } else {
      for (const tc of batch.calls) {
        if (isStopFenced(agentId)) break;
        turnToolResults.push(await runOne(tc));
        foldCounts(sc);
      }
    }
  }
  const stoppedMidBatch = isStopFenced(agentId);
  if (stoppedMidBatch) {
    // Every call the model made has a result, the ones of batches never reached too.
    const answered = new Set(turnToolResults.map((r) => r.toolCallId));
    for (const { id, name } of result.toolCalls) {
      if (!answered.has(id)) turnToolResults.push({ toolCallId: id, name, content: CANCELLED_BY_STOP, isError: true });
    }
  }
  // The response's results are admitted together against the turn's room before anything reads them.
  await admitBatchToRoom(ctx, turnToolResults);
  state = sc.state;
  calledCompleteTask = sc.calledCompleteTask;
  calledFireAndForgetGen = sc.calledFireAndForgetGen;

  // The repeat rule's refusals are read off its own ledger (parallel `runOne` callbacks clobber `state` writes).
  // A mid-batch stop latches engineCut 'stop' (first writer wins): the turn records the owner's stop.
  state = advance(state, {
    toolResults: state.toolResults.concat(turnToolResults.map((r) => ({
      ...r, arguments: result.toolCalls.find((tc) => tc.id === r.toolCallId)?.arguments,
    }))),
    repeatRefusedThisTurn:
      state.repeatRefusedThisTurn || anyRepeatRefused(agentId, ctx.turnCtx),
    sentToAgentThisTurn: state.sentToAgentThisTurn || sc.sentToAgent,
  });
  if (stoppedMidBatch) state = latchEngineCut(state, 'stop');
  // Words beside a call that failed or was refused may claim it worked, so they are no longer the reply and the
  // agent is asked for one. On a live call they were heard already and stay. A held reply
  // that stands was not beside the call: only a later send that reached the person takes its place.
  const failed = turnToolResults.some((r) => r.isError);
  if (state.replyHeld === 'stands' ? Object.values(state.repliedToCounterpartyThisTurn).some(Boolean) : failed && !ctx.turnCtx.phoneStreamFlushedAny) ctx.turnCtx.deferredUserReplyWithTools = null;

  persistXmlFallbackCollapse(ctx, turnToolResults);
  // The words that waited for this batch go now, after its results are stored, and never past a failed call or a stop.
  const heldLine = ctx.turnCtx.heldLine;
  ctx.turnCtx.heldLine = null;
  if (heldLine && !failed && !stoppedMidBatch) state = await heldLine(state);

  clearErrors(agentId);

  // Before the stop's exit: what already ran is on the task's record, whoever ends the turn.
  state = countTrackerWorkThisIteration(state, ctx, turnToolResults, effectsFor);

  if (stoppedMidBatch) {
    // No idle write here: `settleStatus` in `teardown/index.ts` is the one owner of the status.
    return requestExit(state, 'stopped-mid-batch') as ExecuteOutcome;
  }

  // The start line may have gone only now, and the hand-off's exit asks whether it did.
  const delegation = runDelegationTurnEnd(state, { ...ctx, deferredDeliveredByAck: ctx.turnCtx.deferredDeliveredByAck });
  state = delegation.state;
  if (delegation.directive !== 'proceed') return delegation as ExecuteOutcome;

  // complete_task and fire-and-forget generator exits.
  if (calledCompleteTask) {
    logger.info('v2: complete_task called, exiting loop', { agentId }, agentId);
    return requestExit(state, 'complete-task-called') as ExecuteOutcome;
  }
  const generatorExit = endAfterGenerator(state, ctx, calledFireAndForgetGen);
  if (generatorExit) return generatorExit as ExecuteOutcome;
  // On an A2A turn an executed send to the agent it answers is the response, so the turn ends. After a send to any
  // other agent it goes on: the agent may still have to answer, or to name that send's thread as its hand-off.
  if (sc.answeredCounterparty) {
    logger.info('v2: A2A reply sent, exiting loop (send_to_agent is the response)', { agentId }, agentId);
    return requestExit(state, 'a2a-reply-sent') as ExecuteOutcome;
  }

  return { ...proceed(state), turnToolResults } as ExecuteOutcome;
}
