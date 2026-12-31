import { Hono } from 'hono';
import { getDb } from '../../db/connection.js';
import { createLogger } from '../../logger.js';
import { EnableModelsSchema } from '../../config/schema.js';
import { STANDARD_ROW_STAYS, isStandardModelRow, standardModelRowId } from '../../services/local-standard.js';
import { HELPER_MIN_WINDOW, LOCAL_MODEL_SETTING_KEYS, agentModelCandidates, cheapestAgentModel, floorFor, reassignAffectedAgents, strandedBy } from '../../agent/main-model-floor.js';
import { bumpToolConfigGeneration } from '../../agent/tool-config-generation.js';
import type { Model } from '@dojo/shared';
import { rowToModel } from './model-rows.js';

const logger = createLogger('config-routes');

export const modelsRouter = new Hono();

interface ModelUsage {
  modelId: string;
  modelName: string;
  usedBy: Array<{ type: 'agent' | 'pm_model' | 'dreamer_model'; id: string; name: string }>;
}

function getModelUsage(modelId: string): ModelUsage {
  const db = getDb();
  const model = db.prepare('SELECT id, name FROM models WHERE id = ?').get(modelId) as { id: string; name: string } | undefined;
  const usedBy: ModelUsage['usedBy'] = [];

  for (const a of agentsOnModel(modelId)) {
    usedBy.push({ type: 'agent', id: a.id, name: a.name });
  }

  const pmModel = db.prepare("SELECT value FROM config WHERE key = 'pm_agent_model'").get() as { value: string } | undefined;
  if (pmModel?.value === modelId) {
    usedBy.push({ type: 'pm_model', id: 'pm_agent_model', name: 'PM Agent Default Model' });
  }

  const dreamerModel = db.prepare("SELECT value FROM config WHERE key = 'dreaming_model_id'").get() as { value: string } | undefined;
  if (dreamerModel?.value === modelId) {
    usedBy.push({ type: 'dreamer_model', id: 'dreaming_model_id', name: 'Dreamer Model' });
  }

  return { modelId, modelName: model?.name ?? modelId, usedBy };
}

/**
 * Remove every reference the rest of the DB still holds to a model: the router tier rows it
 * sits in and the config keys that can point at it. Shared by the provider delete (which
 * forgets several models at once, with FKs off) and the single-model delete, so the two
 * forget-lists cannot drift.
 */
export function forgetModelReferences(modelId: string): void {
  const db = getDb();
  db.prepare('DELETE FROM router_tier_models WHERE model_id = ?').run(modelId);
  for (const key of LOCAL_MODEL_SETTING_KEYS) {
    db.prepare('DELETE FROM config WHERE key = ? AND value = ?').run(key, modelId);
  }
  bumpToolConfigGeneration();
}

// GET /models (all models)
modelsRouter.get('/models', (c) => {
  const db = getDb();
  // Each model row brings its provider in the same read: no row costs a query of its own.
  const rows = db.prepare(`SELECT models.*, p.id AS joined_provider_id, p.base_url AS joined_provider_base_url, p.behaves_like AS joined_provider_behaves_like, p.auth_type AS joined_provider_auth_type
    FROM models LEFT JOIN providers p ON p.id = models.provider_id WHERE models.id != 'auto' ORDER BY models.name`).all() as Array<Record<string, unknown>>;
  const own = [standardModelRowId('writer'), standardModelRowId('decision')];
  const models: Model[] = rows.map(rowToModel).map((m) => (own.includes(m.id) ? { ...m, protected: true } : m));

  return c.json({ ok: true, data: models });
});

/** The live agents whose main model this is. */
export function agentsOnModel(modelId: string): Array<{ id: string; name: string }> {
  return getDb().prepare("SELECT id, name FROM agents WHERE model_id = ? AND status != 'terminated'").all(modelId) as Array<{ id: string; name: string }>;
}

// DELETE /models/:id: remove a model from the DB. Checks for active usage
// by agents first and refuses (409) while a live agent uses it. Removes from router tiers,
// clears config references (PM model, dreamer model).
modelsRouter.delete('/models/:id', async (c) => {
  const id = c.req.param('id');
  const db = getDb();

  const model = db.prepare('SELECT id, name, api_model_id FROM models WHERE id = ?').get(id) as
    | { id: string; name: string; api_model_id: string }
    | undefined;
  if (!model) return c.json({ ok: false, error: 'Model not found' }, 404);
  if (isStandardModelRow(id)) return c.json({ ok: false, error: STANDARD_ROW_STAYS }, 409);

  const agents = agentsOnModel(id);
  if (agents.length > 0) {
    const names = agents.map(a => a.name).join(', ');
    return c.json({
      ok: false,
      error: `Cannot delete, model is in use by: ${names}. Change their model first.`,
    }, 409);
  }

  forgetModelReferences(id);

  db.prepare('DELETE FROM models WHERE id = ?').run(id);
  logger.info('Model deleted', { modelId: id, name: model.name, apiModelId: model.api_model_id });

  return c.json({ ok: true, data: { id } });
});

// POST /models/enable
modelsRouter.post('/models/enable', async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = EnableModelsSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ ok: false, error: 'modelIds array required' }, 400);
  }

  const db = getDb();
  const { modelIds } = parsed.data;

  const updateStmt = db.prepare(`
    UPDATE models SET is_enabled = 1, updated_at = datetime('now') WHERE id = ?
  `);

  const enableMany = db.transaction((ids: string[]) => {
    for (const id of ids) {
      updateStmt.run(id);
    }
  });

  enableMany(modelIds);
  logger.info('Models enabled', { count: modelIds.length });

  // If the platform now has exactly one enabled vision-capable model and no fallback is configured,
  // set it, so the Settings > Models warning does not linger.
  try {
    const { autoConfigureFallbackVisionModelIfObvious } = await import('../../services/vision-model.js');
    autoConfigureFallbackVisionModelIfObvious();
  } catch { /* best-effort */ }

  return c.json({ ok: true, data: { enabled: modelIds.length } });
});

// POST /models/check-usage: check which agents use these models before disabling/deleting
modelsRouter.post('/models/check-usage', async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = EnableModelsSchema.safeParse(body);
  if (!parsed.success) return c.json({ ok: false, error: 'modelIds array required' }, 400);

  const usages = parsed.data.modelIds.map(id => getModelUsage(id)).filter(u => u.usedBy.length > 0);
  return c.json({ ok: true, data: { usages } });
});

// POST /models/disable
modelsRouter.post('/models/disable', async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = EnableModelsSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ ok: false, error: 'modelIds array required' }, 400);
  }

  const db = getDb();
  // The Dojo's own pair is hard-wired: it leaves the batch, and a batch of only the pair is refused.
  const modelIds = parsed.data.modelIds.filter((id) => !isStandardModelRow(id));
  if (modelIds.length === 0) return c.json({ ok: false, error: STANDARD_ROW_STAYS }, 409);

  // Live agents on these models move to the cheapest model that can run them; with none, nothing is switched off.
  const stranded = await strandedBy(modelIds);
  if (stranded.length > 0) {
    return c.json({ ok: false, error: `Nothing was switched off: ${stranded.join(', ')} would be left with no model to run on. Switch on another model that can run an agent first, then try again.` }, 409);
  }

  const mainPick = await cheapestAgentModel(modelIds);

  const updateStmt = db.prepare(`
    UPDATE models SET is_enabled = 0, updated_at = datetime('now') WHERE id = ?
  `);

  const disableMany = db.transaction((ids: string[]) => {
    for (const id of ids) {
      updateStmt.run(id);
    }
  });

  // Nothing is awaited between this look and the switch-off: the model being moved to may have gone while its fit was probed.
  const usable = agentModelCandidates(modelIds);
  const needsMain = (db.prepare(`SELECT id FROM agents WHERE model_id IN (${modelIds.map(() => '?').join(',')}) AND status != 'terminated'`)
    .all(...modelIds) as Array<{ id: string }>).some((a) => floorFor(a.id) !== HELPER_MIN_WINDOW);
  if (mainPick ? !usable.includes(mainPick) : needsMain) {
    return c.json({ ok: false, error: 'Nothing was switched off: the models changed while this was being checked. Try again.' }, 409);
  }
  disableMany(modelIds);

  const moved = await reassignAffectedAgents(modelIds, mainPick);

  logger.info('Models disabled', { count: modelIds.length, ...moved });

  return c.json({ ok: true, data: { disabled: modelIds.length, ...moved } });
});
