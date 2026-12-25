// The transports' shared catch-side bookkeeping for a failed model call, kept apart from
// `caller-stop.ts` so that module's caller-stopped question stays import-free.

import { createLogger } from '../logger.js';
import { recordProviderError } from '../gateway/routes/services.js';
import { noteProviderFailure } from '../providers/billing-breaker.js';
import { holdModelAfterFailure } from '../router/rate-limits.js';
import type { ProviderErrorFacts } from './provider-error.js';
import { callerStopped, stopReason } from './caller-stop.js';
import { recordCost } from '../costs/tracker.js';
import { CHARS_PER_TOKEN } from '../memory/budget.js';

const logger = createLogger('model');
const summarizeLog = createLogger('memory-summarize');   // the same tag the summary call's own lines carry

/** What a genuine failure records about the call itself: the router passes this model over for the rest of the request being served, and the provider's error tally hears of it. */
export function recordFailedCall(o: { providerId: string; agentId: string; modelId: string; facts?: ProviderErrorFacts; code?: string }): void {
  holdModelAfterFailure(o.agentId, o.modelId, o.facts, o.code);
  recordProviderError(o.providerId);
}

/** A genuine failure marks the provider unhealthy and logs `<what> failed`; best-effort utility
 *  calls WARN, others ERROR. A call its caller stopped marks nothing: a stop is not a failure. */
export function settleFailedCall(
  what: string, message: string, detail: Record<string, unknown>,
  o: { providerId: string; agentId: string; modelId: string; signal?: AbortSignal; bestEffort?: boolean; facts?: ProviderErrorFacts; code?: string },
): void {
  if (o.signal && callerStopped(o.signal)) {
    logger.info(`${what} stopped by its caller (${stopReason(o.signal)}): ${message}`, detail, o.agentId);
    return;
  }
  recordFailedCall(o);
  noteProviderFailure(o.providerId, message, o.agentId, o.facts, o.modelId);   // permanent refusals open the breaker; passing ones are ignored
  logger[o.bestEffort ? 'warn' : 'error'](`${what} failed: ${message}`, { ...detail, bestEffort: o.bestEffort ?? false }, o.agentId);
}

/** What a call the provider accepted and then lost cost: priced by the one `recordCost`, with no latency (a stall is
 *  no measure of a call's length) and no estimate beside it (calibration never reads a cut row). */
export function recordCutCallCost(p: { agentId: string; modelId: string; providerId: string; purpose?: string; routerTier?: string;
  inputTokens: number; inputIsEstimate: boolean; cacheReadTokens?: number; cacheCreationTokens?: number; cacheCreation1hTokens?: number; outputChars: number }): void {
  try {
    recordCost({ agentId: p.agentId, modelId: p.modelId, providerId: p.providerId, inputTokens: p.inputTokens,
      outputTokens: Math.ceil(p.outputChars / CHARS_PER_TOKEN), requestType: p.routerTier ?? p.purpose ?? 'completion',
      callPurpose: p.purpose, cacheReadTokens: p.cacheReadTokens, cacheCreationTokens: p.cacheCreationTokens, cacheCreation1hTokens: p.cacheCreation1hTokens,
      inputTokensEstimated: p.inputIsEstimate });
  } catch { /* a cost row never turns one failure into another */ }
}

/** Logs a failed summary call; a caller-stopped one is the caller's decision, not the writer's failure. The breaker hears of the failure in `settleFailedCall`, once. */
export function noteSummaryCallFailed(o: {
  modelId: string; message: string; agentId: string;
  depth: number; targetTokens: number; abortSignal?: AbortSignal;
}): void {
  const { modelId, message, agentId, depth, targetTokens, abortSignal } = o;
  if (abortSignal && callerStopped(abortSignal)) {
    summarizeLog.info(`Summary call stopped by its caller (${stopReason(abortSignal)})`, { modelId, depth, targetTokens }, agentId);
    return;
  }
  summarizeLog.error('SUMMARY_REFUSED summarization model call failed', { error: message, depth, targetTokens }, agentId);
}
