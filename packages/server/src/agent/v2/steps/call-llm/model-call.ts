// The model call: the retry-and-fallback ladder, the streaming sinks, and the turn's only two abandon
// exits (stop, preempt). A module cannot return from its caller, so each is an `abandonTurn(...)` the
// driver honours by returning, past finalize (after a Stop, only when no answer was finished before it).

import type { ModelCallParams } from '../../../model.js';

type ModelMessage = ModelCallParams['messages'][number];
import { callModel, getContextWindow } from '../../../model.js';
import { STREAM_IDLE_TIMEOUT_CODE, STREAM_NO_FINISH_CODE } from '../../../stream-patience.js';
import { isLooped, MODEL_TEXT_LOOP_CODE, MODEL_TEXT_LOOP_ERROR } from '../../text-loop.js';
import { advance, type AgentTurnState } from '../../state.js';
import { abandonTurn, type StepOutcome } from '../step-outcome.js';
import { latchEngineCut } from '../../engine-exit.js';
import { isOutputCut } from '../../classifiers/output.js';
import { broadcast } from '../../../../gateway/ws.js';
import { isStopFenced, preemptedAgents } from '../../../shared-state.js';
import { isBareNoReplySentinel, stripMoodMarker, stripNoReplySentinel } from '@dojo/shared';
import { noteDeclaredSecretsFromToolCalls, redactHandedCredentials } from '../../../../credentials/secret-fields.js';
import { revetOpenAskTitles } from '../../../../work/ask-title.js';
import { AgentError } from '../../../errors.js';
import { holdsPicture } from '../../../budget-redirect.js';
import type { TurnContext } from '../../../turn-context.js';
import type { TurnCounterparty } from '../../counterparty.js';
import type { PromptTurnContext } from '../../../../prompt/assembler.js';
import { reassembleForFitIfNeeded, estimateAssembledArrayTokens } from './reassemble-for-fit.js';
import { enforceModelCapabilities } from './vision-gate.js';
import { forgetTurnArray } from './append-only-turn.js';
import { SystemPromptTooLargeError } from '../../../../memory/budget.js';
import { isRowLabelOnly, stripLeadingTimeStamp } from '../../../../memory/message-stamp.js';
import { insertMessageIfAbsent } from '../../../../memory/message-store.js';
import { turnAnswersSpokenRequest } from '../../../../memory/served-ask.js';
import { ownOutputBroadcast } from '../../../interagent-broadcast.js';
import { wordsToStore } from '../../reply-words.js';
import { sanitizeForSpeech } from '../../../../voice/text-sanitize.js';
import { parseDeliveryCue } from '../../../../voice/cue-parser.js';
import { freeFallbackDown } from './free-fallback-down.js';
import { createLogger } from '../../../../logger.js';

const logger = createLogger('v2-loop');

export interface ModelCallInputs {
  readonly agentId: string;
  readonly turnCtx: TurnContext;
  readonly turnNumber: number;
  readonly messageId: string;
  readonly messages: ModelMessage[];
  readonly systemPrompt: string;
  readonly isAutoRouted: boolean;
  readonly isA2ATurn: boolean;
  readonly excludedModels: string[];
  readonly revertTriggerStampOnAbort: () => void;
  readonly routerTier: string | null;
  readonly counterparty: TurnCounterparty;
  readonly volatileFrom: number | undefined;
  readonly assemblyTurnContext: PromptTurnContext;
  /** The FIRST attempt sends this (append-only); a retry, fallback or re-fit sends `messages`. */
  readonly firstSend?: ModelMessage[];
  /** The stable region of `firstSend`. */
  readonly firstSendStableUntil?: number;
  /** `messages` as the first pick sees it, for a second try on that pick. */
  readonly seen?: { readonly messages: ModelMessage[]; readonly volatileFrom: number | undefined };
}

/** Either the turn is abandoned, or a result and the (possibly fallen-back) model id. */
export type ModelCallResultOrAbandon =
  | { readonly abandoned: StepOutcome }
  | { readonly abandoned?: undefined; readonly state: AgentTurnState; readonly result: Awaited<ReturnType<typeof callModel>>; readonly modelId: string };

export async function callWithRetryAndFallback(
  stateIn: AgentTurnState,
  modelIdIn: string,
  input: ModelCallInputs,
): Promise<ModelCallResultOrAbandon> {
  const {
    agentId, turnCtx, messageId, isAutoRouted, isA2ATurn, excludedModels,
    revertTriggerStampOnAbort, routerTier, counterparty, assemblyTurnContext,
  } = input;
  let state = stateIn;
  let modelId = modelIdIn;
  // A fallback pick may need the array re-fitted; later attempts read these locals, never `input`'s.
  let messages = input.messages;
  let systemPrompt = input.systemPrompt;
  let volatileFrom = input.volatileFrom;
  // What this attempt sends: `messages`, or a copy without the pictures a fallback model cannot see.
  let dialled = input.seen ?? { messages, volatileFrom };
  // Auto-routed: up to three models. Fixed: one attempt, plus one same-model retry after a stream abort.
  const maxAttempts = isAutoRouted ? 3 : 2;
  let result: Awaited<ReturnType<typeof callModel>> | undefined;
  let callSucceeded = false;

  // The turn's one stop-abandon, with three reasons, so this file holds exactly two `abandonTurn` calls
  // (this and the preempt): a new checkpoint adds a reason, never a call. No idle write here, teardown
  // owns it. The `stop` latch records the owner's press, not the model choosing silence.
  const abandonForStop = (reason: 'stopped-before-call' | 'stopped-mid-call' | 'stopped-after-call'): { abandoned: StepOutcome } => {
    return { abandoned: abandonTurn(latchEngineCut(state, 'stop'), reason) };
  };
  // A model repeating itself gets no answer, however the cut reaches the ladder: mid-stream or handed back whole.
  const loopCutAnswer = () => new AgentError(`${MODEL_TEXT_LOOP_ERROR}: the answer was cut`, agentId, { code: MODEL_TEXT_LOOP_CODE, retryable: true });
  /** The chat pair that discards the half-written bubble: close the open chunk, then retract it. */
  const retractTheText = (): void => {
    broadcast({ type: 'chat:chunk', agentId, messageId, content: '', done: true });
    broadcast({ type: 'chat:retract', agentId, messageId });
  };
  /** A person spoke over a spoken answer: the words so far stay in the chat and the history. They are not noted
   *  as the turn's answer, so the request stays open. Unspoken words go. */
  const keepTheSpokenWords = async (said: string): Promise<void> => {
    const content = turnAnswersSpokenRequest(agentId) ? wordsToStore(agentId, stripNoReplySentinel(said)) : null;
    if (!content) return retractTheText();
    const writtenBy = turnCtx.dialledModelId ?? modelId;
    const row = insertMessageIfAbsent({ id: messageId, agentId, role: 'assistant', content, modelId: writtenBy, turnNumber: input.turnNumber });
    broadcast(ownOutputBroadcast({
      interAgentTurn: false, agentId, agentName: null, id: messageId, role: 'assistant', content, modelId: writtenBy,
      createdAt: row?.createdAt ?? new Date().toISOString(), conversationId: turnCtx.conversationId ?? null,
    }));
    broadcast({ type: 'chat:chunk', agentId, messageId, content: '', done: true, modelId: writtenBy });
  };

  /** A copy of `array` for `pick`: pictures it cannot see are described or named, and the tail's start follows. */
  const seenBy = async (pick: string, array: ModelMessage[], tailFrom: number | undefined): Promise<typeof dialled> => {
    const copy = [...array];
    const nudgeAt = await enforceModelCapabilities(agentId, pick, copy);
    return { messages: copy, volatileFrom: nudgeAt !== undefined && tailFrom !== undefined && nudgeAt < tailFrom ? tailFrom + 1 : tailFrom };
  };

  /** A failed attempt's unsent speech and the streamed latch go, so the next one speaks from its first word. */
  const dropUnsentSpeech = (): void => {
    if (!turnCtx.phoneStreamCallSid) return;
    turnCtx.phoneStreamBuffer.takeRaw(); turnCtx.phoneStreamFlushedAny = false; turnCtx.phoneStreamSaid.length = 0;
  };

  // One answer keeps the generation its FIRST handed part saw, across every attempt: words the model
  // writes after a barge-in stay stamped with the silenced generation, and the drain already drops them.
  let answerGeneration: number | undefined;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    // Read the stop fence right before the dial: a recorded stop never dials, and in flight `callModel`'s
    // stop-linked controller aborts the fetch. The controller below also mutes an abandoned stream's sinks.
    const beforeCall = isStopFenced(agentId) ? abandonForStop('stopped-before-call') : null;
    if (beforeCall) return beforeCall;

    turnCtx.retryAt = null;   // a reset an earlier attempt met never labels this one
    const abortController = new AbortController();
    let loopCut = false; let streamed = ''; let checkedAt = 0;
    /** A stream that has looped is cut where it stands: the half-written bubble is retracted, the sentences
     *  still waiting for a phone caller go with it, and the ladder's signal stops the model. */
    const cutTheStream = (): void => {
      loopCut = true;
      retractTheText();
      if (turnCtx.phoneStreamCallSid) void import('../../../../twilio/call-session.js')
        .then(({ getCallSession }) => getCallSession(turnCtx.phoneStreamCallSid as string)?.dropQueuedSpeech());
      abortController.abort();
    };
    // One lookup of the call module serves every part of this attempt, so parts handed at once
    // never race a mocked module with the real one.
    let callModule: Promise<typeof import('../../../../twilio/call-session.js')> | undefined;
    /** Hand one part of the answer to the live call without waiting; the turn's end reads what each came to. */
    const handToCall = (raw: string): void => {
      // An echoed time stamp opens the reply, so only the first spoken part carries it.
      const part = (turnCtx.phoneStreamFlushedAny ? raw : stripLeadingTimeStamp(raw)).trim();
      if (!part) return;
      // Set before the async enqueue, or the turn-end check could read false and replay the reply.
      // Safe: `ended` is a one-way latch, so a session live at turn end was live when parts queued.
      turnCtx.phoneStreamFlushedAny = true;
      const before = turnCtx.phoneStreamSaid.at(-1);
      turnCtx.phoneStreamSaid.push((async () => {
        try {
          // A part with nothing to say (a lone emoji) was heard when the part before it was.
          if (before && !sanitizeForSpeech(part).trim()) return await before ? part : '';
          const { getCallSession } = await (callModule ??= import('../../../../twilio/call-session.js'));
          const session = getCallSession(turnCtx.phoneStreamCallSid as string);
          if (!session || session.isEnded() || abortController.signal.aborted) return '';
          answerGeneration ??= session.getSpeechGeneration();
          return await session.queueAgentSay(part, answerGeneration) ? part : '';
        } catch { return ''; /* best effort; one-shot fallback runs at turn end */ }
      })());
    };
    if (attempt > 0) forgetTurnArray(turnCtx);

    const forceReply = turnCtx.forceReplyPending;
    try {
      result = await callModel({
        agentId,
        modelId,
        messages: attempt === 0 && input.firstSend ? input.firstSend : dialled.messages,
        stableUntil: attempt === 0 && input.firstSend ? input.firstSendStableUntil : dialled.volatileFrom,
        systemPrompt,
        // The budget redirect inside `callModel` dials a free model this array was not sized for; re-fit it.
        refitFor: async (pick) => {
          const r = await reassembleForFitIfNeeded({ agentId, modelId: pick, messages, systemPrompt, volatileFrom, assemblyTurnContext });
          const fitted = await seenBy(pick, r?.messages ?? messages, r?.volatileFrom ?? volatileFrom);
          if (!r && fitted.messages.every((m, i) => m === dialled.messages[i])) return null;
          forgetTurnArray(turnCtx);
          return { messages: fitted.messages, systemPrompt: r?.systemPrompt ?? systemPrompt, stableUntil: fitted.volatileFrom };
        },
        outputRoomAsk: state.outputTokensEscalated,
        purpose: 'agent_turn',
        routerTier: routerTier ?? undefined,
        abortSignal: abortController.signal,
        // The budget redirect's next free model starts from the first word, like any other next attempt.
        onDiscard: () => {
          if (streamed && !loopCut) retractTheText();
          dropUnsentSpeech();
          streamed = ''; checkedAt = 0;
        },
        // The required reply is not streamed: it is shown once, when it is persisted.
        forceReply,
        onChunk: forceReply ? undefined : (chunk) => {
          if (abortController.signal.aborted) return;
          // One rule, read every 60 new characters of this answer: a repeated sentence ends it here.
          streamed += chunk;
          if (streamed.length - checkedAt >= 60) {
            checkedAt = streamed.length;
            if (isLooped(streamed)) {
              cutTheStream();
              return;
            }
          }
          // Agent-to-agent reply text is never streamed into the owner's chat, wordy or not; the client hides their reasoning and tool frames (`turnKind`) outside wordy mode.
          if (!isA2ATurn && counterparty.kind !== 'agent') {
            broadcast({
              type: 'chat:chunk',
              agentId,
              messageId,
              content: chunk,
              at: streamed.length - chunk.length,
              done: false,
            });
          }
          // Phone call: flush finished sentences to the call's TTS queue, so audio starts early. The buffer
          // cuts only where markdown is balanced; the call cleans each part at its own door.
          if (turnCtx.phoneStreamCallSid) {
            for (const raw of turnCtx.phoneStreamBuffer.pushSentencesRaw(chunk)) handToCall(raw);
          }
        },
        onReasoningChunk: (chunk) => {
          if (abortController.signal.aborted) return;
          broadcast({
            type: 'chat:reasoning_chunk',
            agentId,
            messageId,
            content: chunk,
            done: false,
          });
        },
      });
      callSucceeded = true;
      // The stop fence on the success path: a stop pressed after the stream ended keeps the reply from being
      // persisted or broadcast. A stop after the row is persisted deletes nothing; the person keeps it.
      if (isStopFenced(agentId)) {
        if (streamed && !loopCut) retractTheText();
        return abandonForStop('stopped-after-call');
      }
      // Cut mid-stream, handed back whole and looped, or cut at the cap with a looped tool call: no answer either way.
      if (!loopCut && streamed && isLooped(result.content)) cutTheStream();
      const callArgumentText = result.toolCalls.map((call) => Object.values(call.arguments).filter((v) => typeof v === 'string').join('')).join('');
      if (loopCut || isLooped(result.content) || (isOutputCut(result.stopReason) && isLooped(callArgumentText))) throw loopCutAnswer();
      // A mood mark or delivery cue is no word: alone it is an empty answer, with [no-reply] that choice. A lone echoed stamp stays.
      const words = isRowLabelOnly(result.content) ? result.content : parseDeliveryCue(stripMoodMarker(result.content)).body.trim();
      if (!words || isBareNoReplySentinel(words)) result.content = words;
      if (streamed && !words && result.toolCalls.length === 0) retractTheText();
      // The last words wait for no one, as dashboard voice proves: the call hears the rest of the buffer the
      // moment the answer ends, not at turn end behind the reply checks. A required reply was never streamed,
      // so its own text is the rest; a turn that ends `[no-reply]` strips to nothing and keeps the latch down.
      if (turnCtx.phoneStreamCallSid) {
        handToCall(redactHandedCredentials(agentId, stripNoReplySentinel(streamed ? turnCtx.phoneStreamBuffer.takeRaw() : result.content)));
      }
      break;
    } catch (err) {

      // Read the stop flag, never clear it (`runtime.ts` owns it); the preempt is consumed so the wakeup fires.
      if (isStopFenced(agentId)) {
        if (streamed && !loopCut) retractTheText();
        return abandonForStop('stopped-mid-call');
      }
      if (preemptedAgents.has(agentId)) {
        preemptedAgents.delete(agentId);
        logger.info('v2 run preempted, queued wakeup will fire', {}, agentId);
        if (streamed && !loopCut) await keepTheSpokenWords(streamed);
        return { abandoned: abandonTurn(latchEngineCut(state, 'preempt'), 'preempted-mid-call') };
      }
      // Words this attempt showed in the chat have no answer behind them now: retract them once, so no
      // retry, fallback or give-up below leaves the half answer standing in the bubble.
      if (streamed && !loopCut) retractTheText();
      if (loopCut) err = loopCutAnswer();   // a cut stream leaves its own error behind, whatever the abort surfaced

      // Fixed model: a stalled or cut answer nothing spoke, and a provider server error,
      // overload or dropped connection that arrived before any text. A declared first-chunk timeout deliberately does not
      // match: a cold re-dial would rerun the whole prompt and hit the same bound.
      if (!isAutoRouted) {
        const code = err instanceof AgentError ? err.code : undefined;
        const cls = err instanceof AgentError ? err.provider?.class : undefined;
        const sameModelAgain = ((code === STREAM_IDLE_TIMEOUT_CODE || code === STREAM_NO_FINISH_CODE || code === MODEL_TEXT_LOOP_CODE) && !turnCtx.phoneStreamFlushedAny)
          || ((cls === 'server' || cls === 'overloaded' || cls === 'network') && streamed.length === 0);
        if (attempt < maxAttempts - 1 && sameModelAgain) {
          logger.warn('v2: no answer yet; retrying the same model once on a fresh connection', {
            attempt, modelId, reason: cls ?? code,
          }, agentId);
          // Phone: the retry speaks from the first word, so the abandoned attempt's unspoken fragment goes.
          dropUnsentSpeech();
          continue;
        }
        revertTriggerStampOnAbort(); // model call failed with no answer, re-arm the ask
        throw err;
      }
      if (attempt >= maxAttempts - 1) {
        revertTriggerStampOnAbort(); // model call failed with no answer, re-arm the ask
        throw freeFallbackDown(err, agentId, routerTier ?? 'standard', [...excludedModels, modelId]);
      }

      excludedModels.push(modelId);
      // Clear model lock so fallback can pick a different model.
      state = advance(state, { lockedModelId: null, lockedTier: null });
      const { selectModel } = await import('../../../../router/selector.js');
      const fallbackTier = routerTier ?? 'standard';
      // Every pick of this retry is judged on fit against the array in hand (unless `fit` is false), and never
      // takes a model priced above the one that failed.
      const pick = (fit = true): ReturnType<typeof selectModel> => selectModel(fallbackTier, agentId, excludedModels, ['tools'],
        fit ? estimateAssembledArrayTokens(systemPrompt, messages) : undefined, fit ? getContextWindow : undefined, modelId, messages.some((m) => holdsPicture(m.content)));
      const tooSmallToHold: string[] = [];
      let fallback = pick();

      if (!fallback) {
        // Rescue: when the fit filter empties the pick, select ignoring fit and re-fit that candidate; one
        // whose window cannot hold the prompt and tools is excluded and the next tried, bounded.
        for (let rescue = 0; rescue < 8 && !fallback; rescue++) {
          const fitExcluded = pick(false);
          if (!fitExcluded) break;
          let reassembly: Awaited<ReturnType<typeof reassembleForFitIfNeeded>>;
          try {
            reassembly = await reassembleForFitIfNeeded({
              agentId, modelId: fitExcluded.modelId, messages, systemPrompt, volatileFrom, assemblyTurnContext,
              anotherPickMayFollow: true,
            });
          } catch (refitErr) {
            if (!(refitErr instanceof SystemPromptTooLargeError)) throw refitErr;
            excludedModels.push(fitExcluded.modelId);
            tooSmallToHold.push(fitExcluded.modelId);
            continue;
          }
          if (reassembly) {
            messages = reassembly.messages;
            systemPrompt = reassembly.systemPrompt;
            volatileFrom = reassembly.volatileFrom;
          }
          // Select again with the new estimate: the smaller array may now fit a higher-priority candidate.
          fallback = pick();
          if (!fallback) break;
        }
      }

      // Every fallback pick is re-fitted to its own window before the dial; one that cannot hold the prompt
      // and tools is excluded and the fit-aware selection asked again, bounded.
      for (let pickTry = 0; fallback && pickTry < 8; pickTry++) {
        try {
          const refit = await reassembleForFitIfNeeded({
            agentId, modelId: fallback.modelId, messages, systemPrompt, volatileFrom, assemblyTurnContext,
            anotherPickMayFollow: true,
          });
          if (refit) {
            messages = refit.messages;
            systemPrompt = refit.systemPrompt;
            volatileFrom = refit.volatileFrom;
          }
          break;
        } catch (refitErr) {
          if (!(refitErr instanceof SystemPromptTooLargeError)) throw refitErr;
          excludedModels.push(fallback.modelId);
          tooSmallToHold.push(fallback.modelId);
          fallback = pick();
        }
      }

      if (!fallback) {
        logger.error('v2 auto-router: no fallback models available', {
          failedModel: modelId, tier: fallbackTier, excludedModels, attempt,
        }, agentId);
        revertTriggerStampOnAbort(); // all fallbacks exhausted, no answer, re-arm the ask
        // Out of candidates because none could hold the agent: say so, keeping the code recovery reads.
        if (tooSmallToHold.length > 0) {
          const named = `No model this agent could fall back to can hold this agent's instructions and tools `
            + `(${tooSmallToHold.join(', ')}: window too small) after ${modelId} failed: `
            + (err instanceof Error ? err.message : String(err));
          throw err instanceof AgentError
            ? new AgentError(named, agentId, { code: err.code, retryable: err.retryable, provider: err.provider, preDialRefusal: err.preDialRefusal, cause: err })
            : new Error(named, { cause: err });
        }
        throw freeFallbackDown(err, agentId, fallbackTier, [...excludedModels, modelId]);
      }
      logger.warn(`v2 auto-router: ${modelId} failed → falling back to ${fallback.modelId}`, {
        failedModel: modelId,
        fallbackModel: fallback.modelId,
        tier: routerTier,
        error: err instanceof Error ? err.message.slice(0, 100) : String(err),
      }, agentId);
      // Phone: drop the failed stream's unsent tail and the streamed latch before the fallback. A rare
      // duplicate (partial plus full one-shot) beats a caller without the answer; queued audio stays.
      dropUnsentSpeech();
      dialled = await seenBy(fallback.modelId, messages, volatileFrom);
      modelId = fallback.modelId;
      state = advance(state, { modelId });
    }
  }

  if (!callSucceeded || !result) {
    // Unreachable in practice: the loop breaks on success or throws; the ask is re-armed at those throws.
    revertTriggerStampOnAbort();
    throw new AgentError('Model call failed after all attempts', agentId, { code: 'MODEL_CALL_FAILED' });
  }

  // A required reply that wrote words ends the turn's work, so a call beside them never runs; with no words, its calls run.
  if (turnCtx.forceReplyPending && result.content.trim()) result = { ...result, toolCalls: [] };
  turnCtx.forceReplyPending = false;

  // Learn declared secrets once, before any persist, index or broadcast; stored copies get the sentinel.
  noteDeclaredSecretsFromToolCalls(agentId, result.toolCalls);
  // A value is first learned here, so ask titles minted before it are re-vetted (`work/ask-title.ts`).
  revetOpenAskTitles(agentId);

  // Extra output room is for the one retry: a call not cut off has spent it; one cut off again keeps the
  // mark, telling the ladder the room was already given.
  if (state.outputTokensEscalated > 0 && !isOutputCut(result.stopReason)) state = advance(state, { outputTokensEscalated: 0 });
  return { state, result, modelId };
}
