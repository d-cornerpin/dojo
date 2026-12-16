import { v4 as uuidv4 } from 'uuid';
import Anthropic from '@anthropic-ai/sdk';
import { resolveOpenAIBaseUrl } from '../../agent/model.js';
import { createLogger } from '../../logger.js';

const logger = createLogger('config-routes');

// Fallback Anthropic models, used only if the models.list() API call fails
export const ANTHROPIC_MODELS_FALLBACK = [
  {
    name: 'Claude Opus 4.6',
    apiModelId: 'claude-opus-4-6',
    capabilities: ['chat', 'code', 'analysis', 'tools'],
    contextWindow: 200000,
    maxOutputTokens: 32768,
    inputCostPerM: 15.0,
    outputCostPerM: 75.0,
  },
  {
    name: 'Claude Opus 4',
    apiModelId: 'claude-opus-4-0-20250415',
    capabilities: ['chat', 'code', 'analysis', 'tools'],
    contextWindow: 200000,
    maxOutputTokens: 32768,
    inputCostPerM: 15.0,
    outputCostPerM: 75.0,
  },
  {
    name: 'Claude Sonnet 4.6',
    apiModelId: 'claude-sonnet-4-6',
    capabilities: ['chat', 'code', 'analysis', 'tools'],
    contextWindow: 200000,
    maxOutputTokens: 64000,
    inputCostPerM: 3.0,
    outputCostPerM: 15.0,
  },
  {
    name: 'Claude Sonnet 4',
    apiModelId: 'claude-sonnet-4-0-20250514',
    capabilities: ['chat', 'code', 'analysis', 'tools'],
    contextWindow: 200000,
    maxOutputTokens: 64000,
    inputCostPerM: 3.0,
    outputCostPerM: 15.0,
  },
  {
    name: 'Claude Sonnet 3.5 v2',
    apiModelId: 'claude-3-5-sonnet-20241022',
    capabilities: ['chat', 'code', 'analysis', 'tools'],
    contextWindow: 200000,
    maxOutputTokens: 8192,
    inputCostPerM: 3.0,
    outputCostPerM: 15.0,
  },
  {
    name: 'Claude Haiku 4.5',
    apiModelId: 'claude-haiku-4-5-20251001',
    capabilities: ['chat', 'code', 'tools'],
    contextWindow: 200000,
    maxOutputTokens: 8192,
    inputCostPerM: 0.80,
    outputCostPerM: 4.0,
  },
];

// Cost lookup for Anthropic models (per million tokens)
const ANTHROPIC_COST_MAP: Record<string, { input: number; output: number }> = {
  opus: { input: 15.0, output: 75.0 },
  sonnet: { input: 3.0, output: 15.0 },
  haiku: { input: 0.80, output: 4.0 },
};

// A family the catalog does not list has NO price (NULL, which the Models page flags as unknown),
// never another family's price.
function getAnthropicCost(modelId: string): { input: number; output: number } | null {
  for (const [key, cost] of Object.entries(ANTHROPIC_COST_MAP)) {
    if (modelId.includes(key)) return cost;
  }
  return null;
}

// DeepSeek models: OpenAI-compatible provider at https://api.deepseek.com.
//   - The base host has no /v1 segment; `resolveOpenAIBaseUrl` (agent/model.ts) keeps bare-host roots.
//   - The legacy `deepseek-chat` and `deepseek-reasoner` IDs are deprecated and map to the v4-flash family.
//   - Current models are `deepseek-v4-flash` and `deepseek-v4-pro`: 1M-token context, 384K max output,
//     tool calling and a thinking-mode toggle; neither supports vision content blocks.
//   - Thinking is a per-call toggle, not a separate model; v4-pro defaults to thinking-on.
//   - Costs are the cache-miss rate. The cost tracker does not model cache hits, so this slightly
//     over-records cost, which is the safe direction.
const DEEPSEEK_MODELS = [
  {
    name: 'DeepSeek V4 Flash',
    apiModelId: 'deepseek-v4-flash',
    capabilities: ['chat', 'code', 'tools', 'thinking'],
    contextWindow: 1_000_000,
    maxOutputTokens: 32_000,   // the everyday cap; a cut-off call may be given up to the contract's 384K once
    inputCostPerM: 0.14,
    outputCostPerM: 0.28,
  },
  {
    name: 'DeepSeek V4 Pro',
    apiModelId: 'deepseek-v4-pro',
    capabilities: ['chat', 'code', 'tools', 'thinking'],
    contextWindow: 1_000_000,
    maxOutputTokens: 32_000,
    inputCostPerM: 0.435,
    outputCostPerM: 0.87,
  },
];

// IDs DeepSeek's /models endpoint still lists but that we do not seed: they are deprecated and map
// internally to v4-flash, so seeding them would only duplicate entries on the Models page.
const DEEPSEEK_DEPRECATED_IDS = new Set(['deepseek-chat', 'deepseek-reasoner']);

/**
 * Where an OpenAI-compatible provider's API actually is, by the one rule the model client uses
 * (`resolveOpenAIBaseUrl`, `agent/model.ts`): bare-host providers keep their root, everyone else
 * gets `/v1`, and a base URL that already ends in `/v1` is left alone (never `/v1/v1/models`).
 */
export function openAiCompatibleApiRoot(baseUrl: string): string {
  return resolveOpenAIBaseUrl(baseUrl) ?? baseUrl;
}

/** The auth header, when there is auth: a keyless local server is handed nothing, never `Bearer null`. */
export function openAiCompatibleAuthHeaders(credential: string | null | undefined): Record<string, string> {
  return credential ? { 'Authorization': `Bearer ${credential}` } : {};
}

/**
 * Idempotent DeepSeek model seed: inserts the reference catalog and any non-deprecated model IDs the
 * live /models endpoint reports that are not already in the database. Safe to call repeatedly (create
 * and validate both call it); presence is checked on `(provider_id, api_model_id)`.
 */
export async function seedDeepSeekModels(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  db: any,
  providerId: string,
  baseUrl: string | null | undefined,
  credential: string | undefined,
): Promise<void> {
  const cleanedBase = (baseUrl ?? 'https://api.deepseek.com').replace(/\/+$/, '');

  const existsStmt = db.prepare('SELECT id FROM models WHERE provider_id = ? AND api_model_id = ?');
  const insertStmt = db.prepare(`
    INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window, max_output_tokens, input_cost_per_m, output_cost_per_m, is_enabled, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, datetime('now'), datetime('now'))
  `);

  // Heal zero-cost rows from earlier seeds: update pricing only when both costs are 0 and the owner
  // has not marked the row as his, so a price he typed (even a free one) is kept.
  const healZeroCostStmt = db.prepare(`
    UPDATE models
    SET input_cost_per_m = ?, output_cost_per_m = ?, updated_at = datetime('now')
    WHERE provider_id = ?
      AND api_model_id = ?
      AND COALESCE(input_cost_per_m, 0) = 0
      AND COALESCE(output_cost_per_m, 0) = 0
      AND price_set_by_owner = 0
  `);

  let referenceInserted = 0;
  let referenceSkipped = 0;
  let referenceHealed = 0;
  for (const model of DEEPSEEK_MODELS) {
    const existing = existsStmt.get(providerId, model.apiModelId);
    if (existing) {
      const result = healZeroCostStmt.run(model.inputCostPerM, model.outputCostPerM, providerId, model.apiModelId);
      if (result.changes > 0) referenceHealed++;
      else referenceSkipped++;
      continue;
    }
    insertStmt.run(
      uuidv4(), providerId, model.name, model.apiModelId,
      JSON.stringify(model.capabilities),
      model.contextWindow, model.maxOutputTokens,
      model.inputCostPerM, model.outputCostPerM,
    );
    referenceInserted++;
  }

  let liveInserted = 0;
  let liveSkipped = 0;
  if (credential) {
    try {
      const liveResp = await fetch(`${cleanedBase}/models`, {
        headers: { 'Authorization': `Bearer ${credential}` },
        signal: AbortSignal.timeout(10_000),
      });
      if (liveResp.ok) {
        const liveData = (await liveResp.json()) as { data?: Array<{ id: string }> };
        const referenceIds = new Set(DEEPSEEK_MODELS.map((m) => m.apiModelId));
        for (const m of liveData.data ?? []) {
          if (referenceIds.has(m.id) || DEEPSEEK_DEPRECATED_IDS.has(m.id)) {
            liveSkipped++;
            continue;
          }
          if (existsStmt.get(providerId, m.id)) {
            liveSkipped++;
            continue;
          }
          insertStmt.run(
            uuidv4(), providerId, m.id, m.id,
            JSON.stringify(['chat', 'code', 'tools']),
            null, null, null, null,   // a live-listed id the reference catalog does not know has no known window, cap or price
          );
          liveInserted++;
        }
      } else {
        logger.warn('DeepSeek /models live fetch returned non-OK', { providerId, status: liveResp.status });
      }
    } catch (err) {
      logger.warn('DeepSeek /models live fetch failed (reference catalog still applied)', {
        providerId, error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  logger.info('DeepSeek model seed complete', {
    providerId,
    referenceInserted,
    referenceSkipped,
    referenceHealed,
    liveInserted,
    liveSkipped,
  });
}

// Known OpenAI models: the API does not return token limits, so we keep a reference table
export const OPENAI_MODELS = [
  { name: 'GPT-5', apiModelId: 'gpt-5', contextWindow: 400000, maxOutputTokens: 128000, inputCostPerM: 10.0, outputCostPerM: 40.0 },
  { name: 'GPT-4.1', apiModelId: 'gpt-4.1', contextWindow: 1047576, maxOutputTokens: 32768, inputCostPerM: 2.0, outputCostPerM: 8.0 },
  { name: 'GPT-4.1 Mini', apiModelId: 'gpt-4.1-mini', contextWindow: 1047576, maxOutputTokens: 32768, inputCostPerM: 0.40, outputCostPerM: 1.60 },
  { name: 'GPT-4.1 Nano', apiModelId: 'gpt-4.1-nano', contextWindow: 1047576, maxOutputTokens: 32768, inputCostPerM: 0.10, outputCostPerM: 0.40 },
  { name: 'GPT-4o', apiModelId: 'gpt-4o', contextWindow: 128000, maxOutputTokens: 16384, inputCostPerM: 2.50, outputCostPerM: 10.0 },
  { name: 'GPT-4o Mini', apiModelId: 'gpt-4o-mini', contextWindow: 128000, maxOutputTokens: 16384, inputCostPerM: 0.15, outputCostPerM: 0.60 },
  { name: 'o3', apiModelId: 'o3', contextWindow: 200000, maxOutputTokens: 100000, inputCostPerM: 10.0, outputCostPerM: 40.0 },
  { name: 'o3 Mini', apiModelId: 'o3-mini', contextWindow: 200000, maxOutputTokens: 100000, inputCostPerM: 1.10, outputCostPerM: 4.40 },
  { name: 'o4 Mini', apiModelId: 'o4-mini', contextWindow: 200000, maxOutputTokens: 100000, inputCostPerM: 1.10, outputCostPerM: 4.40 },
  { name: 'o1', apiModelId: 'o1', contextWindow: 200000, maxOutputTokens: 100000, inputCostPerM: 15.0, outputCostPerM: 60.0 },
  { name: 'o1 Mini', apiModelId: 'o1-mini', contextWindow: 128000, maxOutputTokens: 65536, inputCostPerM: 1.10, outputCostPerM: 4.40 },
];

// Fetch models dynamically from Anthropic's models.list() API
export async function fetchAnthropicModels(client: Anthropic): Promise<Array<{
  name: string;
  apiModelId: string;
  capabilities: string[];
  contextWindow: number | null;
  maxOutputTokens: number | null;
  inputCostPerM: number | null;
  outputCostPerM: number | null;
}>> {
  try {
    const models: Array<{
      name: string;
      apiModelId: string;
      capabilities: string[];
      contextWindow: number | null;
      maxOutputTokens: number | null;
      inputCostPerM: number | null;
      outputCostPerM: number | null;
    }> = [];

    const response = await client.models.list({ limit: 100 });

    for (const model of response.data) {
      // Only include Claude chat models (skip embeddings, legacy, etc.)
      if (!model.id.startsWith('claude-')) continue;

      const idParts = model.id.split('-');
      const familyName = idParts.slice(0, 2).map(p => p.charAt(0).toUpperCase() + p.slice(1)).join(' ');
      const version = idParts.slice(2).join('.');
      const displayName = `${familyName} ${version}`;

      const cost = getAnthropicCost(model.id);

      // The API reports `max_input_tokens` (the window) and `max_tokens` (the output cap). A figure it
      // does not report is NULL, not a stand-in: a stand-in is stored looking like a real one.
      const apiModel = model as unknown as Record<string, unknown>;
      const positive = (n: unknown): number | null => (typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : null);
      const maxOutput = positive(apiModel.max_tokens) ?? positive(apiModel.max_output_tokens);
      const contextWindow = positive(apiModel.max_input_tokens) ?? positive(apiModel.context_window);

      models.push({
        name: model.display_name ?? displayName,
        apiModelId: model.id,
        capabilities: ['chat', 'code', 'analysis', 'tools'],
        contextWindow,
        maxOutputTokens: maxOutput,
        inputCostPerM: cost?.input ?? null,
        outputCostPerM: cost?.output ?? null,
      });
    }

    if (models.length === 0) {
      logger.warn('Anthropic models.list() returned no claude models, using fallback');
      return ANTHROPIC_MODELS_FALLBACK;
    }

    logger.info('Fetched Anthropic models dynamically', { count: models.length, models: models.map(m => m.apiModelId) });
    return models;
  } catch (err) {
    logger.warn('Failed to fetch Anthropic models dynamically, using fallback', {
      error: err instanceof Error ? err.message : String(err),
    });
    return ANTHROPIC_MODELS_FALLBACK;
  }
}
