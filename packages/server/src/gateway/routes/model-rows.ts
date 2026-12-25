import type { Provider, Model, ThinkingLevel } from '@dojo/shared';
import { getDb } from '../../db/connection.js';
import { contextWindowFromRow } from '../../agent/model.js';
import { contractForModel } from '../../agent/model-contract.js';
import { HELPER_MIN_WINDOW, notForAgentsReasonOf, refuseNonChatModelOf } from '../../agent/main-model-floor.js';
import { modelPriceUnknown } from '../../costs/tracker.js';
import { getModelCapabilities, usableCapabilities } from '../../services/capabilities.js';

export function rowToProvider(row: Record<string, unknown>): Provider {
  return {
    id: row.id as string,
    name: row.name as string,
    type: row.type as Provider['type'],
    baseUrl: row.base_url as string | null,
    authType: row.auth_type as Provider['authType'],
    behavesLike: (row.behaves_like ?? null) as Provider['behavesLike'],
    // Read back as stored: a row read through an old path may lack these columns, and `?? null` says
    // "declared nothing" rather than inventing a number.
    firstChunkTimeoutMs: typeof row.first_chunk_timeout_ms === 'number' ? row.first_chunk_timeout_ms : null,
    streamIdleTimeoutMs: typeof row.stream_idle_timeout_ms === 'number' ? row.stream_idle_timeout_ms : null,
    prefillTokensPerSec: typeof row.prefill_tokens_per_sec === 'number' ? row.prefill_tokens_per_sec : null,
    isValidated: Boolean(row.is_validated),
    validatedAt: row.validated_at as string | null,
    hostRamGb: typeof row.host_ram_gb === 'number' ? row.host_ram_gb : null,
    createdAt: row.created_at as string,
    updatedAt: row.updated_at as string,
  };
}

/** The thinking levels this model's wire accepts, from the one model contract. Empty: no level control. */
export function thinkingLevelsForRow(row: Record<string, unknown>): ThinkingLevel[] {
  try {
    // A list row already carries the joined provider; a lone row asks for it here.
    const provider = 'joined_provider_id' in row
      ? (row.joined_provider_id === null ? null : { base_url: row.joined_provider_base_url as string | null, behaves_like: row.joined_provider_behaves_like as string | null })
      : getDb().prepare('SELECT base_url, behaves_like FROM providers WHERE id = ?')
          .get(row.provider_id as string) as { base_url: string | null; behaves_like: string | null } | undefined;
    if (!provider) return [];
    return [...contractForModel({
      providerBaseUrl: provider.base_url,
      apiModelId: row.api_model_id as string,
      providerBehavesLike: provider.behaves_like,
    }).thinkingLevels];
  } catch {
    return [];
  }
}

/** The window the engine budgets a model with when none is stored, read from the row already in hand. */
function engineWindowFor(row: Record<string, unknown>): number | null {
  if (typeof row.id !== 'string') return null;
  const numberOrNull = (v: unknown): number | null => (typeof v === 'number' ? v : null);
  try {
    return contextWindowFromRow({
      id: row.id,
      context_window: numberOrNull(row.context_window),
      num_ctx_override: numberOrNull(row.num_ctx_override),
      num_ctx_recommended: numberOrNull(row.num_ctx_recommended),
    });
  } catch { return null; }
}

export function rowToModel(row: Record<string, unknown>): Model {
  // thinking_enabled may be missing on pre-migration reads in rare paths;
  // default to true so the behavior matches the migration default.
  const thinkingEnabledRaw = row.thinking_enabled;
  const thinkingEnabled = thinkingEnabledRaw === undefined || thinkingEnabledRaw === null
    ? true
    : Boolean(thinkingEnabledRaw);

  // num_ctx_override: null means "use the computed recommendation (or
  // Modelfile default if that's also null)".
  const numCtxOverrideRaw = row.num_ctx_override;
  const numCtxOverride = typeof numCtxOverrideRaw === 'number' ? numCtxOverrideRaw : null;
  const numCtxRecommendedRaw = row.num_ctx_recommended;
  const numCtxRecommended = typeof numCtxRecommendedRaw === 'number' ? numCtxRecommendedRaw : null;

  // Default to 'token': an older row may lack the column, and this keeps every existing model as it was.
  const pricingUnitRaw = row.pricing_unit;
  const pricingUnit: 'token' | 'megapixel' | 'second' | 'character' | 'minute' | 'item' =
    pricingUnitRaw === 'megapixel' || pricingUnitRaw === 'second' ||
    pricingUnitRaw === 'character' || pricingUnitRaw === 'minute' || pricingUnitRaw === 'item'
      ? pricingUnitRaw
      : 'token';

  // cost_per_unit may be null on a megapixel row that predates it; fall back to cost_per_megapixel so
  // the dashboard and cost tracker see the right number.
  const costPerUnitRaw = row.cost_per_unit;
  const costPerMegapixelRaw = row.cost_per_megapixel;
  const costPerUnit =
    typeof costPerUnitRaw === 'number'
      ? costPerUnitRaw
      : pricingUnit === 'megapixel' && typeof costPerMegapixelRaw === 'number'
        ? costPerMegapixelRaw
        : null;
  // Keep costPerMegapixel populated alongside costPerUnit while readers still use it.
  const costPerMegapixel =
    pricingUnit === 'megapixel'
      ? (typeof costPerMegapixelRaw === 'number' ? costPerMegapixelRaw : costPerUnit)
      : null;

  const priceUnknown = modelPriceUnknown(row);

  // generation_params: per-model canonical-to-wire param spec for generation tools; null when not seeded.
  let generationParams: Model['generationParams'] = null;
  if (typeof row.generation_params === 'string' && row.generation_params) {
    try {
      generationParams = JSON.parse(row.generation_params) as Model['generationParams'];
    } catch {
      generationParams = null;
    }
  }

  // voice_catalog: per-model TTS voice list; null when not seeded.
  let voiceCatalog: Model['voiceCatalog'] = null;
  if (typeof row.voice_catalog === 'string' && row.voice_catalog) {
    try {
      const parsed = JSON.parse(row.voice_catalog);
      voiceCatalog = Array.isArray(parsed) ? (parsed as Model['voiceCatalog']) : null;
    } catch {
      voiceCatalog = null;
    }
  }

  return {
    id: row.id as string,
    providerId: row.provider_id as string,
    name: row.name as string,
    apiModelId: row.api_model_id as string,
    capabilities: 'joined_provider_id' in row
      ? usableCapabilities(row.capabilities as string | null, row.joined_provider_auth_type as string | null)
      : getModelCapabilities(row.id as string),
    contextWindow: row.context_window as number | null,
    // A window that is not set is not a silent gap. The row names the figure the engine budgets with.
    assumedContextWindow: typeof row.context_window === 'number' && row.context_window > 0 ? null : engineWindowFor(row),
    maxOutputTokens: row.max_output_tokens as number | null,
    inputCostPerM: row.input_cost_per_m as number | null,
    outputCostPerM: row.output_cost_per_m as number | null,
    pricingUnit,
    costPerUnit,
    costPerMegapixel,
    priceUnknown,
    isEnabled: Boolean(row.is_enabled),
    notForAgents: notForAgentsReasonOf(row),
    notForHelpers: notForAgentsReasonOf(row, HELPER_MIN_WINDOW),
    notAChatModel: refuseNonChatModelOf(row) !== null,
    thinkingEnabled,
    thinkingLevel: row.thinking_level === 'low' || row.thinking_level === 'max' ? row.thinking_level : 'high',
    thinkingLevels: thinkingLevelsForRow(row),
    numCtxOverride,
    numCtxRecommended,
    generationParams,
    voiceCatalog,
    createdAt: row.created_at as string,
    updatedAt: row.updated_at as string,
  };
}
