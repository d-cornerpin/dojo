import { v4 as uuidv4 } from 'uuid';
import Anthropic from '@anthropic-ai/sdk';
import type { getDb } from '../../db/connection.js';
import { resolveOpenAIBaseUrl } from '../../agent/model.js';
import { probeAndStoreCapabilities } from '../../services/capabilities.js';
import { syncLitellmPricing } from '../../services/litellm-pricing-sync.js';
import { createLogger } from '../../logger.js';

const logger = createLogger('config-routes');

/** One model as a provider's own list, or the reference table, describes it. A figure nobody reported is null. */
export interface ListedModel {
  name: string;
  apiModelId: string;
  contextWindow: number | null;
  maxOutputTokens: number | null;
  inputCostPerM: number | null;
  outputCostPerM: number | null;
}

export const positiveOrNull = (n: unknown): number | null => (typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : null);

/** What a sync may do to a stored window and cap (`@window`, `@cap`): a reported figure fills a blank or lowers,
 *  never raises, as the stored one may be the owner's own limit. NULL (nothing reported) changes nothing. */
export const REPORTED_LIMITS = `context_window = COALESCE(MIN(context_window, @window), context_window, @window),
  max_output_tokens = COALESCE(MIN(max_output_tokens, @cap), max_output_tokens, @cap), updated_at = datetime('now')`;

/** Stores a provider's model list. A new model is added switched off, its abilities probed and the public price
 *  list read for it; a model already stored only takes its window and cap, as `REPORTED_LIMITS` allows. */
export async function storeListedModels(db: ReturnType<typeof getDb>, providerId: string, listed: ListedModel[]): Promise<void> {
  const find = db.prepare('SELECT id FROM models WHERE provider_id = ? AND api_model_id = ?');
  const update = db.prepare(`UPDATE models SET ${REPORTED_LIMITS} WHERE id = @id`);
  const insert = db.prepare(`
    INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window, max_output_tokens, input_cost_per_m, output_cost_per_m, is_enabled, created_at, updated_at)
    VALUES (?, ?, ?, ?, '[]', ?, ?, ?, ?, 0, datetime('now'), datetime('now'))
  `);
  let added = 0;
  for (const m of listed) {
    const stored = find.get(providerId, m.apiModelId) as { id: string } | undefined;
    if (stored) {
      update.run({ window: m.contextWindow, cap: m.maxOutputTokens, id: stored.id });
      continue;
    }
    const id = uuidv4();
    insert.run(id, providerId, m.name, m.apiModelId, m.contextWindow, m.maxOutputTokens, m.inputCostPerM, m.outputCostPerM);
    await probeAndStoreCapabilities(id);
    added++;
  }
  if (added > 0) void syncLitellmPricing();
  logger.info('Stored provider model list', { providerId, listed: listed.length, added });
}

// DeepSeek models: OpenAI-compatible provider at https://api.deepseek.com.
//   - The base host has no /v1 segment; `resolveOpenAIBaseUrl` (agent/model.ts) keeps bare-host roots.
//   - The legacy `deepseek-chat` and `deepseek-reasoner` IDs are deprecated and map to the v4-flash family.
//   - Current models are `deepseek-v4-flash` and `deepseek-v4-pro`: 1M-token context, 384K max output,
//     tool calling and a thinking-mode toggle; neither supports vision content blocks.
//   - Thinking is a per-call toggle, not a separate model; v4-pro defaults to thinking-on.
//   - Costs are the cache-miss rate; the cost tracker prices cache reads by each model's own cache price.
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

/** The chat models in OpenAI's live list that the reference table does not know: no window, cap or price. */
export function unlistedOpenAIModels(live: Array<{ id: string }>): ListedModel[] {
  const known = new Set(OPENAI_MODELS.map(m => m.apiModelId));
  return live
    .filter(m => (m.id.startsWith('gpt-') || /^o[1-4]/.test(m.id)) && !known.has(m.id))
    .map(m => ({ name: m.id, apiModelId: m.id, contextWindow: null, maxOutputTokens: null, inputCostPerM: null, outputCostPerM: null }));
}

/** A client for the stored Anthropic credential. A sign-in token is sent as one, with the headers it needs. */
export function anthropicClient(credential: string, authType: string): { client: Anthropic; signIn: boolean } {
  const signIn = authType === 'oauth' || credential.includes('sk-ant-oat');
  const client = signIn
    ? new Anthropic({
        authToken: credential,
        defaultHeaders: {
          'anthropic-beta': 'oauth-2025-04-20,claude-code-20250219,interleaved-thinking-2025-05-14',
          'User-Agent': 'dojo-platform',
        },
      })
    : new Anthropic({ apiKey: credential });
  return { client, signIn };
}

/** The Claude models Anthropic lists for this client. A failed read throws: it is also the key check. */
export async function fetchAnthropicModels(client: Anthropic): Promise<ListedModel[]> {
  const response = await client.models.list({ limit: 100 });
  return response.data.filter(model => model.id.startsWith('claude-')).map((model) => {
    const idParts = model.id.split('-');
    const familyName = idParts.slice(0, 2).map(p => p.charAt(0).toUpperCase() + p.slice(1)).join(' ');
    const version = idParts.slice(2).join('.');

    // The API reports `max_input_tokens` (the window) and `max_tokens` (the output cap). A figure it
    // does not report is NULL, not a stand-in: a stand-in is stored looking like a real one.
    const apiModel = model as unknown as Record<string, unknown>;
    return {
      name: model.display_name ?? `${familyName} ${version}`,
      apiModelId: model.id,
      contextWindow: positiveOrNull(apiModel.max_input_tokens) ?? positiveOrNull(apiModel.context_window),
      maxOutputTokens: positiveOrNull(apiModel.max_tokens) ?? positiveOrNull(apiModel.max_output_tokens),
      inputCostPerM: null,   // the list has no prices; the price sync fills them
      outputCostPerM: null,
    };
  });
}
