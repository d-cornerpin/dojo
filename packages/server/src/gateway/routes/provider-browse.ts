import { Hono } from 'hono';
import { v4 as uuidv4 } from 'uuid';
import { getDb } from '../../db/connection.js';
import { getProviderCredential } from '../../config/loader.js';
import { createLogger } from '../../logger.js';
import { speaksGeminiApi } from '../../agent/model-contract.js';
import { listGoogleImageModels } from '../../services/image-gemini.js';
import { routeFailure } from './route-failure.js';
import { rowToProvider, rowToModel } from './model-rows.js';
import { openAiCompatibleApiRoot, openAiCompatibleAuthHeaders } from './provider-catalogs.js';

const logger = createLogger('config-routes');

export const providerBrowseRouter = new Hono();

// GET /providers/:id/browse-models?q=search: live search of provider's model catalog (not stored in DB)
providerBrowseRouter.get('/providers/:id/browse-models', async (c) => {
  const db = getDb();
  const providerId = c.req.param('id');
  const query = (c.req.query('q') ?? '').toLowerCase().trim();

  const row = db.prepare('SELECT * FROM providers WHERE id = ?').get(providerId) as Record<string, unknown> | undefined;
  if (!row) return c.json({ ok: false, error: 'Provider not found' }, 404);

  const provider = rowToProvider(row);

  if (provider.type !== 'openai-compatible') {
    return c.json({ ok: false, error: 'Browse is only available for OpenRouter / OpenAI-compatible providers' }, 400);
  }

  const credential = getProviderCredential(providerId);
  // A provider that declares no auth is not one missing its key, and browsing is how a model gets
  // attached to a local server at all.
  if (!credential && provider.authType !== 'none') return c.json({ ok: false, error: 'No credential found' }, 400);

  const addedIds = new Set(
    (db.prepare('SELECT api_model_id FROM models WHERE provider_id = ?').all(providerId) as Array<{ api_model_id: string }>)
      .map(r => r.api_model_id),
  );
  const matchesQuery = (id: string, name: string | undefined): boolean => {
    if (!id || addedIds.has(id)) return false;
    const searchable = `${id} ${name ?? ''}`.toLowerCase();
    return query.split(/\s+/).every(term => searchable.includes(term));
  };

  const baseUrl = (provider.baseUrl || 'https://openrouter.ai/api').replace(/\/+$/, '');
  const apiRoot = openAiCompatibleApiRoot(baseUrl);

  // OpenRouter's /v1/models defaults to output_modalities=text, so image /
  // video / audio-only generators (flux, seedance, etc.) are absent unless we
  // ask for them explicitly. Request the full modality union so the catalog
  // search can surface media-generation models, not just chat/LLMs. Harmless
  // for plain OpenAI-compatible providers, but only OpenRouter honours it.
  const modelsUrl = baseUrl.includes('openrouter.ai')
    ? `${apiRoot}/models?output_modalities=text,image,audio,video`
    : `${apiRoot}/models`;

  try {
    if (speaksGeminiApi(provider)) {
      const rows = await listGoogleImageModels(provider.baseUrl, credential ?? '');
      return c.json({ ok: true, data: rows.filter(m => matchesQuery(m.apiModelId, m.name)).slice(0, 50) });
    }

    const response = await fetch(modelsUrl, {
      headers: openAiCompatibleAuthHeaders(credential),
      signal: AbortSignal.timeout(15000),
    });

    if (!response.ok) {
      return c.json({ ok: false, error: `Provider API returned ${response.status}` }, 502);
    }

    const data = await response.json() as {
      data?: Array<{
        id: string;
        name?: string;
        context_length?: number;
        top_provider?: { max_completion_tokens?: number; context_length?: number };
        pricing?: Record<string, string | undefined>;
        architecture?: { modality?: string; output_modalities?: string[] };
      }>;
    };

    const filtered = (data.data ?? [])
      .filter(m => matchesQuery(m.id, m.name))
      .slice(0, 50) // Limit results
      .map(m => {
        const contextWindow = m.context_length ?? m.top_provider?.context_length ?? null;
        const maxOutputTokens = m.top_provider?.max_completion_tokens ?? null;
        const inputCostPerM = m.pricing?.prompt ? parseFloat(m.pricing.prompt) * 1_000_000 : null;
        const outputCostPerM = m.pricing?.completion ? parseFloat(m.pricing.completion) * 1_000_000 : null;

        // priceAvailable = the catalog reports at least one nonzero price
        // for this model. OpenRouter lists media-only generators (seedance,
        // lyria, flux) with all-zero pricing, so they surface as
        // price-unavailable and the Add modal asks the user to enter one.
        const priceAvailable = Object.values(m.pricing ?? {}).some(v => {
          const n = parseFloat(String(v));
          return Number.isFinite(n) && n > 0;
        });
        const outputModalities = m.architecture?.output_modalities ?? [];

        return {
          apiModelId: m.id,
          name: m.name || m.id.split('/').pop() || m.id,
          contextWindow,
          maxOutputTokens,
          inputCostPerM,
          outputCostPerM,
          priceAvailable,
          outputModalities,
        };
      });

    return c.json({ ok: true, data: filtered });
  } catch (err) {
    return routeFailure(c, logger, err, { status: 502, prefix: 'Failed to browse models: ' });
  }
});

// POST /providers/:id/add-model: add a single model from the provider's catalog to the DB
providerBrowseRouter.post('/providers/:id/add-model', async (c) => {
  const db = getDb();
  const providerId = c.req.param('id');

  const body = await c.req.json().catch(() => null);
  if (!body?.apiModelId) return c.json({ ok: false, error: 'apiModelId is required' }, 400);

  const existing = db.prepare('SELECT id FROM providers WHERE id = ?').get(providerId);
  if (!existing) return c.json({ ok: false, error: 'Provider not found' }, 404);

  const alreadyAdded = db.prepare('SELECT id FROM models WHERE provider_id = ? AND api_model_id = ?').get(providerId, body.apiModelId);
  if (alreadyAdded) return c.json({ ok: false, error: 'Model already added' }, 409);

  // If the caller provided explicit capabilities (manual add for models
  // not in the provider catalog), use those directly. Otherwise start
  // empty and probe.
  const explicitCapabilities = Array.isArray(body.capabilities)
    ? body.capabilities.filter((c: unknown) => typeof c === 'string')
    : null;

  // Token rows use the input/output $/M-token columns; every other unit (megapixel / second / minute /
  // character / item) stores a single cost_per_unit and leaves the token columns null. A null
  // cost_per_unit means "unknown" (the user left it blank). costPerMegapixel is still mirrored to the legacy column.
  const ADD_VALID_UNITS = ['token', 'megapixel', 'second', 'character', 'minute', 'item'] as const;
  const pricingUnit: typeof ADD_VALID_UNITS[number] =
    ADD_VALID_UNITS.includes(body.pricingUnit) ? body.pricingUnit : 'token';
  const isTokenPriced = pricingUnit === 'token';
  // Prefer the unified costPerUnit; fall back to the legacy
  // costPerMegapixel when a client still sends that for megapixel rows.
  const rawUnitCost =
    typeof body.costPerUnit === 'number' && body.costPerUnit >= 0
      ? body.costPerUnit
      : pricingUnit === 'megapixel' && typeof body.costPerMegapixel === 'number' && body.costPerMegapixel >= 0
        ? body.costPerMegapixel
        : null;
  const costPerUnit = isTokenPriced ? null : rawUnitCost;
  const costPerMegapixel = pricingUnit === 'megapixel' ? rawUnitCost : null;

  const modelId = uuidv4();
  // The add form flags a price the owner typed with priceSetByOwner; the mark guards the token columns,
  // so only a token row takes it and the price syncs leave it alone from then on.
  db.prepare(`
    INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window, max_output_tokens, input_cost_per_m, output_cost_per_m, pricing_unit, cost_per_unit, cost_per_megapixel, price_set_by_owner, is_enabled, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, datetime('now'), datetime('now'))
  `).run(
    modelId, providerId,
    body.name ?? body.apiModelId,
    body.apiModelId,
    JSON.stringify(explicitCapabilities ?? []),
    body.contextWindow ?? null,
    body.maxOutputTokens ?? null,
    isTokenPriced ? (body.inputCostPerM ?? null) : null,
    isTokenPriced ? (body.outputCostPerM ?? null) : null,
    pricingUnit,
    costPerUnit,
    costPerMegapixel,
    isTokenPriced && body.priceSetByOwner === true ? 1 : 0,
  );

  // Probe capabilities from the provider catalog only if the caller supplied none: for a manually-added
  // model the probe would return empty and overwrite the user's selection.
  if (!explicitCapabilities) {
    const { probeAndStoreCapabilities, probeByCall } = await import('../../services/capabilities.js');
    try {
      await probeAndStoreCapabilities(modelId);
    } catch (err) {
      logger.warn('Capability probe failed on add-model', {
        providerId,
        apiModelId: body.apiModelId,
        error: err instanceof Error ? err.message : String(err),
      });
    }
    // A plain server's model gets one test call: what it showed is stored, and a model that did not answer is not added.
    const verdict = await probeByCall(modelId);
    if (verdict === 'none') {
      db.prepare('DELETE FROM models WHERE id = ?').run(modelId);
      const name = body.name ?? body.apiModelId;
      return c.json({ ok: false, error: `${name} did not answer a test call. Check that the server is running and the model name is right, then add it again.` }, 422);
    }
    if (verdict) {
      db.prepare("UPDATE models SET capabilities = ?, updated_at = datetime('now') WHERE id = ?")
        .run(JSON.stringify(verdict === 'tools' ? ['text', 'tools'] : ['text']), modelId);
    }
  }

  // For Ollama models, compute and persist a RAM-aware num_ctx recommendation
  // so the Settings UI has a sensible pre-filled default. Non-Ollama
  // providers are a no-op inside the helper.
  try {
    const { computeAndStoreRecommendedNumCtx } = await import('../../services/num-ctx-calculator.js');
    await computeAndStoreRecommendedNumCtx(modelId);
  } catch (err) {
    logger.warn('num_ctx recommendation failed on add-model', {
      providerId,
      apiModelId: body.apiModelId,
      error: err instanceof Error ? err.message : String(err),
    });
  }

  // Seed the generation parameter spec from the family registry. Runs after
  // the capability probe (it keys off video_generation) and is a no-op for
  // non-video models or rows that already carry a spec.
  try {
    const { seedGenerationParams } = await import('../../services/generation-params.js');
    seedGenerationParams(modelId);
  } catch (err) {
    logger.warn('Generation-params seed failed on add-model', {
      providerId,
      apiModelId: body.apiModelId,
      error: err instanceof Error ? err.message : String(err),
    });
  }

  // Seed the TTS voice catalog from the family registry. No-op for
  // non-audio-generation models, models with no family seed, or rows that
  // already carry a catalog.
  try {
    const { seedVoiceCatalog } = await import('../../services/voice-catalog.js');
    seedVoiceCatalog(modelId);
  } catch (err) {
    logger.warn('Voice-catalog seed failed on add-model', {
      providerId,
      apiModelId: body.apiModelId,
      error: err instanceof Error ? err.message : String(err),
    });
  }

  const row = db.prepare('SELECT * FROM models WHERE id = ?').get(modelId) as Record<string, unknown>;
  logger.info('Model added from catalog', { providerId, apiModelId: body.apiModelId });

  return c.json({ ok: true, data: rowToModel(row) }, 201);
});
