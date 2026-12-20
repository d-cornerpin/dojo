import { Hono } from 'hono';
import { v4 as uuidv4 } from 'uuid';
import Anthropic from '@anthropic-ai/sdk';
import { getDb } from '../../db/connection.js';
import { setProviderCredential, clearSecretsCache } from '../../config/loader.js';
import { clearClientCache } from '../../agent/model.js';
import { clearOn } from '../../memory/writer.js';
import { CreateProviderSchema } from '../../config/schema.js';
import { createLogger } from '../../logger.js';
import { isStandardModelRow } from '../../services/local-standard.js';
import type { Provider } from '@dojo/shared';
import { apiRootIsBareHost } from '../../agent/model-contract.js';
import { rowToProvider } from './model-rows.js';
import { agentsOnModel, forgetModelReferences } from './models.js';
import { ANTHROPIC_MODELS_FALLBACK, OPENAI_MODELS, seedDeepSeekModels, fetchAnthropicModels } from './provider-catalogs.js';
import { reassignAffectedAgents, cheapestAgentModel } from '../../agent/main-model-floor.js';

const logger = createLogger('config-routes');

export const providersRouter = new Hono();

// GET /providers
providersRouter.get('/providers', (c) => {
  const db = getDb();
  const rows = db.prepare("SELECT * FROM providers WHERE id != '__system__' ORDER BY created_at DESC").all() as Array<Record<string, unknown>>;

  const providers: Provider[] = rows.map(rowToProvider);
  return c.json({ ok: true, data: providers });
});

// POST /providers
providersRouter.post('/providers', async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = CreateProviderSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ ok: false, error: parsed.error.issues.map(i => i.message).join(', ') }, 400);
  }

  const { id, name, type, baseUrl, authType, credential, behavesLike, firstChunkTimeoutMs, streamIdleTimeoutMs, prefillTokensPerSec } = parsed.data;
  const db = getDb();

  const existing = db.prepare('SELECT id FROM providers WHERE id = ?').get(id);
  if (existing) {
    db.prepare(`
      UPDATE providers SET name = ?, type = ?, base_url = ?, auth_type = ?, behaves_like = ?, first_chunk_timeout_ms = ?, stream_idle_timeout_ms = ?, prefill_tokens_per_sec = ?, updated_at = datetime('now')
      WHERE id = ?
    `).run(name, type, baseUrl ?? null, authType, behavesLike ?? null, firstChunkTimeoutMs ?? null, streamIdleTimeoutMs ?? null, prefillTokensPerSec ?? null, id);

    if (credential) {
      setProviderCredential(id, credential, authType as 'api_key' | 'oauth');
      clearClientCache(id);
    }

    const updated = db.prepare('SELECT * FROM providers WHERE id = ?').get(id);
    clearOn({ kind: 'writer-answered', providerKey: id });   // the owner saved this provider: a summary span waiting on a writer there is re-tested
    return c.json({ ok: true, data: updated });
  }

  // Store credential securely (skip for Ollama which has no auth)
  if (credential) {
    logger.info('Storing provider credential', {
      providerId: id,
      authType,
      credentialLength: credential.length, // never log secret bytes
    });
    setProviderCredential(id, credential, authType as 'api_key' | 'oauth');
    clearClientCache(id);
  } else {
    logger.info('No credential to store (local provider)', { providerId: id });
  }

  // Insert provider into DB. `behaves_like` (the owner's declared dialect behind the URL) is NULL for
  // every preset. A re-POST over an existing id is a full replace of the identity fields, which includes
  // `behaves_like`, the patience pair and the prefill throughput (omitting one clears it), so the
  // dashboard edits the last two through their own PATCH routes, never a re-POST.
  db.prepare(`
    INSERT INTO providers (id, name, type, base_url, auth_type, behaves_like, first_chunk_timeout_ms, stream_idle_timeout_ms, prefill_tokens_per_sec, is_validated, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, datetime('now'), datetime('now'))
  `).run(id, name, type, baseUrl ?? null, authType, behavesLike ?? null, firstChunkTimeoutMs ?? null, streamIdleTimeoutMs ?? null, prefillTokensPerSec ?? null);

  // Auto-insert models for Anthropic providers (dynamically fetched, with fallback)
  if (type === 'anthropic') {
    let anthropicModels: Awaited<ReturnType<typeof fetchAnthropicModels>> = ANTHROPIC_MODELS_FALLBACK;
    if (credential) {
      try {
        const useOAuth = authType === 'oauth' || credential.includes('sk-ant-oat');
        const client = useOAuth
          ? new Anthropic({
              authToken: credential,
              defaultHeaders: {
                'anthropic-beta': 'oauth-2025-04-20,claude-code-20250219,interleaved-thinking-2025-05-14',
                'User-Agent': 'dojo-platform',
              },
            })
          : new Anthropic({ apiKey: credential });
        anthropicModels = await fetchAnthropicModels(client);
      } catch {
        logger.warn('Could not fetch models dynamically at provider creation, using fallback');
      }
    }

    const insertModel = db.prepare(`
      INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window, max_output_tokens, input_cost_per_m, output_cost_per_m, is_enabled, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, datetime('now'), datetime('now'))
    `);

    for (const model of anthropicModels) {
      insertModel.run(
        uuidv4(),
        id,
        model.name,
        model.apiModelId,
        JSON.stringify(model.capabilities),
        model.contextWindow,
        model.maxOutputTokens,
        model.inputCostPerM,
        model.outputCostPerM,
      );
    }
    logger.info('Auto-inserted Anthropic models', { providerId: id, count: anthropicModels.length });
  }

  // Auto-insert known models for OpenAI providers
  if (type === 'openai') {
    const insertModel = db.prepare(`
      INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window, max_output_tokens, input_cost_per_m, output_cost_per_m, is_enabled, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, datetime('now'), datetime('now'))
    `);

    for (const model of OPENAI_MODELS) {
      const capabilities = ['chat', 'code', 'tools'];
      if (model.apiModelId.includes('gpt-4o') || model.apiModelId.includes('gpt-5')) {
        capabilities.push('vision');
      }
      insertModel.run(
        uuidv4(), id, model.name, model.apiModelId,
        JSON.stringify(capabilities),
        model.contextWindow, model.maxOutputTokens,
        model.inputCostPerM, model.outputCostPerM,
      );
    }

    if (credential) {
      try {
        const response = await fetch('https://api.openai.com/v1/models', {
          headers: { 'Authorization': `Bearer ${credential}` },
          signal: AbortSignal.timeout(10000),
        });
        if (response.ok) {
          const data = await response.json() as { data?: Array<{ id: string; owned_by?: string }> };
          const apiModels = (data.data ?? []).filter(m => m.id.startsWith('gpt-') || m.id.match(/^o[1-4]/));
          const knownIds = new Set(OPENAI_MODELS.map(m => m.apiModelId));
          const insertExtra = db.prepare(`
            INSERT OR IGNORE INTO models (id, provider_id, name, api_model_id, capabilities, context_window, max_output_tokens, input_cost_per_m, output_cost_per_m, is_enabled, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, datetime('now'), datetime('now'))
          `);
          for (const m of apiModels) {
            if (!knownIds.has(m.id)) {
              insertExtra.run(
                uuidv4(), id, m.id, m.id,
                JSON.stringify(['chat', 'code', 'tools']),
                null, null, null, null,   // a model the catalog does not list has no known window, cap or price
              );
            }
          }
        }
      } catch {
        logger.warn('Could not discover additional OpenAI models from API');
      }
    }

    logger.info('Auto-inserted OpenAI models', { providerId: id, count: OPENAI_MODELS.length });
  }

  // Auto-insert DeepSeek models when the provider is openai-compatible AND the baseUrl points at
  // api.deepseek.com: the hardcoded reference catalog (metadata /models does not return: window, max
  // output, capabilities, costs) plus a live /models fetch for IDs we do not know yet.
  if (type === 'openai-compatible' && apiRootIsBareHost(baseUrl)) {
    await seedDeepSeekModels(db, id, baseUrl, credential);
  }

  const row = db.prepare('SELECT * FROM providers WHERE id = ?').get(id) as Record<string, unknown>;
  logger.info('Provider created', { providerId: id, type });
  clearOn({ kind: 'writer-answered', providerKey: id });   // its models may be a waiting summary span's writers

  return c.json({ ok: true, data: rowToProvider(row) }, 201);
});

// DELETE /providers/:id
providersRouter.delete('/providers/:id', async (c) => {
  try {
    const db = getDb();
    const id = c.req.param('id');

    const existing = db.prepare('SELECT id FROM providers WHERE id = ?').get(id);
    if (!existing) {
      return c.json({ ok: false, error: 'Provider not found' }, 404);
    }

    const providerModels = db.prepare('SELECT id FROM models WHERE provider_id = ?').all(id) as Array<{ id: string }>;
    const modelIds = providerModels.map(m => m.id);

    // The Dojo's own two models live on the local provider; deleting it would take the Dojo's memory work down.
    if (modelIds.some(isStandardModelRow)) {
      return c.json({ ok: false, error: 'The Dojo itself runs on a model from this provider for memory summaries and quick checks, so this provider stays.' }, 409);
    }

    // Agents and service-agent settings on these models move to the cheapest model that can run an agent, with the
    // usual change note. With none to move live agents to, the delete is refused: nothing is moved, nothing is deleted.
    const moveTo = await cheapestAgentModel(modelIds);
    if (!moveTo && modelIds.some((mid) => agentsOnModel(mid).length > 0)) {
      return c.json({ ok: false, error: 'This provider\'s models are the only ones your agents can run on. Add another model first, then delete this one.' }, 409);
    }
    await reassignAffectedAgents(modelIds, moveTo);

    // A terminated agent that still names one of these models is cleared so it points at nothing that is gone.
    for (const mid of modelIds) {
      db.prepare("UPDATE agents SET model_id = NULL WHERE model_id = ?").run(mid);
    }

    // Remove tier rows and clear the model config keys (same forget list as the model delete)
    for (const mid of modelIds) {
      forgetModelReferences(mid);
    }

    // Temporarily disable FK constraints, delete everything, re-enable, always restore the
    // pragma, even when a delete throws, so the shared connection is never left unguarded.
    try {
      db.exec('PRAGMA foreign_keys = OFF');
      db.prepare('DELETE FROM models WHERE provider_id = ?').run(id);
      db.prepare('DELETE FROM providers WHERE id = ?').run(id);
    } finally {
      db.exec('PRAGMA foreign_keys = ON');
    }
    clearClientCache(id);
    clearSecretsCache();
    logger.info('Provider deleted', { providerId: id, modelsRemoved: modelIds.length });

    return c.json({ ok: true, data: { message: 'Provider deleted' } });
  } catch (err) {
    logger.error('Failed to delete provider', { error: err instanceof Error ? err.message : String(err) });
    return c.json({ ok: false, error: err instanceof Error ? err.message : 'Delete failed' }, 500);
  }
});
