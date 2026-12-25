import { utilityDial, utilityOutputCap } from './utility-dial.js';

// Reserve only what the declared dial may emit (cap, or an ask up to model max); null = reserve untouched.
export function utilityBoundaryOutputTokens(
  purpose: string | null | undefined,
  modelMaxOutputTokens: number,
  callerTargetTokens?: number | null,
  outputRoomAsk?: number | null,
): number | null {
  const dial = utilityDial(purpose);
  if (!dial) return null;
  const asked = Math.min(Math.max(0, outputRoomAsk ?? 0), modelMaxOutputTokens > 0 ? modelMaxOutputTokens : 0);
  return Math.max(utilityOutputCap(dial, callerTargetTokens), asked);
}

/** The output limit to put on the wire: a short job's own stated cap (a job with no latency budget would
 *  rather be slow than cut). It binds only a model that will not reason first: a thinking model, or one
 *  whose abilities are unknown, would spend a small cap before it answered. */
export function utilitySentOutputTokens(
  everyday: number,
  model: { maxOutputTokens: number; capabilities: string[] },
  reasoningOff: boolean,
  ask: { purpose?: string | null; outputRoomAsk?: number | null },
): number {
  const quiet = reasoningOff || (model.capabilities.length > 0 && !model.capabilities.includes('thinking'));
  const cap = quiet && utilityDial(ask.purpose)?.latencyBudgetMs ? utilityBoundaryOutputTokens(ask.purpose, model.maxOutputTokens, null) : null;
  // Extra room that was asked for is already bounded by `everyday`, which may pass the model's plain max.
  return cap === null ? everyday : Math.min(everyday, Math.max(cap, ask.outputRoomAsk ?? 0));
}
