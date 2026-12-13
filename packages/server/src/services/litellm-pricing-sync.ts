// Refreshes Anthropic / OpenAI / DeepSeek model pricing from LiteLLM's community price index (those providers'
// APIs expose none): fetches `model_prices_and_context_window.json` on boot, matches DB rows by api_model_id and
// COALESCE-updates pricing in place. Per-token costs are multiplied by 1e6 to land in $/M-tokens.
// Run status is persisted to the config table for the Costs page; boot fires this in the background and
// users can also trigger it on demand.

import { getDb } from '../db/connection.js';
import { setConfigValue } from '../config/config-value.js';
import { createLogger } from '../logger.js';
import { LIST_PRICE_SET, LIST_CACHE_PRICE_SET } from './price-per-million.js';

const logger = createLogger('litellm-pricing-sync');

const LITELLM_JSON_URL =
  'https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json';

// Status config keys, read by the /pricing-sync/status endpoint.
const KEY_STATUS = 'litellm_sync_status';        // 'success' | 'failure'
const KEY_AT = 'litellm_sync_at';                // ISO timestamp
const KEY_UPDATED_COUNT = 'litellm_sync_updated_count'; // string number
const KEY_ERROR = 'litellm_sync_error';          // last error message (cleared on success)
const KEY_PROVIDERS_TOUCHED = 'litellm_sync_providers_touched'; // string number

interface LiteLlmEntry {
  input_cost_per_token?: number;
  output_cost_per_token?: number;
  cache_read_input_token_cost?: number;
  cache_creation_input_token_cost?: number;
  cache_creation_input_token_cost_above_1hr?: number;
  litellm_provider?: string;
  mode?: string;
}

// A list price of exactly 0 is a real price (writes are free on that model); a missing field gives null.
function perMillion(perToken: number | undefined): number | null {
  return typeof perToken === 'number' && perToken >= 0 ? perToken * 1_000_000 : null;
}

// Which litellm_provider strings count as a match for a provider type; gating by provider keeps an
// "openrouter/" namespaced entry from matching an OpenAI row that shares an id.
function acceptedLiteLlmProvidersForRow(
  providerType: string,
  providerBaseUrl: string | null,
): string[] | null {
  if (providerType === 'anthropic') return ['anthropic'];
  if (providerType === 'openai') return ['openai'];
  if (providerType === 'openai-compatible') {
    const lower = (providerBaseUrl ?? '').toLowerCase();
    if (lower.includes('deepseek.com')) return ['deepseek'];
    // OpenRouter is skipped: its live /v1/models pricing is synced by the sibling `pricing-sync.ts`, and two
    // sources must not write the same rows.
    return null;
  }
  return null;
}

function persistStatus(status: 'success' | 'failure', meta: {
  updatedCount: number;
  providersTouched: number;
  error?: string;
}): void {
  const db = getDb();
  const now = new Date().toISOString();
  setConfigValue(KEY_STATUS, status);
  setConfigValue(KEY_AT, now);
  setConfigValue(KEY_UPDATED_COUNT, String(meta.updatedCount));
  setConfigValue(KEY_PROVIDERS_TOUCHED, String(meta.providersTouched));
  if (status === 'success') {
    // Clear any stale error on a clean run.
    db.prepare('DELETE FROM config WHERE key = ?').run(KEY_ERROR);
  } else if (meta.error) {
    setConfigValue(KEY_ERROR, meta.error);
  }
}

export interface LitellmSyncStatus {
  lastStatus: 'success' | 'failure' | null;
  lastRunAt: string | null;
  lastUpdatedCount: number | null;
  lastProvidersTouched: number | null;
  lastError: string | null;
}

export function getLitellmSyncStatus(): LitellmSyncStatus {
  const db = getDb();
  const read = (key: string): string | null => {
    const row = db.prepare('SELECT value FROM config WHERE key = ?').get(key) as
      | { value: string }
      | undefined;
    return row?.value ?? null;
  };
  const status = read(KEY_STATUS);
  return {
    lastStatus: status === 'success' || status === 'failure' ? status : null,
    lastRunAt: read(KEY_AT),
    lastUpdatedCount: read(KEY_UPDATED_COUNT) ? Number(read(KEY_UPDATED_COUNT)) : null,
    lastProvidersTouched: read(KEY_PROVIDERS_TOUCHED) ? Number(read(KEY_PROVIDERS_TOUCHED)) : null,
    lastError: read(KEY_ERROR),
  };
}

export async function syncLitellmPricing(): Promise<LitellmSyncStatus> {
  try {
    logger.info('Fetching LiteLLM price index', { url: LITELLM_JSON_URL });
    const response = await fetch(LITELLM_JSON_URL, {
      signal: AbortSignal.timeout(20000),
    });
    if (!response.ok) {
      throw new Error(`LiteLLM JSON fetch returned HTTP ${response.status}`);
    }
    const text = await response.text();
    const json = JSON.parse(text) as Record<string, LiteLlmEntry>;

    const db = getDb();
    // Each model row comes with its provider's type and baseUrl, to pick the accepted litellm_provider strings.
    const rows = db.prepare(`
      SELECT m.id AS model_id, m.api_model_id, p.type AS provider_type, p.base_url
      FROM models m
      JOIN providers p ON p.id = m.provider_id
    `).all() as Array<{
      model_id: string;
      api_model_id: string;
      provider_type: string;
      base_url: string | null;
    }>;

    const update = db.prepare(`
      UPDATE models SET
        ${LIST_PRICE_SET},
        ${LIST_CACHE_PRICE_SET},
        updated_at = datetime('now')
      -- Skips rows the list would not change, so the reported count is the count of changed models.
      WHERE id = ? AND price_set_by_owner = 0
        AND (input_cost_per_m IS NOT COALESCE(?, input_cost_per_m)
          OR output_cost_per_m IS NOT COALESCE(?, output_cost_per_m)
          OR cache_read_cost_per_m IS NOT COALESCE(?, cache_read_cost_per_m)
          OR cache_write_cost_per_m IS NOT COALESCE(?, cache_write_cost_per_m)
          OR cache_write_1h_cost_per_m IS NOT COALESCE(?, cache_write_1h_cost_per_m))
    `);

    let updatedCount = 0;
    const providersWithMatches = new Set<string>();

    for (const row of rows) {
      const accepted = acceptedLiteLlmProvidersForRow(row.provider_type, row.base_url);
      if (!accepted) continue;
      const entry = json[row.api_model_id];
      if (!entry) continue;
      if (entry.litellm_provider && !accepted.includes(entry.litellm_provider)) continue;
      const input = perMillion(entry.input_cost_per_token);
      const output = perMillion(entry.output_cost_per_token);
      if (input === null && output === null) continue;
      const listPrices = [
        input, output,
        perMillion(entry.cache_read_input_token_cost),
        perMillion(entry.cache_creation_input_token_cost),
        perMillion(entry.cache_creation_input_token_cost_above_1hr),
      ];
      if (update.run(...listPrices, row.model_id, ...listPrices).changes === 0) continue;
      updatedCount++;
      providersWithMatches.add(row.provider_type);
    }

    persistStatus('success', {
      updatedCount,
      providersTouched: providersWithMatches.size,
    });
    logger.info('LiteLLM pricing sync complete', {
      updatedCount,
      providersTouched: providersWithMatches.size,
    });
    return getLitellmSyncStatus();
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    logger.warn('LiteLLM pricing sync failed', { error: message });
    persistStatus('failure', { updatedCount: 0, providersTouched: 0, error: message });
    return getLitellmSyncStatus();
  }
}
