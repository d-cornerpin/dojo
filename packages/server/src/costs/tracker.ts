// Cost calculation and recording.

import { v4 as uuidv4 } from 'uuid';
import type { CostSummary } from '@dojo/shared';
import { getDb } from '../db/connection.js';
import { turnContext } from '../agent/turn-context.js';
import { LOCAL_PROVIDER_TYPES } from '../agent/stream-patience.js';
import { createLogger } from '../logger.js';
import { checkAlertsAfterCost, WALL_ESTIMATE_USD } from './budget.js';
import { recalibrateFromLedgerRow } from './ledger-calibration.js';
import { CHARS_PER_TOKEN } from '../memory/budget.js';
import { invalidateDailySpendCache, costsNothing } from './spend.js';
import { TERMINAL_JOB_STATUS_SQL } from '../services/media-job-status.js';
import { cacheShare } from './cache-share.js';
import { localWork } from './local-work.js';

const logger = createLogger('costs');


export type PricingUnit = 'token' | 'megapixel' | 'second' | 'character' | 'minute' | 'item';

export interface RecordCostParams {
  /** Names the row for work charged before its end is known: recording the same id again restates its cost. */
  id?: string;
  agentId: string;
  modelId: string;
  providerId: string;
  inputTokens: number;
  outputTokens: number;
  latencyMs?: number;
  requestType?: string;
  /**
   * What this call was, on its own axis: the purpose the call site declared, whatever the router did, so
   * "how big is a real turn" is one predicate (`call_purpose = 'agent_turn'`). Undefined (an engine dial
   * that declares nothing) stores NULL, meaning "this row did not say". Never derived from `requestType`
   * here: a writer must not reconstruct a fact the caller withheld.
   */
  callPurpose?: string;
  /** Work settled outside whatever turn the agent is in now (a video job): no turn or request is stamped. */
  outOfTurn?: boolean;
  // Per-unit count for every non-token unit (megapixel, second, character, minute, or a flat 'item'); the model
  // row's pricing_unit says which. If unset the recorder falls through to token math; for 'item' a missing
  // count is 1.
  units?: number;
  // USD per character for speech priced outside the models table (the cloud voice's plan rate); `units` is
  // the character count.
  characterRate?: number;
  textOutputTokens?: number; textOutputPerM?: number;   // the part of outputTokens billed at this text rate (USD per 1M): a picture model's words and thinking
  costUsd?: number;   // the provider's own billed figure for the call; when set it is recorded instead of the computed cost
  // Prompt-cache tokens (token-priced calls only), DISJOINT from inputTokens (the UNCACHED input): each is
  // charged at the model row's own cache price when the row has one, else at 0.1x (read) or 1.25x (write)
  // its input price. Undefined (provider reports none) persists as NULL, which a hit-ratio reader must not
  // treat as a miss.
  cacheReadTokens?: number;
  cacheCreationTokens?: number;
  // The part of cacheCreationTokens that was written for an hour, charged at the row's own one-hour
  // write price when it has one, else at twice the input price.
  cacheCreation1hTokens?: number;
  /** What the estimator said this call's input would cost, beside what the provider charged. Undefined where
   *  no estimate is computed (ollama, agent-sdk), stored NULL and never 0, which would read as a perfect
   *  prediction. */
  estimatedInputTokens?: number;
  /**
   * The divisor that really produced `estimatedInputTokens`, which only the caller knows
   * (`estimateRequestTokens` divides each population by its own reading). `estimated_input_tokens *
   * estimator_chars_per_token` must recover THIS request's character count, because
   * costs/ledger-calibration.ts divides that by the billed tokens; recording a flat 4 beside an estimate
   * that did not use it would make every reading measure our own error. Omitted beside an
   * estimate it falls back to the constant; with no estimate the stored divisor is NULL.
   * Null means the row measures nothing (the estimate holds pictures, which are not characters): stored NULL.
   */
  estimatorCharsPerToken?: number | null;
  /**
   * True when `inputTokens` is the char-derived fallback rather than a provider-billed count (the no-usage
   * path in agent/model.ts). NOT stored: costs/ledger-calibration.ts reads it to refuse such a row, which
   * would measure the estimator against itself. Cost accounting is unaffected.
   */
  inputTokensEstimated?: boolean;
}

interface ModelPricing {
  unit: PricingUnit;
  inputCostPerM: number;     // token mode; a NULL price bills as $0
  outputCostPerM: number;    // token mode; a NULL price bills as $0
  costPerUnit: number | null; // any non-token unit; null when unknown or token-priced
  // The row's own cache prices per million, USD; null when the row has none, and the charge then falls
  // back to a multiple of the input price.
  cacheReadCostPerM: number | null;
  cacheWriteCostPerM: number | null;
  cacheWrite1hCostPerM: number | null;
  // True when the applicable rate is NULL in the DB (not an explicit 0): a token row missing input/output $/M,
  // or a non-token row missing cost_per_unit. Billed as $0; drives the once-per-model warn.
  priceUnknown: boolean;
  providerType: string;      // parent provider type; one in LOCAL_PROVIDER_TYPES is unpaid
}

// Function declarations, so a module that loads in a cycle with this one can still call them at load time.
function nonTokenUnits(): string[] { return ['megapixel', 'second', 'character', 'minute', 'item']; }
// A model whose applicable rate is NULL, not an explicit 0, has an unknown price; it bills as $0 and is flagged.
export function modelPriceUnknown(m: Partial<Record<'pricing_unit' | 'input_cost_per_m' | 'output_cost_per_m' | 'cost_per_unit' | 'cost_per_megapixel', unknown>>): boolean {
  if (!nonTokenUnits().includes(m.pricing_unit as string)) return m.input_cost_per_m == null || m.output_cost_per_m == null;
  return !(typeof m.cost_per_unit === 'number' || (m.pricing_unit === 'megapixel' && typeof m.cost_per_megapixel === 'number'));
}
export function priceUnknownSql(m: string): string {
  return `(CASE WHEN ${m}.pricing_unit IN (${nonTokenUnits().map((u) => `'${u}'`).join(',')}) THEN NOT (typeof(${m}.cost_per_unit) IN ('integer','real') OR (${m}.pricing_unit = 'megapixel' AND typeof(${m}.cost_per_megapixel) IN ('integer','real'))) ELSE (${m}.input_cost_per_m IS NULL OR ${m}.output_cost_per_m IS NULL) END)`;
}

function getModelPricing(modelId: string): ModelPricing {
  const db = getDb();
  // LEFT JOIN so an orphaned model (provider deleted) still bills rather than
  // dropping the record; providerType then falls back to '' (treated as paid).
  const row = db.prepare(`
    SELECT m.input_cost_per_m, m.output_cost_per_m, m.pricing_unit, m.cost_per_unit, m.cost_per_megapixel,
           m.cache_read_cost_per_m, m.cache_write_cost_per_m, m.cache_write_1h_cost_per_m,
           p.type AS provider_type
    FROM models m
    LEFT JOIN providers p ON p.id = m.provider_id
    WHERE m.id = ?
  `).get(modelId) as {
    input_cost_per_m: number | null;
    output_cost_per_m: number | null;
    pricing_unit: string | null;
    cost_per_unit: number | null;
    cost_per_megapixel: number | null;
    cache_read_cost_per_m: number | null;
    cache_write_cost_per_m: number | null;
    cache_write_1h_cost_per_m: number | null;
    provider_type: string | null;
  } | undefined;

  const rawUnit = row?.pricing_unit;
  const unit: PricingUnit =
    rawUnit === 'megapixel' || rawUnit === 'second' ||
    rawUnit === 'character' || rawUnit === 'minute' || rawUnit === 'item'
      ? rawUnit
      : 'token';

  // Prefer cost_per_unit; megapixel rows may carry only the legacy cost_per_megapixel (kept as a fallback).
  const costPerUnit =
    typeof row?.cost_per_unit === 'number'
      ? row.cost_per_unit
      : unit === 'megapixel' && typeof row?.cost_per_megapixel === 'number'
        ? row.cost_per_megapixel
        : null;

  return {
    unit,
    inputCostPerM: row?.input_cost_per_m ?? 0,
    outputCostPerM: row?.output_cost_per_m ?? 0,
    costPerUnit,
    cacheReadCostPerM: row?.cache_read_cost_per_m ?? null,
    cacheWriteCostPerM: row?.cache_write_cost_per_m ?? null,
    cacheWrite1hCostPerM: row?.cache_write_1h_cost_per_m ?? null,
    priceUnknown: modelPriceUnknown(row ?? {}),
    providerType: row?.provider_type ?? '',
  };
}

/** A made or heard clip in its model's price unit (per item one, per minute its minutes, per character the
 *  text's length, else its seconds), and what that comes to when the price is known. */
export function clipCharge(modelId: string, seconds?: number, text?: string): { units: number | undefined; costUsd: number | null } {
  const { unit, costPerUnit } = getModelPricing(modelId);
  const units = unit === 'item' ? 1 : unit === 'character' ? text?.length : unit === 'minute' && seconds ? seconds / 60 : seconds;
  return { units, costUsd: unit !== 'token' && costPerUnit !== null && units ? units * costPerUnit : null };
}

/** What the media jobs still open, of one agent or of all, will cost beyond the ledger: each at its known price, else one flat call. */
export function openMediaUsd(agentId?: string): number {
  const open = `status NOT IN (${TERMINAL_JOB_STATUS_SQL}) AND agent_id = COALESCE(@agentId, agent_id)`;
  const jobs = getDb().prepare(`
    SELECT model_id AS modelId, duration_seconds AS seconds, NULL AS text FROM video_jobs WHERE ${open}
      AND NOT EXISTS (SELECT 1 FROM cost_records c WHERE c.id = video_jobs.id AND c.cost_usd > 0)
    UNION ALL SELECT model_id, NULL, prompt FROM generation_jobs WHERE ${open}
  `).all({ agentId: agentId ?? null }) as Array<{ modelId: string; seconds: number | null; text: string | null }>;
  return jobs.reduce((sum, j) => sum + (costsNothing(j.modelId) ? 0
    : clipCharge(j.modelId, j.seconds ?? undefined, j.text ?? undefined).costUsd ?? WALL_ESTIMATE_USD), 0);
}

// Models already warned about for billing at $0 on a NULL price from a PAID provider: one warn per model
// per process keeps it visible server-side without flooding the log.
const warnedUnknownPriceModels = new Set<string>();

export function recordCost(params: RecordCostParams): void {
  const { agentId, modelId, providerId, inputTokens, outputTokens, latencyMs, requestType, units, characterRate, textOutputTokens, textOutputPerM, cacheReadTokens, cacheCreationTokens, cacheCreation1hTokens, estimatedInputTokens, inputTokensEstimated, callPurpose, estimatorCharsPerToken, costUsd: billedUsd } = params;

  try {
    const pricing: ModelPricing = characterRate === undefined ? getModelPricing(modelId) : {
      unit: 'character', inputCostPerM: 0, outputCostPerM: 0, costPerUnit: characterRate,
      cacheReadCostPerM: null, cacheWriteCostPerM: null, cacheWrite1hCostPerM: null, priceUnknown: false, providerType: '',
    };

    // Resolve the unit count from the model's pricing_unit and `units`. A missing rate or count falls through
    // to token math rather than recording a silent $0.
    let unitCount: number | null = null;
    if (pricing.unit === 'megapixel' || pricing.unit === 'second' || pricing.unit === 'character' || pricing.unit === 'minute') {
      if (typeof units === 'number' && units > 0) {
        unitCount = units;
      }
    } else if (pricing.unit === 'item') {
      // Flat per-item pricing: one generation call is one item unless the caller passes a count.
      unitCount = typeof units === 'number' && units > 0 ? units : 1;
    }

    let costUsd: number;
    // Where the cost came from, for the log line; 'billed' is not a PricingUnit and never reaches a row.
    let costMode: PricingUnit | 'billed' = 'token';
    if (billedUsd !== undefined) {
      costUsd = billedUsd;
      costMode = 'billed';
    } else if (pricing.unit !== 'token' && unitCount !== null && pricing.costPerUnit !== null) {
      costUsd = unitCount * pricing.costPerUnit;
      costMode = pricing.unit;
    } else {
      // Token math with prompt-cache tiers: each cache cost uses the model's own cache price when the row has
      // one, else a multiple of its input price: 0.1x read, 1.25x five-minute write, 2x one-hour write.
      const inRate = pricing.inputCostPerM / 1_000_000;
      const inputCost = inputTokens * inRate;
      const cacheReadCost = (cacheReadTokens ?? 0) * (pricing.cacheReadCostPerM ?? 0.1 * pricing.inputCostPerM) / 1_000_000;
      // Written tokens price in two parts: the part written for an hour at the row's one-hour write
      // price (else 2x its input price), the rest at the five-minute write price.
      const w5 = pricing.cacheWriteCostPerM ?? 1.25 * pricing.inputCostPerM;
      const written1h = Math.min(cacheCreation1hTokens ?? 0, cacheCreationTokens ?? 0);
      const cacheCreationCost = (written1h * (pricing.cacheWrite1hCostPerM ?? 2 * pricing.inputCostPerM) + ((cacheCreationTokens ?? 0) - written1h) * w5) / 1_000_000;
      const textOut = textOutputPerM === undefined ? 0 : textOutputTokens ?? 0;
      const outputCost = ((outputTokens - textOut) * pricing.outputCostPerM + textOut * (textOutputPerM ?? 0)) / 1_000_000;
      costUsd = inputCost + cacheReadCost + cacheCreationCost + outputCost;
    }

    // ONE resolution of the divisor for this row, spent twice below (the stored column and the calibration
    // sample), so the two can never disagree.
    // A row whose input is our own estimate stores no divisor, so no rescan reads it as a measurement.
    const divisorUsed = estimatedInputTokens === undefined || inputTokensEstimated || estimatorCharsPerToken === null
      ? null
      : (typeof estimatorCharsPerToken === 'number' && Number.isFinite(estimatorCharsPerToken)
          && estimatorCharsPerToken > 0 ? estimatorCharsPerToken : CHARS_PER_TOKEN);

    const turn = params.outOfTurn ? undefined : turnContext(agentId);
    const db = getDb();
    db.prepare(`
      INSERT INTO cost_records (id, agent_id, model_id, provider_id, input_tokens, output_tokens,
                                cost_usd, latency_ms, request_type,
                                cache_read_tokens, cache_creation_tokens, request_id,
                                estimated_input_tokens, estimator_chars_per_token,
                                call_purpose, turn_number, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
      ON CONFLICT(id) DO UPDATE SET cost_usd = excluded.cost_usd
    `).run(
      params.id ?? uuidv4(),
      agentId,
      modelId,
      providerId,
      inputTokens,
      outputTokens,
      costUsd,
      latencyMs ?? null,
      requestType ?? null,
      cacheReadTokens ?? null,
      cacheCreationTokens ?? null,
      // Joins this spend to the router decision (router_log.request_id); NULL for out-of-turn calls by design.
      turn?.modelRequestId ?? null,
      estimatedInputTokens ?? null,
      divisorUsed,
      callPurpose ?? null,
      turn?.turnNumber ?? null,
    );

    // A free call changes no total: the spend cache is left alone, unless it restates a named charge.
    if (costUsd > 0 || params.id) invalidateDailySpendCache();

    // Self-calibration: the estimate beside the billed count is the divisor the estimator should have used.
    // A no-op below the sample floor, and never allowed to fail a recorded cost.
    try {
      recalibrateFromLedgerRow(providerId, { inputTokens, inputTokensEstimated, estimatedInputTokens, cacheReadTokens, cacheCreationTokens, callPurpose, divisorUsed });
    } catch {
      // Best-effort, exactly like the alert check below.
    }

    // An unknown (NULL) price bills as $0, so warn once per model per process for a paid-type provider
    // (a local provider is legitimately free); the per-model UI flag carries it in the dashboard.
    const paidProvider = !LOCAL_PROVIDER_TYPES.has(pricing.providerType);
    if (pricing.priceUnknown && paidProvider && billedUsd === undefined && !warnedUnknownPriceModels.has(modelId)) {
      warnedUnknownPriceModels.add(modelId);
      logger.warn('Recorded cost for a paid-provider model with an unknown (NULL) price; the missing rate billed as $0 (set a rate in Settings → Models)', {
        agentId,
        modelId,
        providerId,
        providerType: pricing.providerType,
        costMode,
        costUsd: costUsd.toFixed(6),
      }, agentId);
    }

    logger.info(`Cost recorded: $${costUsd.toFixed(4)} for agent ${agentId} (${costMode})`, {
      agentId,
      modelId,
      costMode,
      unitCount: unitCount ?? null,
      units: units ?? null,
      inputTokens,
      outputTokens,
      cacheReadTokens: cacheReadTokens ?? null,
      cacheCreationTokens: cacheCreationTokens ?? null,
      costUsd: costUsd.toFixed(6),
    }, agentId);

    // Check budget alerts AFTER recording (fires alerts when thresholds are crossed)
    if (costUsd > 0) {
      try {
        checkAlertsAfterCost(agentId);
      } catch {
      }
    }
  } catch (err) {
    logger.error('Failed to record cost', {
      error: err instanceof Error ? err.message : String(err),
      agentId,
      modelId,
    }, agentId);
  }
}


export function periodToSql(period: '24h' | '7d' | '30d' | 'all'): string {
  switch (period) {
    case '24h': return "AND created_at >= datetime('now', '-1 day')";
    case '7d': return "AND created_at >= datetime('now', '-7 days')";
    case '30d': return "AND created_at >= datetime('now', '-30 days')";
    case 'all': return '';
  }
}

function periodToDays(period: '24h' | '7d' | '30d' | 'all'): number {
  switch (period) {
    case '24h': return 1;
    case '7d': return 7;
    case '30d': return 30;
    case 'all': return 1; // Will compute actual days
  }
}

export function getCostSummary(period: '24h' | '7d' | '30d' | 'all'): CostSummary {
  const db = getDb();
  const filter = periodToSql(period);

  const totalRow = db.prepare(`
    SELECT COALESCE(SUM(cost_usd), 0) as total FROM cost_records cr WHERE 1=1 ${filter.replace(/created_at/g, 'cr.created_at')}
  `).get() as { total: number };

  let days = periodToDays(period);
  if (period === 'all') {
    const earliest = db.prepare(`
      SELECT MIN(created_at) as earliest FROM cost_records
    `).get() as { earliest: string | null };
    if (earliest.earliest) {
      // created_at is zoneless `datetime('now')` UTC text; read it as UTC so the
      // day count does not depend on the box's own zone.
      days = Math.max(1, Math.ceil((Date.now() - new Date(earliest.earliest.replace(' ', 'T') + 'Z').getTime()) / (1000 * 60 * 60 * 24)));
    }
  }

  const byModel = db.prepare(`
    SELECT cr.model_id as modelId, COALESCE(m.name, 'Unknown Model (' || substr(cr.model_id, 1, 6) || ')') as modelName,
           COALESCE(SUM(cr.cost_usd), 0) as totalCost, COUNT(*) as requestCount
    FROM cost_records cr
    LEFT JOIN models m ON m.id = cr.model_id
    WHERE 1=1 ${filter.replace(/created_at/g, 'cr.created_at')}
    GROUP BY cr.model_id ORDER BY totalCost DESC
  `).all() as Array<{ modelId: string; modelName: string; totalCost: number; requestCount: number }>;

  const byAgent = db.prepare(`
    SELECT cr.agent_id as agentId, COALESCE(a.name, 'Deleted Agent (' || substr(cr.agent_id, 1, 6) || ')') as agentName,
           COALESCE(SUM(cr.cost_usd), 0) as totalCost, COUNT(*) as requestCount
    FROM cost_records cr
    LEFT JOIN agents a ON a.id = cr.agent_id
    WHERE 1=1 ${filter.replace(/created_at/g, 'cr.created_at')}
    GROUP BY cr.agent_id ORDER BY totalCost DESC
  `).all() as Array<{ agentId: string; agentName: string; totalCost: number; requestCount: number }>;

  // By tier: group by the tier the auto-router ACTUALLY chose for each call (request_type), not a
  // model->tier join, which miscounts untagged models and models assigned to several tiers.
  const byTier = db.prepare(`
    SELECT cr.request_type as tier,
           COALESCE(SUM(cr.cost_usd), 0) as totalCost,
           COUNT(*) as requestCount
    FROM cost_records cr
    WHERE cr.request_type IN ('light', 'standard', 'heavy') ${filter.replace(/created_at/g, 'cr.created_at')}
    GROUP BY cr.request_type ORDER BY totalCost DESC
  `).all() as Array<{ tier: string; totalCost: number; requestCount: number }>;

  return {
    totalSpend: totalRow.total,
    dailyAvg: totalRow.total / days,
    byModel,
    byAgent,
    byTier,
    cacheShare: cacheShare(period),
    localWork: localWork(period),
  };
}

// Daily spend lives in `costs/spend.ts`, a leaf so the router's standing filters can judge the budget.
export { getDailySpend, invalidateDailySpendCache } from './spend.js';
