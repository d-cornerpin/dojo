import { Hono } from 'hono';
import { v4 as uuidv4 } from 'uuid';
import Anthropic from '@anthropic-ai/sdk';
import { getDb } from '../../db/connection.js';
import { getProviderCredential } from '../../config/loader.js';
import { THINKING_OUTPUT_FLOOR_TOKENS } from '../../agent/model.js';
import { clearOn } from '../../memory/writer.js';
import { noteProviderSuccess } from '../../providers/billing-breaker.js';
import { probeAndStoreCapabilities } from '../../services/capabilities.js';
import { createLogger } from '../../logger.js';
import { getOllamaModelInfo } from '../../services/ollama.js';
import { STANDARD_DECISION_MODEL } from '../../services/local-standard.js';
import { apiRootIsBareHost, speaksGeminiApi } from '../../agent/model-contract.js';
import { checkGoogleKey } from '../../services/image-gemini.js';
import { rowToProvider } from './model-rows.js';
import {
  seedDeepSeekModels, fetchAnthropicModels, anthropicClient, storeListedModels, unlistedOpenAIModels, positiveOrNull,
  openAiCompatibleApiRoot, openAiCompatibleAuthHeaders, REPORTED_LIMITS,
} from './provider-catalogs.js';
import { agentsUnderFloor, tellNewlyUnderFloor } from '../../agent/main-model-floor.js';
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
  const credential = provider.authType === 'none' ? null : getProviderCredential(id);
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

  // What is being checked: an edit that lands during the check makes this answer about another connection.
  const connection = (): string => JSON.stringify([db.prepare('SELECT base_url, auth_type FROM providers WHERE id = ?').get(id), getProviderCredential(id)]);
  const checked = connection();
  const replaced = (): boolean => connection() !== checked;
  const under = agentsUnderFloor();

  try {
    if (provider.type === 'ollama') {
      const baseUrl = provider.baseUrl || 'http://localhost:11434';
      logger.info('Provider validation: checking Ollama', { providerId: id, baseUrl });
      const response = await fetch(`${baseUrl}/api/tags`, { signal: AbortSignal.timeout(5000) });
      if (!response.ok) {
        throw Object.assign(new Error(`Ollama responded with status ${response.status}`), { status: response.status });
      }
      const data = await response.json() as { models?: Array<{ name: string; size: number; details?: { parameter_size?: string; family?: string } }> };
      const ollamaModels = data.models ?? [];
      logger.info('Provider validation: Ollama responded', { providerId: id, modelCount: ollamaModels.length });

      // Auto-insert/update discovered models with per-model metadata from /api/show
      const insertModel = db.prepare(`
        INSERT OR IGNORE INTO models (id, provider_id, name, api_model_id, capabilities, context_window, max_output_tokens, input_cost_per_m, output_cost_per_m, is_enabled, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, 0, datetime('now'), datetime('now'))
      `);
      // A new row the server says nothing about is "not set"; a stored one follows `REPORTED_LIMITS`.
      const updateModel = db.prepare(`UPDATE models SET ${REPORTED_LIMITS} WHERE provider_id = @providerId AND api_model_id = @name`);

      for (const m of ollamaModels) {
        if (m.name === STANDARD_DECISION_MODEL.windowTag) continue;   // the Dojo's own window tag, never a pickable model
        const capabilities = ['chat'];
        const nameLower = m.name.toLowerCase();
        if (nameLower.includes('code') || nameLower.includes('coder') || nameLower.includes('deepseek')) capabilities.push('code');
        if (nameLower.includes('vision') || nameLower.includes('llava')) capabilities.push('vision');

        const modelInfo = await getOllamaModelInfo(m.name, baseUrl);
        const contextWindow = modelInfo?.contextWindow ?? null;
        const maxOutputTokens = modelInfo?.maxOutputTokens ?? null;
        if (replaced()) break;

        const existing = db.prepare('SELECT id FROM models WHERE provider_id = ? AND api_model_id = ?').get(id, m.name);
        if (existing) {
          updateModel.run({ window: contextWindow, cap: maxOutputTokens, providerId: id, name: m.name });
        } else {
          const modelId = uuidv4();
          insertModel.run(modelId, id, m.name, m.name, JSON.stringify(capabilities), contextWindow, maxOutputTokens);
          await probeAndStoreCapabilities(modelId);   // the server's own answer replaces the name's guess
        }
      }
      logger.info('Ollama models synced', { providerId: id, count: ollamaModels.length });
    } else if (provider.type === 'anthropic' && provider.authType === 'agent-sdk') {
      logger.info('Provider validation: checking Agent SDK auth', { providerId: id });
      const { checkSdkAuth } = await import('../../providers/anthropic-sdk-auth.js');
      const sdkResult = await checkSdkAuth();
      if (!sdkResult.authenticated) {
        throw Object.assign(new Error(`Agent SDK auth failed: ${sdkResult.error ?? 'not authenticated'}`), { status: 401 });
      }
      logger.info('Provider validation: Agent SDK auth verified', { providerId: id });

      // Agent SDK models: family-level only (SDK always uses the latest version)
      const sdkModels = [
        { name: 'Claude Opus (latest)', apiModelId: 'opus', contextWindow: 200000, maxOutputTokens: 32768 },
        { name: 'Claude Sonnet (latest)', apiModelId: 'sonnet', contextWindow: 200000, maxOutputTokens: 64000 },
        { name: 'Claude Haiku (latest)', apiModelId: 'haiku', contextWindow: 200000, maxOutputTokens: 8192 },
      ];
      const insertModel = db.prepare(`
        INSERT OR IGNORE INTO models (id, provider_id, name, api_model_id, capabilities, context_window, max_output_tokens, is_enabled, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, 0, datetime('now'), datetime('now'))
      `);
      for (const m of sdkModels) {
        const modelId = `${id}_${m.apiModelId}`;
        insertModel.run(modelId, id, m.name, m.apiModelId, JSON.stringify(['chat', 'code', 'analysis', 'tools']), m.contextWindow, m.maxOutputTokens);
      }
    } else if (provider.type === 'anthropic') {
      const { client, signIn } = anthropicClient(credential!, provider.authType);
      logger.info('Provider validation: calling Anthropic API', { providerId: id, authType: signIn ? 'oauth' : 'api_key' });
      // Reading the model list is the key check. A sign-in token that may not read it is checked with one message.
      const listed = await fetchAnthropicModels(client).catch(async (err: unknown) => {
        if (!signIn) throw err;
        await client.messages.create({ model: 'claude-haiku-5-5', max_tokens: 10, messages: [{ role: 'user', content: 'Hi' }] });
        return [];
      });
      logger.info('Provider validation: Anthropic API call succeeded', { providerId: id });
      await storeListedModels(db, id, replaced() ? [] : listed);
    } else if (provider.type === 'openai') {
      logger.info('Provider validation: checking OpenAI API', { providerId: id });

      const response = await fetch('https://api.openai.com/v1/models', {
        headers: { 'Authorization': `Bearer ${credential}` },
        signal: AbortSignal.timeout(10000),
      });

      if (!response.ok) {
        const errText = await response.text().catch(() => '');
        throw Object.assign(new Error(`OpenAI API responded with status ${response.status}: ${errText.slice(0, 200)}`), { status: response.status });
      }

      logger.info('Provider validation: OpenAI API call succeeded', { providerId: id });

      try {
        const data = await response.json() as { data?: Array<{ id: string }> };
        await storeListedModels(db, id, replaced() ? [] : unlistedOpenAIModels(data.data ?? []));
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
        throw Object.assign(new Error(`API responded with status ${modelsResponse.status}: ${errText.slice(0, 200)}`), { status: modelsResponse.status });
      }

      logger.info('Provider validation: OpenAI-compatible API call succeeded', { providerId: id });

      // Only update metadata for models the user has already added
      try {
        const modelsData = await modelsResponse.json() as { data?: ProviderModelEntry[] };

        const apiModels = replaced() ? [] : modelsData.data ?? [];
        const apiMap = new Map(apiModels.map(m => [m.id, m]));

        // Update existing models (ones the user previously added); their prices go through the one list writer.
        const existingModels = db.prepare('SELECT id, api_model_id, max_output_tokens FROM models WHERE provider_id = ?').all(id) as Array<{ id: string; api_model_id: string; max_output_tokens: number | null }>;
        const updateModel = db.prepare(`UPDATE models SET ${REPORTED_LIMITS} WHERE id = @id`);

        let updated = 0;
        for (const existing of existingModels) {
          const apiModel = apiMap.get(existing.api_model_id);
          if (apiModel) {
            const reportedWindow = positiveOrNull(apiModel.context_length) ?? positiveOrNull(apiModel.top_provider?.context_length);
            // The derived cap `floor(cw / 4)` is exactly 1024 for a 4096-window model (llama.cpp's
            // default `n_ctx`), and a stored cap of 1024 guarantees an empty answer for anything that
            // reasons before it writes, so a derived cap may not fall below the floor; a provider-stated
            // `max_completion_tokens` is taken verbatim. The derivation only fills a blank cap, and only
            // from a window the provider reported.
            const maxOutputTokens = positiveOrNull(apiModel.top_provider?.max_completion_tokens)
              ?? (reportedWindow !== null && existing.max_output_tokens === null
                ? Math.max(THINKING_OUTPUT_FLOOR_TOKENS, Math.min(Math.floor(reportedWindow / 4), 16384))
                : null);
            updateModel.run({ window: reportedWindow, cap: maxOutputTokens, id: existing.id });
            updated++;
          }
        }
        writeListPrices(id, apiModels);
        if (updated > 0) logger.info('Updated metadata for existing provider models', { providerId: id, count: updated });
      } catch (syncErr) {
        logger.warn('Failed to update provider model metadata', { error: syncErr instanceof Error ? syncErr.message : String(syncErr) });
      }
    } else {
      return c.json({ ok: false, error: `Validation not implemented for provider type: ${provider.type}` }, 400);
    }

    tellNewlyUnderFloor(under);   // whatever the outcome below, a lowered window is told
    if (replaced()) return c.json({ ok: false, error: 'This provider was changed while it was being checked. Sync it again.' }, 409);

    db.prepare(`
      UPDATE providers SET is_validated = 1, validated_at = datetime('now'), updated_at = datetime('now')
      WHERE id = ?
    `).run(id);

    logger.info('Provider validated successfully', { providerId: id });
    noteProviderSuccess(id);   // the owner topped up or changed something: dial it again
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
    const status = (err as { status?: number }).status;
    return c.json({ ok: false, error: status === 401 || status === 403
      ? 'The provider did not accept the key or sign-in. Enter it again in Settings, then save.'
      : 'The provider could not be checked. Check that the address is right and the provider is running, then try again.' }, 400);
  }
});
