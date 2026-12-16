import { Hono } from 'hono';
import { v4 as uuidv4 } from 'uuid';
import Anthropic from '@anthropic-ai/sdk';
import { getDb } from '../../db/connection.js';
import { getProviderCredential } from '../../config/loader.js';
import { THINKING_OUTPUT_FLOOR_TOKENS } from '../../agent/model.js';
import { clearOn } from '../../memory/writer.js';
import { createLogger } from '../../logger.js';
import { getOllamaModelInfo } from '../../services/ollama.js';
import { STANDARD_DECISION_MODEL } from '../../services/local-standard.js';
import { apiRootIsBareHost, speaksGeminiApi } from '../../agent/model-contract.js';
import { checkGoogleKey } from '../../services/image-gemini.js';
import { rowToProvider } from './model-rows.js';
import { OPENAI_MODELS, seedDeepSeekModels, fetchAnthropicModels, openAiCompatibleApiRoot, openAiCompatibleAuthHeaders } from './provider-catalogs.js';
import { LIST_PRICE_SET } from '../../services/price-per-million.js';
import { writeListPrices, type ProviderModelEntry } from '../../services/pricing-sync.js';

const logger = createLogger('config-routes');

export const providerValidateRouter = new Hono();

// POST /providers/:id/validate
providerValidateRouter.post('/providers/:id/validate', async (c) => {
  const db = getDb();
  const id = c.req.param('id');

  logger.info('Provider validation requested', { providerId: id });

  const row = db.prepare('SELECT * FROM providers WHERE id = ?').get(id) as Record<string, unknown> | undefined;
  if (!row) {
    logger.warn('Provider validation: provider not found', { providerId: id });
    return c.json({ ok: false, error: 'Provider not found' }, 404);
  }

  const provider = rowToProvider(row);
  const credential = getProviderCredential(id);
  logger.info('Provider validation: credential lookup', {
    providerId: id,
    providerType: provider.type,
    hasCredential: !!credential,
    credentialLength: credential ? credential.length : 0, // never log secret bytes
  });

  // `auth_type='none'` is a provider that declares it has no key (a local OpenAI-compatible server:
  // ollama / vLLM / LM Studio). A provider that claims a key and has none is still refused.
  if (!credential && provider.type !== 'ollama' && provider.authType !== 'agent-sdk' && provider.authType !== 'none') {
    return c.json({ ok: false, error: 'No credential found for this provider' }, 400);
  }

  try {
    if (provider.type === 'ollama') {
      const baseUrl = provider.baseUrl || 'http://localhost:11434';
      logger.info('Provider validation: checking Ollama', { providerId: id, baseUrl });
      const response = await fetch(`${baseUrl}/api/tags`, { signal: AbortSignal.timeout(5000) });
      if (!response.ok) {
        return c.json({ ok: false, error: `Ollama responded with status ${response.status}` }, 400);
      }
      const data = await response.json() as { models?: Array<{ name: string; size: number; details?: { parameter_size?: string; family?: string } }> };
      const ollamaModels = data.models ?? [];
      logger.info('Provider validation: Ollama responded', { providerId: id, modelCount: ollamaModels.length });

      // Auto-insert/update discovered models with per-model metadata from /api/show
      const insertModel = db.prepare(`
        INSERT OR IGNORE INTO models (id, provider_id, name, api_model_id, capabilities, context_window, max_output_tokens, input_cost_per_m, output_cost_per_m, is_enabled, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, 0, datetime('now'), datetime('now'))
      `);
      // A figure is written only when the server reported one. NULL keeps what the row already holds
      // (seeded, or typed in the Model Limits editor); a new row the server says nothing about is "not set".
      const updateModel = db.prepare(`
        UPDATE models SET context_window = COALESCE(?, context_window), max_output_tokens = COALESCE(?, max_output_tokens), updated_at = datetime('now')
        WHERE provider_id = ? AND api_model_id = ?
      `);

      for (const m of ollamaModels) {
        if (m.name === STANDARD_DECISION_MODEL.windowTag) continue;   // the Dojo's own window tag, never a pickable model
        const capabilities = ['chat'];
        const nameLower = m.name.toLowerCase();
        if (nameLower.includes('code') || nameLower.includes('coder') || nameLower.includes('deepseek')) capabilities.push('code');
        if (nameLower.includes('vision') || nameLower.includes('llava')) capabilities.push('vision');

        const modelInfo = await getOllamaModelInfo(m.name, baseUrl);
        const contextWindow = modelInfo?.contextWindow ?? null;
        const maxOutputTokens = modelInfo?.maxOutputTokens ?? null;

        const existing = db.prepare('SELECT id FROM models WHERE provider_id = ? AND api_model_id = ?').get(id, m.name);
        if (existing) {
          updateModel.run(contextWindow, maxOutputTokens, id, m.name);
        } else {
          insertModel.run(
            uuidv4(),
            id,
            m.name,
            m.name,
            JSON.stringify(capabilities),
            contextWindow,
            maxOutputTokens,
          );
        }
      }
      logger.info('Ollama models synced', { providerId: id, count: ollamaModels.length });
    } else if (provider.type === 'anthropic' && provider.authType === 'agent-sdk') {
      logger.info('Provider validation: checking Agent SDK auth', { providerId: id });
      const { checkSdkAuth } = await import('../../providers/anthropic-sdk-auth.js');
      const sdkResult = await checkSdkAuth();
      if (!sdkResult.authenticated) {
        return c.json({ ok: false, error: `Agent SDK auth failed: ${sdkResult.error ?? 'not authenticated'}` }, 400);
      }
      logger.info('Provider validation: Agent SDK auth verified', { providerId: id });

      // Agent SDK models: family-level only (SDK always uses the latest version)
      const sdkModels = [
        { name: 'Claude Opus (latest)', apiModelId: 'opus', contextWindow: 200000, maxOutputTokens: 32768, inputCostPerM: 15.0, outputCostPerM: 75.0 },
        { name: 'Claude Sonnet (latest)', apiModelId: 'sonnet', contextWindow: 200000, maxOutputTokens: 64000, inputCostPerM: 3.0, outputCostPerM: 15.0 },
        { name: 'Claude Haiku (latest)', apiModelId: 'haiku', contextWindow: 200000, maxOutputTokens: 8192, inputCostPerM: 0.80, outputCostPerM: 4.0 },
      ];
      const insertModel = db.prepare(`
        INSERT OR IGNORE INTO models (id, provider_id, name, api_model_id, capabilities, context_window, max_output_tokens, input_cost_per_m, output_cost_per_m, is_enabled, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, datetime('now'), datetime('now'))
      `);
      for (const m of sdkModels) {
        const modelId = `${id}_${m.apiModelId}`;
        insertModel.run(modelId, id, m.name, m.apiModelId, JSON.stringify(['chat', 'code', 'analysis', 'tools']), m.contextWindow, m.maxOutputTokens, m.inputCostPerM, m.outputCostPerM);
      }
    } else if (provider.type === 'anthropic') {
      const useOAuth = provider.authType === 'oauth' || credential!.includes('sk-ant-oat');
      logger.info('Provider validation: calling Anthropic API', { providerId: id, authType: useOAuth ? 'oauth' : 'api_key' });
      let client: Anthropic;
      if (useOAuth) {
        client = new Anthropic({
          authToken: credential,
          defaultHeaders: {
            'anthropic-beta': 'oauth-2025-04-20,claude-code-20250219,interleaved-thinking-2025-05-14',
            'User-Agent': 'dojo-platform',
          },
        });
      } else {
        client = new Anthropic({ apiKey: credential });
      }
      await client.messages.create({
        model: 'claude-haiku-4-5',
        max_tokens: 10,
        messages: [{ role: 'user', content: 'Hi' }],
      });
      logger.info('Provider validation: Anthropic API call succeeded', { providerId: id });

      // Sync model metadata (max_output_tokens, context_window, pricing) from the API.
      // Pricing fields use COALESCE so a temporary gap in the API response
      // doesn't wipe out known prices.
      try {
        const freshModels = await fetchAnthropicModels(client);
        const updateModel = db.prepare(`
          UPDATE models SET
            max_output_tokens = COALESCE(?, max_output_tokens),
            context_window = COALESCE(?, context_window),
            ${LIST_PRICE_SET},
            updated_at = datetime('now')
          WHERE provider_id = ? AND api_model_id = ?
        `);
        const insertModel = db.prepare(`
          INSERT OR IGNORE INTO models (id, provider_id, name, api_model_id, capabilities, context_window, max_output_tokens, input_cost_per_m, output_cost_per_m, is_enabled, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, datetime('now'), datetime('now'))
        `);
        for (const m of freshModels) {
          const existing = db.prepare('SELECT id FROM models WHERE provider_id = ? AND api_model_id = ?').get(id, m.apiModelId);
          if (existing) {
            updateModel.run(m.maxOutputTokens, m.contextWindow, m.inputCostPerM ?? null, m.outputCostPerM ?? null, id, m.apiModelId);
          } else {
            insertModel.run(uuidv4(), id, m.name, m.apiModelId, JSON.stringify(m.capabilities), m.contextWindow, m.maxOutputTokens, m.inputCostPerM, m.outputCostPerM);
          }
        }
        logger.info('Synced Anthropic model metadata', { providerId: id, modelCount: freshModels.length });
      } catch (syncErr) {
        logger.warn('Failed to sync Anthropic model metadata', { error: syncErr instanceof Error ? syncErr.message : String(syncErr) });
      }
    } else if (provider.type === 'openai') {
      logger.info('Provider validation: checking OpenAI API', { providerId: id });

      const response = await fetch('https://api.openai.com/v1/models', {
        headers: { 'Authorization': `Bearer ${credential}` },
        signal: AbortSignal.timeout(10000),
      });

      if (!response.ok) {
        const errText = await response.text().catch(() => '');
        return c.json({ ok: false, error: `OpenAI API responded with status ${response.status}: ${errText.slice(0, 200)}` }, 400);
      }

      logger.info('Provider validation: OpenAI API call succeeded', { providerId: id });

      try {
        const data = await response.json() as { data?: Array<{ id: string; owned_by?: string }> };
        const apiModels = (data.data ?? []).filter(m => m.id.startsWith('gpt-') || m.id.match(/^o[1-4]/));
        const knownMap = new Map(OPENAI_MODELS.map(m => [m.apiModelId, m]));

        const insertModel = db.prepare(`
          INSERT OR IGNORE INTO models (id, provider_id, name, api_model_id, capabilities, context_window, max_output_tokens, input_cost_per_m, output_cost_per_m, is_enabled, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, datetime('now'), datetime('now'))
        `);

        for (const m of apiModels) {
          const known = knownMap.get(m.id);
          if (!known) {
            const existing = db.prepare('SELECT id FROM models WHERE provider_id = ? AND api_model_id = ?').get(id, m.id);
            if (!existing) {
              insertModel.run(
                uuidv4(), id, m.id, m.id,
                JSON.stringify(['chat', 'code', 'tools']),
                null, null, null, null,   // a model the catalog does not list has no known window, cap or price
              );
            }
          }
        }
        logger.info('Synced OpenAI models from API', { providerId: id, apiModelCount: apiModels.length });
      } catch (syncErr) {
        logger.warn('Failed to sync OpenAI models', { error: syncErr instanceof Error ? syncErr.message : String(syncErr) });
      }
    } else if (speaksGeminiApi(provider)) {
      const problem = await checkGoogleKey(provider.baseUrl, credential ?? '');
      if (problem) return c.json({ ok: false, error: problem }, 400);
    } else if (provider.type === 'openai-compatible') {
      // OpenRouter and other OpenAI-compatible providers: validate the credential only. Models are not
      // bulk-inserted; users add them via the UI. Exception: DeepSeek (and other first-class presets) get
      // their default catalog auto-inserted on validation, as a backfill.
      const baseUrl = (provider.baseUrl || 'https://openrouter.ai/api').replace(/\/+$/, '');
      if (apiRootIsBareHost(baseUrl)) {
        await seedDeepSeekModels(db, id, baseUrl, credential ?? undefined);
      }
      logger.info('Provider validation: checking OpenAI-compatible API', { providerId: id, baseUrl });

      const modelsResponse = await fetch(`${openAiCompatibleApiRoot(baseUrl)}/models`, {
        headers: openAiCompatibleAuthHeaders(credential),
        signal: AbortSignal.timeout(15000),
      });

      if (!modelsResponse.ok) {
        const errText = await modelsResponse.text().catch(() => '');
        return c.json({ ok: false, error: `API responded with status ${modelsResponse.status}: ${errText.slice(0, 200)}` }, 400);
      }

      logger.info('Provider validation: OpenAI-compatible API call succeeded', { providerId: id });

      // Only update metadata for models the user has already added
      try {
        const modelsData = await modelsResponse.json() as { data?: ProviderModelEntry[] };

        const apiModels = modelsData.data ?? [];
        const apiMap = new Map(apiModels.map(m => [m.id, m]));

        // Update existing models (ones the user previously added); their prices go through the one list writer.
        const existingModels = db.prepare('SELECT id, api_model_id, max_output_tokens FROM models WHERE provider_id = ?').all(id) as Array<{ id: string; api_model_id: string; max_output_tokens: number | null }>;
        // The window and the cap follow the same rule: written only when the provider reported one, so a
        // /models list that says nothing about a model changes nothing.
        const updateModel = db.prepare(`
          UPDATE models SET
            context_window = COALESCE(?, context_window),
            max_output_tokens = COALESCE(?, max_output_tokens),
            updated_at = datetime('now')
          WHERE id = ?
        `);

        let updated = 0;
        for (const existing of existingModels) {
          const apiModel = apiMap.get(existing.api_model_id);
          if (apiModel) {
            const reported = (n: unknown): number | null => (typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : null);
            const reportedWindow = reported(apiModel.context_length) ?? reported(apiModel.top_provider?.context_length);
            // The derived cap `floor(cw / 4)` is exactly 1024 for a 4096-window model (llama.cpp's
            // default `n_ctx`), and a stored cap of 1024 guarantees an empty answer for anything that
            // reasons before it writes, so a derived cap may not fall below the floor; a provider-stated
            // `max_completion_tokens` is taken verbatim. The derivation only fills a blank cap, and only
            // from a window the provider reported.
            const maxOutputTokens = reported(apiModel.top_provider?.max_completion_tokens)
              ?? (reportedWindow !== null && existing.max_output_tokens === null
                ? Math.max(THINKING_OUTPUT_FLOOR_TOKENS, Math.min(Math.floor(reportedWindow / 4), 16384))
                : null);
            updateModel.run(reportedWindow, maxOutputTokens, existing.id);
            updated++;
          }
        }
        writeListPrices(id, apiModels);
        if (updated > 0) logger.info('Updated metadata for existing OpenRouter models', { providerId: id, count: updated });
      } catch (syncErr) {
        logger.warn('Failed to update OpenRouter model metadata', { error: syncErr instanceof Error ? syncErr.message : String(syncErr) });
      }
    } else {
      return c.json({ ok: false, error: `Validation not implemented for provider type: ${provider.type}` }, 400);
    }

    db.prepare(`
      UPDATE providers SET is_validated = 1, validated_at = datetime('now'), updated_at = datetime('now')
      WHERE id = ?
    `).run(id);

    logger.info('Provider validated successfully', { providerId: id });
    clearOn({ kind: 'writer-answered', providerKey: id });   // a waiting summary writer there is re-tested
    return c.json({ ok: true, data: { valid: true } });
  } catch (err) {
    const errorMsg = err instanceof Error ? err.message : String(err);
    const errorDetail = err instanceof Anthropic.APIError
      ? { status: err.status, errorBody: err.error, message: err.message }
      : { message: errorMsg };
    logger.warn('Provider validation failed', {
      providerId: id,
      error: errorMsg,
      detail: errorDetail,
    });
    return c.json({ ok: false, error: 'Validation failed: ' + errorMsg }, 400);
  }
});
