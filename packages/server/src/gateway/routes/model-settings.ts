import { Hono } from 'hono';
import { getDb } from '../../db/connection.js';
import { createLogger } from '../../logger.js';
import { floorFor, refuseSmallMainModel, windowOf } from '../../agent/main-model-floor.js';
import { bumpToolConfigGeneration } from '../../agent/tool-config-generation.js';
import { rowToModel, thinkingLevelsForRow } from './model-rows.js';
import { agentsOnModel } from './models.js';

const logger = createLogger('config-routes');

export const modelSettingsRouter = new Hono();

// PUT /models/:id/capabilities: write capabilities directly. Used by
// the dashboard's Edit Capabilities UI when a probe missed a model's
// true capabilities (e.g. OpenRouter not advertising an audio-output
// modality on a newly-launched SKU). Body: { capabilities: string[] }.
// Validates each string against the known vocabulary; unknown entries
// are dropped silently. Returns the updated model row.
modelSettingsRouter.put('/models/:id/capabilities', async (c) => {
  const id = c.req.param('id');
  const db = getDb();
  const exists = db.prepare('SELECT id FROM models WHERE id = ?').get(id);
  if (!exists) return c.json({ ok: false, error: 'Model not found' }, 404);

  const body = await c.req.json().catch(() => null);
  const raw = Array.isArray(body?.capabilities) ? body.capabilities : null;
  if (!raw) {
    return c.json({ ok: false, error: 'Request body must include `capabilities` as an array of strings' }, 400);
  }
  const VALID = new Set([
    'tools', 'vision', 'thinking', 'embedding',
    'image_generation', 'video_generation', 'audio_generation', 'music_generation', 'transcription',
    'text',
  ]);
  const filtered = Array.from(new Set(
    raw.filter((v: unknown): v is string => typeof v === 'string' && VALID.has(v)),
  )).sort();

  db.prepare(`
    UPDATE models SET capabilities = ?, updated_at = datetime('now') WHERE id = ?
  `).run(JSON.stringify(filtered), id);

  const row = db.prepare('SELECT * FROM models WHERE id = ?').get(id) as Record<string, unknown>;
  logger.info('Model capabilities set manually', { modelId: id, capabilities: filtered });

  // Newly granted vision capability may make this model the sole obvious
  // fallback. Same auto-config call refresh-capabilities makes.
  try {
    const { autoConfigureFallbackVisionModelIfObvious } = await import('../../services/vision-model.js');
    autoConfigureFallbackVisionModelIfObvious();
  } catch { /* best-effort */ }

  return c.json({ ok: true, data: rowToModel(row), capabilities: filtered });
});

// PUT /models/:id/generation-params: write the per-model generation param
// spec (the editable model-card panel for image/video/audio generators).
// Body: { generationParams: GenerationParamSpec }, a record of canonical
// param name -> field config. We validate the field shape and store it as
// JSON; this is the user-confirmed source of truth that overrides the
// family-seeded defaults and is never clobbered by the boot backfill.
modelSettingsRouter.put('/models/:id/generation-params', async (c) => {
  const id = c.req.param('id');
  const db = getDb();
  const exists = db.prepare('SELECT id FROM models WHERE id = ?').get(id);
  if (!exists) return c.json({ ok: false, error: 'Model not found' }, 404);

  const body = await c.req.json().catch(() => null);
  const raw = body?.generationParams;
  if (raw === null) {
    // Explicit null clears the spec and lets the family seed re-apply.
    db.prepare("UPDATE models SET generation_params = NULL, updated_at = datetime('now') WHERE id = ?").run(id);
    const cleared = db.prepare('SELECT * FROM models WHERE id = ?').get(id) as Record<string, unknown>;
    logger.info('Model generation params cleared', { modelId: id });
    return c.json({ ok: true, data: rowToModel(cleared) });
  }
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    return c.json({ ok: false, error: '`generationParams` must be an object keyed by param name (or null to clear)' }, 400);
  }

  const errors: string[] = [];
  const spec: Record<string, unknown> = {};
  for (const [name, field] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof field !== 'object' || field === null || Array.isArray(field)) {
      errors.push(`${name}: field must be an object`);
      continue;
    }
    const f = field as Record<string, unknown>;
    if (typeof f.accepted !== 'boolean') errors.push(`${name}.accepted must be a boolean`);
    if (!Array.isArray(f.values) || !f.values.every((v) => typeof v === 'string' || typeof v === 'number')) {
      errors.push(`${name}.values must be an array of strings or numbers`);
    }
    if (f.min !== undefined && typeof f.min !== 'number') errors.push(`${name}.min must be a number`);
    if (f.max !== undefined && typeof f.max !== 'number') errors.push(`${name}.max must be a number`);
    if (typeof f.default !== 'string' && typeof f.default !== 'number') errors.push(`${name}.default must be a string or number`);
    if (typeof f.wireField !== 'string' || f.wireField.trim() === '') errors.push(`${name}.wireField must be a non-empty string`);
    if (f.wireType !== 'string' && f.wireType !== 'number') errors.push(`${name}.wireType must be 'string' or 'number'`);
    if (errors.length === 0) {
      spec[name] = {
        accepted: f.accepted,
        values: f.values,
        ...(f.min !== undefined ? { min: f.min } : {}),
        ...(f.max !== undefined ? { max: f.max } : {}),
        default: f.default,
        wireField: f.wireField,
        wireType: f.wireType,
      };
    }
  }
  if (errors.length > 0) {
    return c.json({ ok: false, error: `Invalid generation params:\n- ${errors.join('\n- ')}` }, 400);
  }

  db.prepare("UPDATE models SET generation_params = ?, updated_at = datetime('now') WHERE id = ?")
    .run(JSON.stringify(spec), id);
  const row = db.prepare('SELECT * FROM models WHERE id = ?').get(id) as Record<string, unknown>;
  logger.info('Model generation params set', { modelId: id, params: Object.keys(spec) });
  return c.json({ ok: true, data: rowToModel(row) });
});

// PUT /models/:id/voice-catalog: write the per-model TTS voice catalog (the
// editable model-card panel for audio-generation models).
// Body: { voiceCatalog: VoiceOption[] | null }, an array of { id,
// description, gender }. null clears the catalog and lets the family seed
// re-apply on the next backfill. The stored catalog is the user-confirmed
// source of truth and is never clobbered by the boot backfill.
modelSettingsRouter.put('/models/:id/voice-catalog', async (c) => {
  const id = c.req.param('id');
  const db = getDb();
  const exists = db.prepare('SELECT id FROM models WHERE id = ?').get(id);
  if (!exists) return c.json({ ok: false, error: 'Model not found' }, 404);

  const body = await c.req.json().catch(() => null);
  const raw = body?.voiceCatalog;
  if (raw === null) {
    db.prepare("UPDATE models SET voice_catalog = NULL, updated_at = datetime('now') WHERE id = ?").run(id);
    bumpToolConfigGeneration();
    const cleared = db.prepare('SELECT * FROM models WHERE id = ?').get(id) as Record<string, unknown>;
    logger.info('Model voice catalog cleared', { modelId: id });
    return c.json({ ok: true, data: rowToModel(cleared) });
  }
  if (!Array.isArray(raw)) {
    return c.json({ ok: false, error: '`voiceCatalog` must be an array of voice options (or null to clear)' }, 400);
  }

  const errors: string[] = [];
  const seen = new Set<string>();
  const catalog: Array<{ id: string; description: string; gender: string }> = [];
  raw.forEach((entry, i) => {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
      errors.push(`voice ${i}: must be an object`);
      return;
    }
    const e = entry as Record<string, unknown>;
    const vid = typeof e.id === 'string' ? e.id.trim() : '';
    if (!vid) errors.push(`voice ${i}: id must be a non-empty string`);
    if (vid && seen.has(vid.toLowerCase())) errors.push(`voice ${i}: duplicate id "${vid}"`);
    if (typeof e.description !== 'string') errors.push(`voice ${i}: description must be a string`);
    if (e.gender !== 'male' && e.gender !== 'female' && e.gender !== 'neutral') {
      errors.push(`voice ${i}: gender must be 'male', 'female', or 'neutral'`);
    }
    if (errors.length === 0) {
      seen.add(vid.toLowerCase());
      catalog.push({ id: vid, description: (e.description as string).trim(), gender: e.gender as string });
    }
  });
  if (errors.length > 0) {
    return c.json({ ok: false, error: `Invalid voice catalog:\n- ${errors.join('\n- ')}` }, 400);
  }

  db.prepare("UPDATE models SET voice_catalog = ?, updated_at = datetime('now') WHERE id = ?")
    .run(JSON.stringify(catalog), id);
  bumpToolConfigGeneration();
  const row = db.prepare('SELECT * FROM models WHERE id = ?').get(id) as Record<string, unknown>;
  logger.info('Model voice catalog set', { modelId: id, voices: catalog.length });
  return c.json({ ok: true, data: rowToModel(row) });
});

/** The floor a narrowing of this model's window is judged at: the highest floor of the live agents on it, so the
 *  main floor applies whenever any of them is a main agent. Null when no agent runs on it, so it narrows freely. */
function narrowingFloor(modelId: string): number | null {
  const agents = agentsOnModel(modelId);
  return agents.length === 0 ? null : Math.max(...agents.map((a) => floorFor(a.id)));
}

// PATCH /models/:id/num-ctx: set or clear the per-model Ollama num_ctx override
// (null clears it; 512 to 2_097_152; only Ollama translates it at call time).
modelSettingsRouter.patch('/models/:id/num-ctx', async (c) => {
  const id = c.req.param('id');
  const body = await c.req.json().catch(() => null);
  if (!body || !('override' in body)) {
    return c.json({ ok: false, error: 'Request body must include an `override` field (number or null)' }, 400);
  }

  const override = body.override;
  if (override !== null) {
    if (typeof override !== 'number' || !Number.isInteger(override)) {
      return c.json({ ok: false, error: '`override` must be an integer or null' }, 400);
    }
    if (override < 512 || override > 2_097_152) {
      return c.json({ ok: false, error: '`override` must be between 512 and 2097152' }, 400);
    }
  }

  const db = getDb();
  // An agent's model may not be narrowed under that agent's own floor.
  const after = windowOf(id, override);
  const floor = narrowingFloor(id);
  const narrowed = after && after.window < after.now && floor !== null ? refuseSmallMainModel(id, null, override, floor) : null;
  if (narrowed) return c.json({ ok: false, error: narrowed }, 409);
  if (db.prepare("UPDATE models SET num_ctx_override = ?, updated_at = datetime('now') WHERE id = ?").run(override, id).changes === 0) {
    return c.json({ ok: false, error: 'Model not found' }, 404);
  }

  const row = db.prepare('SELECT * FROM models WHERE id = ?').get(id) as Record<string, unknown>;

  // The recommendation is the default cap and an override still wins. It is sized to what this box can
  // afford (`services/num-ctx-calculator.ts`), so an override above it is the owner choosing to spend
  // memory the sizer says is not there: the response says what the recommendation was and by how much
  // the override exceeds it, and refuses nothing.
  const recommended = typeof row.num_ctx_recommended === 'number' ? row.num_ctx_recommended : null;
  const exceedsRecommended = typeof override === 'number' && recommended !== null && override > recommended;
  const notice = exceedsRecommended
    ? `This override is ${(override - recommended!).toLocaleString()} tokens above the `
      + `${recommended!.toLocaleString()}-token window auto-sized for this machine's RAM. It will be used `
      + 'as you set it; if the model starts failing to load or the box starts swapping, this is the dial to lower.'
    : null;

  logger.info('Model num_ctx override updated', {
    modelId: id, override, recommended, exceedsRecommended,
  });
  return c.json({ ok: true, data: rowToModel(row), notice });
});

// PATCH /models/:id/limits: the two numbers that decide how much answer fits.
//
// Body: { maxOutputTokens?: number | null, contextWindow?: number | null }
//
// `max_output_tokens` and `context_window` set `max_tokens` on every request through
// `resolveOutputBudget`, and for a manual provider both are guesses (browse-add stores NULL,
// provider-validate stores `context_length ?? 128000` and a derived cap, and vLLM's `max_model_len` /
// LM Studio's `max_context_length` are not read). Every other writer is a discovery sync, so this is
// the only way to correct either.
//
// Partial, in the shape of `/models/:id/num-ctx`: only the fields present in the body move. NULL is not
// the same as absent: it hands the field back to discovery.
modelSettingsRouter.patch('/models/:id/limits', async (c) => {
  const id = c.req.param('id');
  const body = await c.req.json().catch(() => null) as Record<string, unknown> | null;
  const names = ['maxOutputTokens', 'contextWindow'] as const;
  if (!body || !names.some((n) => n in body)) {
    return c.json({ ok: false, error: 'Request body must include `maxOutputTokens` and/or `contextWindow` (integer or null)' }, 400);
  }

  // One ceiling per field, generous on purpose: this door exists because our own guesses were
  // wrong, so it is not the place to hold an opinion about what hardware can do. It refuses
  // only what cannot be a bound at all.
  const CEILINGS: Record<string, number> = { maxOutputTokens: 1_000_000, contextWindow: 2_097_152 };
  const updates: Array<[string, number | null]> = [];
  for (const name of names) {
    if (!(name in body)) continue;
    const v = body[name];
    if (v === null) { updates.push([name, null]); continue; }
    if (typeof v !== 'number' || !Number.isInteger(v) || v <= 0 || v > CEILINGS[name]) {
      return c.json({ ok: false, error: `\`${name}\` must be a positive integer up to ${CEILINGS[name]}, or null` }, 400);
    }
    updates.push([name, v]);
  }

  const db = getDb();
  const model = db.prepare('SELECT id FROM models WHERE id = ?').get(id);
  if (!model) return c.json({ ok: false, error: 'Model not found' }, 404);

  const COLUMN: Record<string, string> = {
    maxOutputTokens: 'max_output_tokens',
    contextWindow: 'context_window',
  };
  const sets = updates.map(([name]) => `${COLUMN[name]} = ?`).join(', ');
  // A window narrowed under the running agents' floor is refused (as at num-ctx) and rolled back.
  const before = windowOf(id);
  const floor = narrowingFloor(id);
  let narrowed: string | null = null;
  try {
    db.transaction(() => {
      db.prepare(`UPDATE models SET ${sets}, updated_at = datetime('now') WHERE id = ?`).run(...updates.map(([, v]) => v), id);
      const after = windowOf(id);
      narrowed = before && after && after.window < before.window && floor !== null ? refuseSmallMainModel(id, null, undefined, floor) : null;
      if (narrowed) throw new Error(narrowed);
    })();
  } catch (err) { if (!narrowed) throw err; }
  if (narrowed) return c.json({ ok: false, error: narrowed }, 409);

  const row = db.prepare('SELECT * FROM models WHERE id = ?').get(id) as Record<string, unknown>;
  logger.info('Model limits updated', { modelId: id, ...Object.fromEntries(updates) });
  return c.json({ ok: true, data: rowToModel(row) });
});

// PATCH /models/:id/thinking: toggle per-model thinking/reasoning, and/or set its level
// Body: { enabled?: boolean, level?: 'low' | 'high' | 'max' } (at least one)
// The level is stored for any model but only SENT to a model whose contract lists it
// (`model-contract.ts` `thinkingLevels`). A level the contract does not offer is refused here,
// so the stored value is always one the wire would accept.
// Only meaningful when the model's capabilities include 'thinking'; the update is accepted for any
// model but only affects call-time behavior on providers we've wired (ollama, openrouter).
modelSettingsRouter.patch('/models/:id/thinking', async (c) => {
  const id = c.req.param('id');
  const body = await c.req.json().catch(() => null);
  const hasEnabled = !!body && body.enabled !== undefined;
  const hasLevel = !!body && body.level !== undefined;
  if (!body || (!hasEnabled && !hasLevel) || (hasEnabled && typeof body.enabled !== 'boolean')
    || (hasLevel && typeof body.level !== 'string')) {
    return c.json({ ok: false, error: 'Request body must be { enabled?: boolean, level?: string } with at least one' }, 400);
  }

  const db = getDb();
  const model = db.prepare('SELECT * FROM models WHERE id = ?').get(id) as Record<string, unknown> | undefined;
  if (!model) {
    return c.json({ ok: false, error: 'Model not found' }, 404);
  }

  if (hasLevel) {
    const offered = thinkingLevelsForRow(model);
    if (!(offered as readonly string[]).includes(body.level)) {
      return c.json({
        ok: false,
        error: offered.length === 0
          ? 'This model has no thinking levels'
          : `Thinking level must be one of: ${offered.join(', ')}`,
      }, 400);
    }
    db.prepare("UPDATE models SET thinking_level = ?, updated_at = datetime('now') WHERE id = ?")
      .run(body.level, id);
  }
  if (hasEnabled) {
    db.prepare("UPDATE models SET thinking_enabled = ?, updated_at = datetime('now') WHERE id = ?")
      .run(body.enabled ? 1 : 0, id);
  }

  const row = db.prepare('SELECT * FROM models WHERE id = ?').get(id) as Record<string, unknown>;
  logger.info('Model thinking setting updated', { modelId: id, enabled: hasEnabled ? body.enabled : undefined, level: hasLevel ? body.level : undefined });
  return c.json({ ok: true, data: rowToModel(row) });
});

// PUT /models/:id/pricing: update model pricing
modelSettingsRouter.put('/models/:id/pricing', async (c) => {
  const id = c.req.param('id');
  const body = await c.req.json().catch(() => null);
  if (!body) {
    return c.json({ ok: false, error: 'Request body required' }, 400);
  }

  const db = getDb();
  const model = db.prepare('SELECT id FROM models WHERE id = ?').get(id);
  if (!model) {
    return c.json({ ok: false, error: 'Model not found' }, 404);
  }

  // A price below zero would make cost totals go down. Refuse the whole save before anything
  // is written, so a 200 always means everything sent was kept.
  for (const field of ['inputCostPerM', 'outputCostPerM', 'costPerUnit', 'costPerMegapixel'] as const) {
    const v = body[field];
    if (typeof v === 'number' && (!Number.isFinite(v) || v < 0)) {
      return c.json({ ok: false, error: `${field} must be zero or more` }, 400);
    }
  }

  const inputCost = typeof body.inputCostPerM === 'number' ? body.inputCostPerM : undefined;
  const outputCost = typeof body.outputCostPerM === 'number' ? body.outputCostPerM : undefined;
  const VALID_UNITS = ['token', 'megapixel', 'second', 'character', 'minute', 'item'] as const;
  const pricingUnit = VALID_UNITS.includes(body.pricingUnit)
    ? (body.pricingUnit as typeof VALID_UNITS[number])
    : undefined;
  // costPerUnit is the new unified column. null is meaningful (unknown).
  // Negative numbers and non-numerics are silently ignored.
  const costPerUnit =
    body.costPerUnit === null
      ? null
      : typeof body.costPerUnit === 'number' && body.costPerUnit >= 0
        ? body.costPerUnit
        : undefined;
  // costPerMegapixel is the legacy field. Accept it during the compat
  // window; new clients should send costPerUnit instead.
  const costPerMegapixel =
    body.costPerMegapixel === null
      ? null
      : typeof body.costPerMegapixel === 'number' && body.costPerMegapixel >= 0
        ? body.costPerMegapixel
        : undefined;

  // A price named here is the owner's: mark the row so no public list rewrites it later; the list's cache prices go too.
  if (inputCost !== undefined) {
    db.prepare("UPDATE models SET input_cost_per_m = ?, cache_read_cost_per_m = NULL, cache_write_cost_per_m = NULL, cache_write_1h_cost_per_m = NULL, price_set_by_owner = 1, updated_at = datetime('now') WHERE id = ?").run(inputCost, id);
  }
  if (outputCost !== undefined) {
    db.prepare("UPDATE models SET output_cost_per_m = ?, cache_read_cost_per_m = NULL, cache_write_cost_per_m = NULL, cache_write_1h_cost_per_m = NULL, price_set_by_owner = 1, updated_at = datetime('now') WHERE id = ?").run(outputCost, id);
  }
  if (pricingUnit !== undefined) {
    db.prepare("UPDATE models SET pricing_unit = ?, updated_at = datetime('now') WHERE id = ?").run(pricingUnit, id);
  }
  if (costPerUnit !== undefined) {
    db.prepare("UPDATE models SET cost_per_unit = ?, updated_at = datetime('now') WHERE id = ?").run(costPerUnit, id);
  }
  if (costPerMegapixel !== undefined) {
    db.prepare("UPDATE models SET cost_per_megapixel = ?, updated_at = datetime('now') WHERE id = ?").run(costPerMegapixel, id);
    // Mirror the legacy field into cost_per_unit too so megapixel rows
    // stay in sync regardless of which field a client wrote.
    if (costPerUnit === undefined) {
      db.prepare("UPDATE models SET cost_per_unit = ? WHERE id = ?").run(costPerMegapixel, id);
    }
  }

  const row = db.prepare('SELECT * FROM models WHERE id = ?').get(id) as Record<string, unknown>;
  return c.json({ ok: true, data: rowToModel(row) });
});
