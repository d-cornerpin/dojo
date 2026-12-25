import { Hono } from 'hono';
import { getDb } from '../../db/connection.js';
import { setProviderCredential, removeProviderCredential } from '../../config/loader.js';
import { clearClientCache } from '../../agent/model.js';
import { clearOn } from '../../memory/writer.js';
import { CreateProviderSchema } from '../../config/schema.js';
import { createLogger } from '../../logger.js';
import { isStandardModelRow } from '../../services/local-standard.js';
import type { Provider } from '@dojo/shared';
import { apiRootIsBareHost } from '../../agent/model-contract.js';
import { rowToProvider } from './model-rows.js';
import { forgetModelReferences } from './models.js';
import { OPENAI_MODELS, seedDeepSeekModels, fetchAnthropicModels, anthropicClient, storeListedModels, unlistedOpenAIModels, type ListedModel } from './provider-catalogs.js';
import { noteProviderSuccess } from '../../providers/billing-breaker.js';
import { reassignAffectedAgents, cheapestAgentModel, strandedBy } from '../../agent/main-model-floor.js';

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

  // Store credential securely; a sign-in that uses no key keeps none, so the next server never gets the last one's.
  if (authType === 'none' || authType === 'agent-sdk') {
    removeProviderCredential(id);
  } else if (credential) {
    logger.info('Storing provider credential', {
      providerId: id,
      authType,
      credentialLength: credential.length, // never log secret bytes
    });
    setProviderCredential(id, credential, authType);
  }
  // The saved connection is tried afresh.
  clearClientCache(id);
  noteProviderSuccess(id);

  const existing = db.prepare('SELECT id FROM providers WHERE id = ?').get(id);
  if (existing) {
    // A second save replaces the connection, so it is unchecked until the next check.
    db.prepare(`
      UPDATE providers SET name = ?, type = ?, base_url = ?, auth_type = ?, behaves_like = ?, first_chunk_timeout_ms = ?, stream_idle_timeout_ms = ?, prefill_tokens_per_sec = ?, is_validated = 0, validated_at = NULL, updated_at = datetime('now')
      WHERE id = ?
    `).run(name, type, baseUrl ?? null, authType, behavesLike ?? null, firstChunkTimeoutMs ?? null, streamIdleTimeoutMs ?? null, prefillTokensPerSec ?? null, id);

    const updated = db.prepare('SELECT * FROM providers WHERE id = ?').get(id) as Record<string, unknown>;
    clearOn({ kind: 'writer-answered', providerKey: id });   // the owner saved this provider: a summary span waiting on a writer there is re-tested
    return c.json({ ok: true, data: rowToProvider(updated) });
  }

  // Insert provider into DB. `behaves_like` (the owner's declared dialect behind the URL) is NULL for
  // every preset. A re-POST over an existing id is a full replace of the identity fields, which includes
  // `behaves_like`, the patience pair and the prefill throughput (omitting one clears it), so the
  // dashboard edits the last two through their own PATCH routes, never a re-POST.
  db.prepare(`
    INSERT INTO providers (id, name, type, base_url, auth_type, behaves_like, first_chunk_timeout_ms, stream_idle_timeout_ms, prefill_tokens_per_sec, is_validated, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, datetime('now'), datetime('now'))
  `).run(id, name, type, baseUrl ?? null, authType, behavesLike ?? null, firstChunkTimeoutMs ?? null, streamIdleTimeoutMs ?? null, prefillTokensPerSec ?? null);

  // Anthropic: what the live list gives. With no key, or a list that cannot be read, the check that follows adds them.
  if (type === 'anthropic' && credential) {
    try {
      await storeListedModels(db, id, await fetchAnthropicModels(anthropicClient(credential, authType).client));
    } catch (err) {
      logger.warn('Could not read the Anthropic model list, no models added yet', {
        providerId: id, error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  // OpenAI: the reference table, plus the live models it does not know.
  if (type === 'openai') {
    let extras: ListedModel[] = [];
    if (credential) {
      try {
        const response = await fetch('https://api.openai.com/v1/models', {
          headers: { 'Authorization': `Bearer ${credential}` },
          signal: AbortSignal.timeout(10000),
        });
        if (response.ok) {
          const data = await response.json() as { data?: Array<{ id: string }> };
          extras = unlistedOpenAIModels(data.data ?? []);
        }
      } catch {
        logger.warn('Could not discover additional OpenAI models from API');
      }
    }
    await storeListedModels(db, id, [...OPENAI_MODELS, ...extras]);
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
    if ((await strandedBy(modelIds)).length > 0) {
      return c.json({ ok: false, error: 'This provider\'s models are the only ones your agents can run on. Add another model first, then delete this one.' }, 409);
    }
    await reassignAffectedAgents(modelIds, await cheapestAgentModel(modelIds));

    // A terminated agent that still names one of these models is cleared so it points at nothing that is gone.
    for (const mid of modelIds) {
      db.prepare("UPDATE agents SET model_id = NULL WHERE model_id = ?").run(mid);
    }

    // Remove tier rows and clear the model config keys (same forget list as the model delete)
    for (const mid of modelIds) {
      forgetModelReferences(mid);
    }

    // First, so a key that cannot be removed stops the delete instead of staying behind unseen.
    removeProviderCredential(id);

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
    logger.info('Provider deleted', { providerId: id, modelsRemoved: modelIds.length });

    return c.json({ ok: true, data: { message: 'Provider deleted' } });
  } catch (err) {
    logger.error('Failed to delete provider', { error: err instanceof Error ? err.message : String(err) });
    return c.json({ ok: false, error: err instanceof Error ? err.message : 'Delete failed' }, 500);
  }
});
