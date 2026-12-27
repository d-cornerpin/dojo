// The model this iteration dials, chosen before the `assemble` step builds the turn once, for it.
// Auto-routed: the locked model mid-task, else the router's pick from the newest rows
// (`router/routing-view.ts`). A pick that cannot hold the agent's instructions and tools is passed over
// before anything is built for it; when none holds, `no-pick-holds.ts` names why.

import { advance, type AgentTurnState } from '../../state.js';
import { createLogger } from '../../../../logger.js';
import { turnContext as turnCtxOf } from '../../../turn-context.js';
import { latchEngineCut } from '../../engine-exit.js';
import { holdsPicture } from '../../../budget-redirect.js';
import { servedIds } from '../../../../memory/served-ask.js';
import type { PromptTurnContext } from '../../../../prompt/assembler.js';

const logger = createLogger('v2-loop');

export interface ModelSelection {
  readonly modelId: string;
  readonly routerTier: string | null;
  /** Picks passed over this iteration; the fallback ladder never offers them again. */
  readonly excludedModels: string[];
}

export interface SelectModelInput {
  readonly agentId: string;
  readonly isAutoRouted: boolean;
  readonly configuredModelId: string;
  /** What the person typed to start this turn (`typedWords`); null on an engine or peer turn. */
  readonly asked: string | null;
  readonly conversationId: string | null;
  readonly turnNumber: number;
  readonly turnContext: PromptTurnContext;
  readonly revertTriggerStampOnAbort: () => void;
}

/** The selection, or the words the owner was told when no pick the router can reach holds the agent. */
export type ModelSelectionOutcome =
  | { readonly state: AgentTurnState; readonly selection: ModelSelection; readonly said?: undefined }
  | { readonly state: AgentTurnState; readonly said: string };

/** A no-pick that set a provider reset ends the turn as a provider error, so its request waits for the reset. */
function heldForReset(agentId: string, state: AgentTurnState): AgentTurnState {
  return turnCtxOf(agentId)?.retryAt ? latchEngineCut(state, 'provider_error') : state;
}

export async function selectModel(stateIn: AgentTurnState, input: SelectModelInput): Promise<ModelSelectionOutcome> {
  const { agentId, isAutoRouted, configuredModelId, turnContext } = input;
  let state = stateIn;
  let modelId = configuredModelId;
  let routerTier: string | null = null;
  const excludedModels: string[] = [];
  let withPicture: boolean | undefined;
  const readView = async () => (await import('../../../../router/routing-view.js'))
    .routingView(agentId, { conversationId: input.conversationId, query: input.asked, servedIds: servedIds(agentId) });
  let logDecision: (() => void) | undefined;   // the Router tab's row, written once the pick that holds is known

  if (isAutoRouted && state.lockedModelId && state.loopCount > 1) {
    modelId = state.lockedModelId;
    routerTier = state.lockedTier;
    logger.info('v2 auto-router: using locked model (mid-task)', { modelId, tier: routerTier }, agentId);
  } else if (isAutoRouted) {
    const [{ decideTier }, selector, view] = await Promise.all([
      import('../../../../router/decide.js'), import('../../../../router/selector.js'), readView(),
    ]);
    // Layered decision (structural rules -> semantic classifier -> keyword fallback), on the newest rows.
    const decision = await decideTier(view, agentId, input.asked);
    routerTier = decision.tier;
    withPicture = view.some((m) => holdsPicture(m.content));
    // After an empty answer the retry goes to another model of the tier when one can take it.
    const emptyOn = state.retriedEmptyResponse ? turnCtxOf(agentId)?.dialledModelId ?? undefined : undefined;
    const selected = (emptyOn && selector.selectModel(decision.tier, agentId, [emptyOn], ['tools'], undefined, undefined, emptyOn, withPicture))
      || selector.selectModel(decision.tier, agentId, undefined, ['tools'], undefined, undefined, undefined, withPicture);
    if (!selected) {
      const { tellOwnerNoPickHolds } = await import('./no-pick-holds.js');
      const said = await tellOwnerNoPickHolds({ agentId, turnNumber: input.turnNumber, tier: routerTier, turnContext, revertTrigger: input.revertTriggerStampOnAbort });
      return { state: heldForReset(agentId, state), said };
    }
    modelId = selected.modelId;
    logger.info(`v2 auto-router: tier=${decision.tier} (${decision.method}) → ${modelId}`, {
      tier: decision.tier, method: decision.method, confidence: Number(decision.confidence.toFixed(3)), modelId, fallbackUsed: selected.fallbackUsed,
    }, agentId);
    // One decision per task; the locked branch above reuses it and is not logged.
    logDecision = () => selector.logRouterDecision(agentId, decision.scores, decision.rawScore, decision.tier, modelId,
      selected.fallbackUsed || modelId !== selected.modelId,
      decision.latencyMs, decision.method, decision.confidence, decision.headVersion, decision.queryPreview);
  }

  if (isAutoRouted) {
    const [{ refusalFor }, { measureAgentToolPayloadTokens }, selector] = await Promise.all([
      import('./reassemble-for-fit.js'), import('../../../../tools/tool-docs.js'), import('../../../../router/selector.js'),
    ]);
    const toolPayloadTokens = await measureAgentToolPayloadTokens(agentId);
    for (let refusal = await refusalFor(agentId, modelId, toolPayloadTokens, turnContext); refusal;
      refusal = await refusalFor(agentId, modelId, toolPayloadTokens, turnContext)) {
      excludedModels.push(modelId);
      withPicture ??= (await readView()).some((m) => holdsPicture(m.content));
      const next = selector.selectModel(routerTier, agentId, excludedModels, ['tools'], undefined, undefined, undefined, withPicture);
      if (!next) {
        const { tellOwnerNoPickHolds } = await import('./no-pick-holds.js');
        const said = await tellOwnerNoPickHolds({ agentId, turnNumber: input.turnNumber, tier: routerTier, turnContext, refusal, revertTrigger: input.revertTriggerStampOnAbort });
        return { state: heldForReset(agentId, state), said };
      }
      logger.warn('v2 auto-router: the pick cannot hold this agent\'s instructions and tools; passed over', { passedOver: modelId, next: next.modelId, tier: routerTier }, agentId);
      modelId = next.modelId;
    }
  }
  logDecision?.();
  state = advance(state, { modelId });
  return { state, selection: { modelId, routerTier, excludedModels } };
}
