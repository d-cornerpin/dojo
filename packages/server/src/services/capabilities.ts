// Model capability probing: asks each provider for a model's true capability set (tools, vision, thinking,
// embedding, ...) so the dashboard shows accurate badges. Probes are best-effort: a failure returns `[]` and logs,
// and never overwrites an existing capability set.
// ollama: POST /api/show. openai-compatible: OpenRouter's GET /api/v1/models, otherwise no probe.
// anthropic and openai: curated maps by model-id family.

import { createLogger } from '../logger.js';
import { getDb } from '../db/connection.js';
import { getProviderCredential } from '../config/loader.js';
import { isOpenRouterHost, speaksGeminiApi } from '../agent/model-contract.js';
import { isImageModelId } from './image-abilities.js';
import { getPrimaryAgentId } from '../config/platform.js';
import { isStopFenced } from '../agent/shared-state.js';

const logger = createLogger('capabilities');

const CAPABILITIES = [
  'tools',
  'vision',
  'thinking',
  'embedding',
  'image_generation',
  'video_generation',
  // Speech synthesis (drives `tts_create`), distinct from music_generation.
  'audio_generation',
  // Music / sound-effect composition from a creative prompt (a different request shape from TTS).
  'music_generation',
  'transcription',
  'text',
] as const;

export type Capability = (typeof CAPABILITIES)[number];

/** Whether a stored or sent word is one of the abilities above. */
export const isCapability = (word: string): word is Capability => (CAPABILITIES as readonly string[]).includes(word);

export interface ProbeInput {
  providerId: string;
  providerType: string;
  providerBaseUrl: string | null;
  providerBehavesLike: string | null;
  apiModelId: string;
}

// ── Curated maps for providers that don't self-report ──

// Anthropic: all Claude models support tools + vision. Every one but the Claude 3 line thinks, 3.7 included.
function anthropicCapabilities(apiModelId: string): Capability[] {
  const id = apiModelId.toLowerCase();
  if (!id.includes('claude')) return [];
  const thinks = !id.includes('claude-3') || id.includes('claude-3-7');
  return thinks ? ['tools', 'vision', 'thinking'] : ['tools', 'vision'];
}

// OpenAI: GPT-4 family supports tools + vision. gpt-5 and o1/o3/o4 are reasoning
// (thinking) models. Embedding models are embedding-only.
function openaiCapabilities(apiModelId: string): Capability[] {
  const id = apiModelId.toLowerCase();
  const caps: Capability[] = [];

  if (id.includes('embedding') || id.startsWith('text-embedding')) {
    return ['embedding'];
  }

  // Tool-capable chat models
  if (
    id.includes('gpt-4') ||
    id.includes('gpt-5') ||
    id.startsWith('o1') ||
    id.startsWith('o3') ||
    id.startsWith('o4')
  ) {
    caps.push('tools');
  }

  // Vision-capable (gpt-4o*, gpt-4.1*, gpt-4-turbo with vision, gpt-5*)
  if (
    id.includes('gpt-4o') ||
    id.includes('gpt-4.1') ||
    id.includes('gpt-4-turbo') ||
    id.includes('gpt-5')
  ) {
    caps.push('vision');
  }

  // Reasoning / thinking models
  if (id.includes('gpt-5') || id.startsWith('o1') || id.startsWith('o3') || id.startsWith('o4')) {
    caps.push('thinking');
  }

  return caps;
}

// ── Ollama probe: /api/show returns capabilities directly ──

async function probeOllama(baseUrl: string, apiModelId: string): Promise<Capability[]> {
  const url = baseUrl.replace(/\/+$/, '');
  try {
    const response = await fetch(`${url}/api/show`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: apiModelId }),
      signal: AbortSignal.timeout(10000),
    });

    if (!response.ok) {
      logger.debug('Ollama /api/show returned non-ok', { apiModelId, status: response.status });
      return [];
    }

    const data = await response.json() as { capabilities?: string[] };
    const raw = Array.isArray(data.capabilities) ? data.capabilities : [];

    const caps: Capability[] = [];
    for (const c of raw) {
      const norm = c.toLowerCase();
      if (norm === 'tools' && !caps.includes('tools')) caps.push('tools');
      if (norm === 'vision' && !caps.includes('vision')) caps.push('vision');
      if (norm === 'thinking' && !caps.includes('thinking')) caps.push('thinking');
      if (norm === 'embedding' && !caps.includes('embedding')) caps.push('embedding');
      // Forward-compat: recognize image generation if /api/show ever self-reports it.
      if ((norm === 'image_generation' || norm === 'image-generation' || norm === 'image') &&
          !caps.includes('image_generation')) {
        caps.push('image_generation');
      }
    }

    return caps;
  } catch (err) {
    logger.debug('Ollama probe failed', {
      apiModelId,
      error: err instanceof Error ? err.message : String(err),
    });
    return [];
  }
}

// ── OpenRouter probe: /api/v1/models has per-model metadata ──

interface OpenRouterModel {
  id: string;
  supported_parameters?: string[];
  architecture?: {
    input_modalities?: string[];
    output_modalities?: string[];
    modality?: string;
  };
}

let openRouterCache: { at: number; models: Map<string, OpenRouterModel> } | null = null;
const OPENROUTER_CACHE_TTL_MS = 10 * 60 * 1000; // 10 minutes

// Build the /models endpoint from whatever shape provider.base_url was saved in (root domain, `/api` or `/api/v1`).
// The output_modalities union is required: the default (text only) omits image, video and audio-only generators,
// so the probe could not find them. The browse and pricing-sync fetches send the same param.
function buildOpenRouterModelsEndpoint(baseUrl: string): string {
  const url = baseUrl.replace(/\/+$/, '');
  const lower = url.toLowerCase();
  const modalities = '?output_modalities=text,image,audio,video';
  if (lower.endsWith('/api/v1')) return `${url}/models${modalities}`;
  if (lower.endsWith('/api')) return `${url}/v1/models${modalities}`;
  // Bare domain or anything else: build the full path.
  return `${url}/api/v1/models${modalities}`;
}

async function loadOpenRouterCatalog(baseUrl: string, providerId: string): Promise<Map<string, OpenRouterModel> | null> {
  if (openRouterCache && Date.now() - openRouterCache.at < OPENROUTER_CACHE_TTL_MS) {
    return openRouterCache.models;
  }

  const endpoint = buildOpenRouterModelsEndpoint(baseUrl);

  // The endpoint is public but rate-limits anonymous requests: send the credential when there is one.
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-Title': 'Dojo Agent Platform',
  };
  try {
    const credential = getProviderCredential(providerId);
    if (credential) headers['Authorization'] = `Bearer ${credential}`;
  } catch { /* no credential is fine, endpoint is public */ }

  try {
    const response = await fetch(endpoint, {
      headers,
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) {
      const body = await response.text().catch(() => '');
      logger.warn('OpenRouter catalog fetch returned non-ok', {
        endpoint,
        status: response.status,
        body: body.slice(0, 200),
      });
      return null;
    }
    const data = await response.json() as { data?: OpenRouterModel[] };
    const list = Array.isArray(data.data) ? data.data : [];
    const map = new Map<string, OpenRouterModel>();
    for (const m of list) {
      if (m?.id) map.set(m.id, m);
    }
    openRouterCache = { at: Date.now(), models: map };
    logger.info('OpenRouter catalog loaded', { endpoint, modelCount: map.size });
    return map;
  } catch (err) {
    logger.warn('OpenRouter catalog fetch failed', {
      endpoint,
      error: err instanceof Error ? err.message : String(err),
    });
    return null;
  }
}

async function probeOpenRouter(baseUrl: string, providerId: string, apiModelId: string): Promise<Capability[]> {
  const catalog = await loadOpenRouterCatalog(baseUrl, providerId);
  if (!catalog) return [];

  const entry = catalog.get(apiModelId);
  if (!entry) {
    logger.warn('OpenRouter: model not found in catalog', {
      apiModelId,
      hint: 'Check the api_model_id in Settings → Models matches an id from https://openrouter.ai/models exactly',
    });
    return [];
  }

  const caps: Capability[] = [];
  const params = Array.isArray(entry.supported_parameters) ? entry.supported_parameters : [];

  if (params.includes('tools')) {
    caps.push('tools');
  }

  // Vision: prefer the structured `input_modalities`, else the free-form `architecture.modality` string
  // (`text+image->text`).
  const inputModalities = Array.isArray(entry.architecture?.input_modalities)
    ? entry.architecture!.input_modalities!
    : [];
  const modalityString = typeof entry.architecture?.modality === 'string'
    ? entry.architecture!.modality!.toLowerCase()
    : '';
  const hasVision = inputModalities.includes('image') || /(^|\+|\s)image/.test(modalityString);
  if (hasVision) {
    caps.push('vision');
  }

  // OpenRouter exposes reasoning-capable models via `supported_parameters`.
  if (params.includes('reasoning') || params.includes('include_reasoning')) {
    caps.push('thinking');
  }

  // Output modalities: prefer `output_modalities`; the free-form `modality` string is the fallback for older
  // catalog entries.
  const outputModalities = Array.isArray(entry.architecture?.output_modalities)
    ? entry.architecture!.output_modalities!
    : [];

  // Image generation: Gemini 2.5 Flash Image, GPT-5 Image, etc.
  const hasImageOutput = outputModalities.includes('image') ||
    /->.*(^|\+|\s)image/.test(modalityString);
  if (hasImageOutput) {
    caps.push('image_generation');
  }

  // Video generation: Sora 2, Veo 3, Runway, etc.
  const hasVideoOutput = outputModalities.includes('video') ||
    /->.*(^|\+|\s)video/.test(modalityString);
  if (hasVideoOutput) {
    caps.push('video_generation');
  }

  // Audio output is TTS (`audio_generation`, drives `tts_create`) or music (`music_generation`). The modality
  // alone cannot tell them apart, so a name allowlist routes known music models and the rest default to TTS.
  // The ModelRow Edit button overrides a wrong guess.
  const hasAudioOutput = outputModalities.includes('audio') ||
    /->.*(^|\+|\s)audio/.test(modalityString);
  if (hasAudioOutput) {
    const idLower = (entry.id ?? '').toLowerCase();
    const isMusicModel = /\b(lyria|suno|musicgen|audiocraft|stable-?audio|riffusion|mubert|udio)\b/.test(idLower);
    if (isMusicModel) {
      caps.push('music_generation');
    } else {
      caps.push('audio_generation');
    }
  }

  const hasAudioInput = inputModalities.includes('audio') ||
    /(^|\+|\s)audio.*->/.test(modalityString);
  // Transcription only when audio goes in AND text comes out (and audio
  // doesn't come out, which would be a voice-conversion model, not STT).
  if (hasAudioInput && !hasAudioOutput) {
    caps.push('transcription');
  }

  return caps;
}

// ── Dispatcher ──

export async function probeModelCapabilities(input: ProbeInput): Promise<Capability[]> {
  const { providerId, providerType, providerBaseUrl, apiModelId } = input;

  try {
    switch (providerType) {
      case 'ollama': {
        const url = providerBaseUrl ?? 'http://localhost:11434';
        return await probeOllama(url, apiModelId);
      }
      case 'anthropic':
        return anthropicCapabilities(apiModelId);
      case 'openai':
        return openaiCapabilities(apiModelId);
      case 'openai-compatible': {
        // Google's picture connection serves pictures only, so its rows never become chat models.
        if (speaksGeminiApi({ type: providerType, behavesLike: input.providerBehavesLike })) {
          return isImageModelId(apiModelId) ? ['image_generation'] : [];
        }
        if (isOpenRouterHost(providerBaseUrl)) {
          return await probeOpenRouter(providerBaseUrl!, providerId, apiModelId);
        }
        // Generic OpenAI-compatible (MiniMax, Together, etc.): no probe.
        return [];
      }
      default:
        return [];
    }
  } catch (err) {
    logger.warn('Capability probe threw unexpectedly', {
      providerType,
      apiModelId,
      error: err instanceof Error ? err.message : String(err),
    });
    return [];
  }
}

/** A set with nothing left in it is stored as text only: an empty one would read as "unknown". */
export const capabilitiesLeft = <T extends string>(caps: T[]): Array<T | 'text'> => (caps.length > 0 ? caps : ['text']);

// Read the stored capability set. `[]` (missing row, empty or unparseable array) means "unknown, don't gate",
// so a failed probe never locks users out of a working model.
export function getModelCapabilities(modelId: string): Capability[] {
  const db = getDb();
  const row = db.prepare('SELECT m.capabilities, p.auth_type FROM models m LEFT JOIN providers p ON p.id = m.provider_id WHERE m.id = ?').get(modelId) as
    | { capabilities: string; auth_type: string | null }
    | undefined;
  // No row at all → model not in DB, don't gate (unknown model)
  if (!row) return [];
  return usableCapabilities(row.capabilities, row.auth_type);
}

/** The stored set as it can be used through its provider's sign-in, for a row already read. A Claude subscription
 *  connection carries text only, so its models never have `vision` whatever is stored. */
export function usableCapabilities(stored: string | null, authType: string | null): Capability[] {
  // Capabilities column is empty/null → not yet probed, don't gate
  if (!stored) return [];
  try {
    const parsed = JSON.parse(stored);
    if (!Array.isArray(parsed)) return [];
    const caps: Capability[] = [];
    for (const c of parsed) {
      if (typeof c !== 'string') continue;
      const norm = c.toLowerCase();
      if (isCapability(norm) && !caps.includes(norm)) caps.push(norm);
    }
    return authType === 'agent-sdk' && caps.includes('vision') ? capabilitiesLeft(caps.filter((c) => c !== 'vision')) : caps;
  } catch {
    // JSON is corrupt: the row exists and was probed but the data is bad.
    // Default to text-only (safe) rather than [] (enable everything).
    return ['text'];
  }
}

// A refusal a provider proved is stored beside the abilities as `no-<ability>`: it says nothing about the others.
const REFUSAL = 'no-';

function storedRefusals(modelId: string): string[] {
  const row = getDb().prepare('SELECT capabilities FROM models WHERE id = ?').get(modelId) as { capabilities: string | null } | undefined;
  try {
    const parsed: unknown = JSON.parse(row?.capabilities ?? '[]');
    return Array.isArray(parsed) ? parsed.filter((c): c is string => typeof c === 'string' && c.startsWith(REFUSAL)) : [];
  } catch {
    return [];
  }
}

/** Whether the model is known not to do `cap`: its known set leaves it out, or a provider refused it. */
export function lacksCapability(modelId: string, cap: Capability): boolean {
  const caps = getModelCapabilities(modelId);
  return caps.length > 0 ? !caps.includes(cap) : storedRefusals(modelId).includes(REFUSAL + cap);
}

/** Stores what a look at the model found (none: still unknown); what a provider has refused stays off it. */
export function storeCapabilities(modelId: string, found: string[], refusals = storedRefusals(modelId)): void {
  const left = found.length > 0 ? capabilitiesLeft(found.filter((c) => !refusals.includes(REFUSAL + c))) : [];
  getDb().prepare("UPDATE models SET capabilities = ?, updated_at = datetime('now') WHERE id = ?").run(
    JSON.stringify([...left, ...refusals]), modelId,
  );
}

// Called when a provider response proves the model cannot do `cap` (e.g. a 404 "no endpoints found that support
// image input"), so the pre-flight gate catches it later. A cap already known to be missing is a no-op.
export function removeCapability(modelId: string, cap: Capability): boolean {
  if (lacksCapability(modelId, cap)) return false;
  storeCapabilities(modelId, getModelCapabilities(modelId), [...storedRefusals(modelId), REFUSAL + cap]);
  logger.warn('Capability removed via runtime correction', { modelId, removedCap: cap });
  return true;
}

// ── DB helper: resolve provider info + persist capabilities for one model ──

export async function probeAndStoreCapabilities(modelId: string): Promise<Capability[]> {
  const db = getDb();
  const row = db.prepare(`
    SELECT m.id, m.api_model_id, p.id AS provider_id, p.type AS provider_type, p.base_url AS provider_base_url, p.behaves_like AS provider_behaves_like
    FROM models m
    JOIN providers p ON p.id = m.provider_id
    WHERE m.id = ?
  `).get(modelId) as {
    id: string;
    api_model_id: string;
    provider_id: string;
    provider_type: string;
    provider_base_url: string | null;
    provider_behaves_like: string | null;
  } | undefined;

  if (!row) return [];

  const caps = await probeModelCapabilities({
    providerId: row.provider_id,
    providerType: row.provider_type,
    providerBaseUrl: row.provider_base_url,
    providerBehavesLike: row.provider_behaves_like,
    apiModelId: row.api_model_id,
  });

  if (caps.length > 0) {
    storeCapabilities(modelId, caps);
    logger.info('Capabilities probed and stored', {
      modelId,
      apiModelId: row.api_model_id,
      providerType: row.provider_type,
      capabilities: caps,
    });
  } else {
    logger.debug('Capability probe returned empty: leaving existing value in place', {
      modelId,
      apiModelId: row.api_model_id,
      providerType: row.provider_type,
    });
  }

  return caps;
}

/** One short test call to a newly added model on a plain OpenAI-compatible server. 'text' is one that wrote where it
 *  should have called a tool; `null` means "not asked", or nothing found against it, and the stored abilities stay as they are. */
export async function probeByCall(modelId: string): Promise<'text' | 'none' | null> {
  const p = getDb().prepare(`
    SELECT p.type, p.base_url, p.behaves_like FROM models m JOIN providers p ON p.id = m.provider_id WHERE m.id = ?
  `).get(modelId) as { type: string; base_url: string | null; behaves_like: string | null } | undefined;
  if (!p || p.type !== 'openai-compatible' || isOpenRouterHost(p.base_url)
    || speaksGeminiApi({ type: p.type, behavesLike: p.behaves_like })) return null;
  const main = getPrimaryAgentId();
  // Never spend past the day's limit, and never measure the free stand-in the wall would redirect to.
  const { checkBudget, WALL_ESTIMATE_USD } = await import('../costs/budget.js');
  if (!checkBudget(main, WALL_ESTIMATE_USD, modelId).allowed) return null;
  try {
    const { callModel } = await import('../agent/model.js');
    const r = await callModel({
      agentId: main, modelId, purpose: 'model_probe', tools: false, forceReply: true, bestEffort: true,
      abortScope: 'background', systemPrompt: 'You are being tested.',
      messages: [{ role: 'user', content: 'Use the reply tool to answer with the single word READY.' }],
    });
    if (!r.content.toUpperCase().includes('READY')) return 'none';
    return r.replyCall === false ? 'text' : null;
  } catch {
    return isStopFenced(main) ? null : 'none';
  }
}

// Boot backfill: probe every model whose capabilities look stale, i.e. (1) the normalized set is empty (`[]`,
// unparseable, or only non-modern strings such as legacy Ollama `['chat']`), or (2) the raw JSON holds any string
// that is not an ability, which marks a row written by the pre-probe code path even when the
// normalizer would keep `tools`.

export async function backfillEmptyCapabilities(): Promise<void> {
  const db = getDb();
  const rows = db.prepare(`
    SELECT id, capabilities FROM models WHERE id != 'auto'
  `).all() as Array<{ id: string; capabilities: string }>;

  const needsBackfill = rows.filter(r => {
    const normalized = getModelCapabilities(r.id);
    if (normalized.length === 0) return true;

    // Criterion 2: raw array contains any non-modern-vocab string → legacy.
    try {
      const raw = JSON.parse(r.capabilities);
      if (Array.isArray(raw)) {
        for (const c of raw) {
          if (typeof c === 'string' && !isCapability(c) && !c.startsWith(REFUSAL)) {
            return true;
          }
        }
      }
    } catch {
      return true;
    }

    return false;
  });

  if (needsBackfill.length === 0) {
    logger.info('Capability backfill: no models need probing');
    return;
  }

  logger.info('Capability backfill starting', {
    count: needsBackfill.length,
    total: rows.length,
  });

  let probed = 0;
  let populated = 0;
  for (const r of needsBackfill) {
    try {
      const caps = await probeAndStoreCapabilities(r.id);
      probed++;
      if (caps.length > 0) populated++;
    } catch (err) {
      logger.warn('Capability backfill: probe failed', {
        modelId: r.id,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  logger.info('Capability backfill complete', { probed, populated });
}
