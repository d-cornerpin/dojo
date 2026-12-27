// Standing filters and cost estimate shared by the selector and `standardTierChain`: same models offered.

import { createLogger } from '../logger.js';
import { getDb } from '../db/connection.js';
import { mayDialProvider } from '../providers/billing-breaker.js';
import { isRateLimited } from './rate-limits.js';
import { getModelCapabilities } from '../services/capabilities.js';
import { exceededBudget, costsNothing } from '../costs/spend.js';
import { TIER_FALLBACK, getTierModels, type TierModelRow } from './tier-chain.js';
import { passesMainModelFloor } from '../agent/main-model-floor.js';

const logger = createLogger('selector');

export function estimateRequestCost(model: Pick<TierModelRow, 'input_cost_per_m' | 'output_cost_per_m'>, inTok = 2000, outTok = 1000): number {
  // An unknown (NULL) price counts as $0, as the biller records it.
  return ((model.input_cost_per_m ?? 0) * inTok + (model.output_cost_per_m ?? 0) * outTok) / 1_000_000;
}

/** A model's price per request by the one estimate; a local or free model, or one not found, is $0. */
export function requestPrice(modelId: string, inTok = 2000, outTok = 1000): number {
  const row = getDb().prepare('SELECT input_cost_per_m, output_cost_per_m FROM models WHERE id = ?').get(modelId) as TierModelRow | undefined;
  return !row || costsNothing(modelId) ? 0 : estimateRequestCost(row, inTok, outTok);
}

/** A model whose abilities are not known is taken to see. */
export const mayBeAbleToSee = (modelId: string): boolean => {
  const caps = getModelCapabilities(modelId);
  return caps.length === 0 || caps.includes('vision');
};

export type RoutedSkip = 'provider_down' | 'capability' | 'rate_limit' | 'budget' | 'excluded' | 'too_small';

/** Why the standing filters turn a candidate away; `null` when they do not. `provider_down` comes last, so it means
 *  the model would do if its provider were not stopped. */
export function standingSkip(model: TierModelRow, required: string[], agentId?: string): RoutedSkip | null {
  if (required.includes('tools') && !passesMainModelFloor(model.model_id, agentId)) return 'too_small';   // an agent turn, judged at the agent's own floor

  if (required.length > 0) {
    const caps = getModelCapabilities(model.model_id);
    // A model with no capability data passes: a missing probe must not block selection.
    if (caps.length > 0 && required.some(req => !caps.includes(req as never))) {
      logger.debug('Model lacks required capabilities, skipping', {
        modelId: model.model_id, required, caps,
      }, agentId);
      return 'capability';
    }
  }

  if (isRateLimited(model.model_id)) {
    logger.debug('Model rate-limited, skipping', { modelId: model.model_id }, agentId);
    return 'rate_limit';
  }
  // An open breaker (out of money, a refused key, a model the account may not use): it would only cost a refusal.
  if (!mayDialProvider(model.provider_id, model.model_id)) {
    logger.debug('Model skipped: it or its provider is circuit-broken (permanent failure)', {
      modelId: model.model_id, providerId: model.provider_id,
    }, agentId);
    return 'provider_down';
  }
  return null;
}

/** An auto agent's standard-tier walk (its own model for summaries): same order, standing filters and budget. */
export const standardTierChain = (agentId = ''): string[] => [...new Set(TIER_FALLBACK.standard.flatMap(getTierModels)
  .filter((m) => standingSkip(m, [], agentId || undefined) === null && exceededBudget(agentId, requestPrice(m.model_id)) === null)
  .map((m) => m.model_id))];
