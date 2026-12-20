// A model under a 64K memory window cannot be an agent's MAIN model: the doors that set it refuse
// it plainly. A helper's model is judged at 32K; unknown windows and the auto-router pass (unknown is not small).

import { getDb } from '../db/connection.js';
import { effectiveContextWindow, resolveNumCtx } from './model.js';
import { refuseUnfitLocalModel, localModelFit } from './local-model-fit.js';
import { createLogger } from '../logger.js';
import { setAgentModel } from './model-switch.js';
import { ownModel } from '../memory/writer.js';
import { tellOwner, ownerConditionCleared } from '../healer/owner-notices.js';
import { isStandardModelRow } from '../services/local-standard.js';
import { standingSkip } from '../router/standing-filters.js';
import { isSystemServiceAgent } from '../config/platform.js';
import type { TierModelRow } from '../router/tier-chain.js';
const logger = createLogger('main-model-floor');

/** The floor, in tokens. "64K" models are advertised as 64,000 or 65,536; both pass. */
export const MAIN_MODEL_MIN_WINDOW = 64_000;

/** The floor for a helper's model, in tokens: a helper works from a smaller window than a main model. */
export const HELPER_MIN_WINDOW = 32_000;

/** The floor this agent's own model is judged at: the helper floor for a helper (an agent with a parent that is not a service agent), the main floor for anyone else, an unknown agent or a database failure included. */
export function floorFor(agentId?: string | null): number {
  if (!agentId) return MAIN_MODEL_MIN_WINDOW;
  try {
    const row = getDb().prepare('SELECT parent_agent FROM agents WHERE id = ?').get(agentId) as { parent_agent: string | null } | undefined;
    if (row?.parent_agent && !isSystemServiceAgent(agentId)) return HELPER_MIN_WINDOW;
  } catch { /* unknown agent or db failure: the main floor answers */ }
  return MAIN_MODEL_MIN_WINDOW;
}

interface WindowRow {
  name: string;
  context_window: number | null;
  num_ctx_override: number | null;
  num_ctx_recommended: number | null;
}

/** The window this model's calls are budgeted against (under `numCtxOverride` when given) and `now`, under the
 *  stored override; null when it declared none. */
export function windowOf(modelId: string, numCtxOverride?: number | null): { name: string; window: number; now: number } | null {
  if (modelId === 'auto' || modelId === '__auto__') return null;
  let row: WindowRow | undefined;
  try {
    row = getDb().prepare(
      'SELECT name, context_window, num_ctx_override, num_ctx_recommended FROM models WHERE id = ?',
    ).get(modelId) as WindowRow | undefined;
  } catch { return null; }
  return row ? windowOfRow(row, numCtxOverride) : null;
}

/** The same answer from a row that carries these columns already. */
function windowOfRow(row: WindowRow, numCtxOverride?: number | null): { name: string; window: number; now: number } | null {
  const declared = row.context_window;
  if (typeof declared !== 'number' || !Number.isFinite(declared) || declared <= 0) return null;
  const under = (o: number | null): number => effectiveContextWindow(declared, resolveNumCtx({ numCtxOverride: o, numCtxRecommended: row.num_ctx_recommended }).effective);
  return { name: row.name, window: under(numCtxOverride === undefined ? row.num_ctx_override : numCtxOverride), now: under(row.num_ctx_override) };
}

function kLabel(tokens: number): string {
  return `${Math.round(tokens / 1000)}K`;
}

/** The refusal sentence for a window under `floor`: the main floor speaks for a main model, a lower one for a helper. */
export function smallMainModelMessage(name: string, window: number, floor: number = MAIN_MODEL_MIN_WINDOW): string {
  const main = floor === MAIN_MODEL_MIN_WINDOW;
  return `${name} has a memory window of about ${kLabel(window)} tokens, which is too small for ${main ? "an agent's main model" : "a helper's model"}. `
    + `${main ? 'An agent' : 'A helper'} needs at least ${kLabel(floor)} to hold a conversation together with its tools and instructions. `
    + (main
      ? 'Choose a model with a bigger window for this agent; small models can still do helper jobs such as titles and summaries.'
      : 'Choose a model with a bigger window for this helper.');
}

/** The refusal for SETTING `modelId` where the main floor rules, or as a helper's model with `floor` =
 *  `HELPER_MIN_WINDOW`; null when it is fine. Re-saving the model the agent already runs is not a change
 *  and is never refused: agents keep working. */
export function refuseSmallMainModel(
  modelId: string | null | undefined,
  currentModelId?: string | null,
  numCtxOverride?: number | null,
  floor: number = MAIN_MODEL_MIN_WINDOW,
): string | null {
  if (!modelId || modelId === currentModelId) return null;
  return smallMainRefusal(windowOf(modelId, numCtxOverride), floor);
}

/** The verdict on a window read: null when the window is unknown or reaches the floor it is judged at. */
function smallMainRefusal(w: { name: string; window: number } | null, floor: number = MAIN_MODEL_MIN_WINDOW): string | null {
  if (!w || w.window >= floor) return null;
  return smallMainModelMessage(w.name, w.window, floor);
}

/** True for a model that makes pictures, video, music or speech, turns speech into text only, embeds text, or is the Dojo's own decision model. */
export function isNonChatModel(capabilitiesJson: string | null | undefined): boolean {
  let caps: unknown;
  try { caps = JSON.parse(capabilitiesJson ?? '[]'); } catch { return false; }
  if (!Array.isArray(caps)) return false;
  return caps.some((c) => typeof c === 'string' && (c.endsWith('generation') || c === 'embedding' || c === 'decision'))
    || (caps.includes('transcription') && !caps.includes('tools'));
}

/** The refusal for setting a model that is not a chat model as an agent's model; null for a chat model, an unknown
 *  id, 'auto', or the model the agent already runs (re-saving is never refused). */
export function refuseNonChatModel(modelId: string | null | undefined, currentModelId?: string | null): string | null {
  if (!modelId || modelId === currentModelId) return null;
  let row: Record<string, unknown> | undefined;
  try {
    row = getDb().prepare('SELECT id, name, capabilities FROM models WHERE id = ?').get(modelId) as typeof row;
  } catch { return null; }
  return row ? refuseNonChatModelOf(row) : null;
}

/** Why a picker cannot offer this model as an agent's model, in the few words the picker shows; null when it can. */
export function notForAgentsReason(modelId: string): string | null {
  let row: Record<string, unknown> | undefined;
  try {
    row = getDb().prepare(
      'SELECT id, name, capabilities, context_window, num_ctx_override, num_ctx_recommended FROM models WHERE id = ?',
    ).get(modelId) as typeof row;
  } catch { return null; }
  return row ? notForAgentsReasonOf(row) : null;
}

/** `refuseNonChatModel`'s answer for a model row already read; 'auto' is never refused, as by id. */
export function refuseNonChatModelOf(row: Record<string, unknown>): string | null {
  if (row.id === 'auto') return null;
  if (!isNonChatModel((row.capabilities ?? null) as string | null)) return null;
  return `${row.name} is not a chat model: it makes pictures, video, music or speech, only turns speech into text, embeds text, or is the Dojo's own decision model. An agent needs a chat model; choose another one.`;
}

/** `notForAgentsReason`'s second check for a model row already read; the sentinels pass, as by id. */
function refuseSmallMainModelOf(row: Record<string, unknown>, floor: number = MAIN_MODEL_MIN_WINDOW): string | null {
  const id = row.id;
  if (typeof id !== 'string' || id === 'auto' || id === '__auto__') return null;
  return smallMainRefusal(windowOfRow({
    name: row.name as string,
    context_window: typeof row.context_window === 'number' ? row.context_window : null,
    num_ctx_override: typeof row.num_ctx_override === 'number' ? row.num_ctx_override : null,
    num_ctx_recommended: typeof row.num_ctx_recommended === 'number' ? row.num_ctx_recommended : null,
  }), floor);
}

/** `notForAgentsReason`'s answer for a model row already read. */
export function notForAgentsReasonOf(row: Record<string, unknown>, floor: number = MAIN_MODEL_MIN_WINDOW): string | null {
  if (refuseNonChatModelOf(row) !== null) return 'not a chat model';
  if (refuseSmallMainModelOf(row, floor) !== null) return 'too small for an agent';
  return null;
}

/** THE door check for choosing a model for an agent: not a chat model first, then memory fit (so a refusal names the
 *  true reason), then the floor. Null means the model may be set. Every route and tool that picks an agent's model
 *  asks this; a spawn asks its two parts itself, since its model may be 'auto'. `agentId` is the existing agent whose
 *  model moves: it is judged at `floorFor(agentId)`, so a helper's model is sized as a helper. */
export async function refuseAgentModel(modelId: string | null | undefined, currentModelId?: string | null, agentId?: string | null): Promise<string | null> {
  const floor = floorFor(agentId);
  return refuseNonChatModel(modelId, currentModelId)
    ?? refuseUnfitLocalModel(modelId, currentModelId, floor === HELPER_MIN_WINDOW ? 'helper' : 'agent', () => refuseSmallMainModel(modelId, currentModelId, undefined, floor));
}

/** Enabled models that can run an agent now, cheapest first, outside `exclude`: a chat model that passes the filters
 *  a real turn applies to every candidate (the 64K floor, an open provider breaker, the tools capability, a rate
 *  limit). Never the router sentinel and never the Dojo's own small writer model. */
export function agentModelCandidates(exclude: readonly string[] = []): string[] {
  const rows = getDb().prepare(
    `SELECT id AS model_id, provider_id, api_model_id, 0 AS priority, input_cost_per_m, output_cost_per_m, capabilities
       FROM models
      WHERE is_enabled = 1 AND id != 'auto' AND id NOT IN (${exclude.map(() => '?').join(',')})
      ORDER BY COALESCE(input_cost_per_m, 1e18) ASC, id ASC`,
  ).all(...exclude) as Array<TierModelRow & { capabilities: string | null }>;
  return rows
    .filter((m) => !isNonChatModel(m.capabilities) && !isStandardModelRow(m.model_id) && standingSkip(m, ['tools']) === null)
    .map((m) => m.model_id);
}

/** The one pick for "this agent needs another model": the cheapest candidate whose memory fit the probe does not refuse
 *  (a local model too big for this Mac is skipped; one it cannot size is kept). Null when none is left. */
export async function cheapestAgentModel(exclude: readonly string[] = []): Promise<string | null> {
  for (const id of agentModelCandidates(exclude)) {
    const fit = await localModelFit(id, 'agent');
    if (!fit || fit.unchecked || fit.fits) return id;
  }
  return null;
}

/** Moves every live agent on one of `modelIds` (and the service agents' model settings) to the cheapest big-enough
 *  model through the one setter; with none, the agents are left without a model and counted. With `onlyAgentIds`,
 *  only those agents are touched; another live agent sharing their model stays. */
export async function reassignAffectedAgents(
  modelIds: string[], fallbackId: string | null, onlyAgentIds?: readonly string[],
): Promise<{ agentsMoved: number; agentsWithoutModel: number }> {
  const db = getDb();
  const marks = modelIds.map(() => '?').join(',');
  const restrict = onlyAgentIds?.length ? ` AND id IN (${onlyAgentIds.map(() => '?').join(',')})` : '';
  const params = onlyAgentIds?.length ? [...modelIds, ...onlyAgentIds] : modelIds;
  const live = (db.prepare(`SELECT id FROM agents WHERE model_id IN (${marks}) AND status != 'terminated'${restrict}`)
    .all(...params) as Array<{ id: string }>).map((a) => a.id);
  if (!fallbackId) {
    db.prepare(`UPDATE agents SET model_id = NULL, updated_at = datetime('now') WHERE model_id IN (${marks}) AND status != 'terminated'${restrict}`).run(...params);
    return { agentsMoved: 0, agentsWithoutModel: live.length };
  }
  db.prepare(
    `UPDATE config SET value = ?, updated_at = datetime('now')
      WHERE value IN (${marks}) AND key IN (${MAIN_MODEL_SETTING_KEYS.map(() => '?').join(',')})`,
  ).run(fallbackId, ...modelIds, ...MAIN_MODEL_SETTING_KEYS);
  let moved = 0;
  for (const id of live) {
    try { await setAgentModel(id, fallbackId); moved++; } catch (err) {
      logger.warn('A moved agent could not be switched to its new model', {
        agentId: id, error: err instanceof Error ? err.message : String(err),
      });
    }
  }
  return { agentsMoved: moved, agentsWithoutModel: 0 };
}

/** Live agents on a model known to be under their own floor; an unknown window is not small. */
export function agentsUnderFloor(): Array<{ id: string; name: string; modelId: string; modelName: string }> {
  const rows = getDb().prepare(
    "SELECT id, name, model_id AS modelId FROM agents WHERE status != 'terminated' AND model_id IS NOT NULL ORDER BY name",
  ).all() as Array<{ id: string; name: string; modelId: string }>;
  return rows.flatMap((r) => {
    const w = windowOf(r.modelId);
    return w && w.window < floorFor(r.id) ? [{ ...r, modelName: w.name }] : [];
  });
}

/** At start: each live agent on a too-small model moves to the cheapest big-enough model that is switched on, and the
 *  owner gets one card naming them; with no such model they stay and the card says who needs a pick. Nothing to do
 *  once nobody is under the floor, so every start may run it. */
export async function moveAgentsOffSmallModels(): Promise<void> {
  const small = agentsUnderFloor();
  const to = await cheapestAgentModel();
  if (small.length === 0 || to) ownerConditionCleared('smallmodel:stuck');
  if (small.length === 0) return;
  if (!to) {
    const names = small.map((a) => `${a.name} (${a.modelName})`).join(', ');
    const one = small.length === 1;
    tellOwner('smallmodel:stuck', `${names} ${one ? 'is' : 'are'} on a model whose memory window is too small to hold a conversation, `
      + `and no bigger model is switched on to move ${one ? 'it' : 'them'} to. `
      + `Switch on a model with a bigger memory window in Settings, or on the Agents page, open ${one ? small[0].name : 'each one'} and choose its Model.`);
    return;
  }
  await reassignAffectedAgents([...new Set(small.map((a) => a.modelId))], to, small.map((a) => a.id));
  const target = getDb().prepare('SELECT name, input_cost_per_m AS cost FROM models WHERE id = ?').get(to) as { name: string; cost: number | null };
  ownerConditionCleared('smallmodel:moved');   // a new move is a new telling
  const moved = small.map((a) => `${a.name} (from ${a.modelName})`).join(', ');
  const paid = (target.cost ?? 0) > 0 ? ', which is a paid model' : '';
  tellOwner('smallmodel:moved', `The Dojo moved ${moved} to ${target.name}${paid}, `
    + 'because a model with so small a memory window cannot hold a conversation. '
    + `To pick a different one, on the Agents page, open ${small.length === 1 ? small[0].name : 'the agent'} and choose its Model.`);
}

/** The model a service agent is created or reactivated on: its setting, else the main agent's. One that cannot run an
 *  agent (under the floor, or not a chat model) is replaced by the cheapest model that can ('auto' when none can). */
export function serviceAgentModelId(settingKey: string, primaryId: string): string | null {
  const db = getDb();
  const picked = (db.prepare('SELECT value FROM config WHERE key = ?').get(settingKey) as { value: string } | undefined)?.value
    || ownModel(primaryId) || null;
  if (!picked || (refuseSmallMainModel(picked) === null && refuseNonChatModel(picked) === null)) return picked;
  const replacement = agentModelCandidates([picked])[0] ?? 'auto';
  logger.warn('A service agent\'s model cannot run an agent; replaced', { settingKey, from: picked, to: replacement });
  return replacement;
}

/** Whether this model reaches the floor it is judged at: `agentId`'s own floor when a particular agent is meant, the main floor otherwise (the main agent may still get this model). */
export function passesMainModelFloor(modelId: string, agentId?: string | null): boolean { return refuseSmallMainModel(modelId, null, undefined, floorFor(agentId)) === null; }

/** Config keys picking a service agent's MAIN model; the settings route guards these before writing. */
export const MAIN_MODEL_SETTING_KEYS: readonly string[] = [
  'healer_model_id', 'dreaming_model_id', 'pm_agent_model', 'trainer_agent_model',
];

/** Config keys picking a LOCAL model the memory-fit gate judges: main models above plus the engine jobs. */
export const LOCAL_MODEL_SETTING_KEYS: readonly string[] = [...MAIN_MODEL_SETTING_KEYS, 'dojo_fallback_vision_model_id'];
