// Async video jobs: submit, poll, fetch (OpenAI Sora-style API, as exposed by OpenRouter and compatibles).
//   1. submitVideoJob()      POST /v1/videos              -> provider job id
//   2. pollProviderVideo()   GET  /v1/videos/{id}         -> status / progress
//   3. fetchVideoAsset()     GET  /v1/videos/{id}/content -> mp4 bytes
// submitVideoJob writes the job's charge, then a `video_jobs` row (status='queued'); the poller in video-job-poller.ts owns legs
// 2 and 3 and the chat delivery. Base URL and credential are resolved from the DB by provider_id.

import fs from 'node:fs';
import path from 'node:path';
import { v4 as uuidv4 } from 'uuid';
import { createLogger } from '../logger.js';
import { getDb } from '../db/connection.js';
import { getProviderCredential } from '../config/loader.js';
import { buildWireBody } from './generation-params.js';
import { openAiCompatibleUrl } from './openai-compatible-url.js';
import { isOpenRouterHost } from '../agent/model-contract.js';
import { MIME_BY_EXT } from '../agent/tools/util.js';
import { jobLineage } from './generation-jobs.js';
import { classifyProviderError, neverConnected, noAnswerBehind } from '../agent/provider-error.js';
import { recordCost, clipCharge } from '../costs/tracker.js';
import { redactText } from '../inspect/redact.js';
import { openAgentCall, STOPPED_BY_USER, type AgentCallSlot } from '../agent/abortable-call.js';
import { phasedTransferDeadline } from './transfer-deadline.js';
import type { GenerationParamSpec } from '@dojo/shared';
import { homeDir } from '../home.js';

const logger = createLogger('video-generation');

export const GENERATED_DIR = path.join(homeDir(), '.dojo', 'uploads', 'generated');
function ensureGeneratedDir(): void {
  if (!fs.existsSync(GENERATED_DIR)) {
    fs.mkdirSync(GENERATED_DIR, { recursive: true });
    logger.info('Created generated video directory', { path: GENERATED_DIR });
  }
}

export interface SubmitVideoRequest {
  modelId: string;        // dojo models.id
  agentId: string;        // caller, used for delivery + cost attribution
  prompt: string;
  title?: string;
  // Per-model generation spec plus the agent's validated canonical values; buildWireBody composes the wire body.
  paramSpec: GenerationParamSpec;
  canonicalParams: Record<string, string | number>;
  refImagePath?: string;  // optional reference image (absolute path)
}

export interface SubmitVideoSuccess {
  ok: true;
  jobId: string;          // dojo video_jobs.id (not the provider's)
  providerJobId: string;
  status: 'queued' | 'polling';
}

export interface SubmitVideoError {
  ok: false;
  error: string;
  // STOPPED is the user's own stop button, not a provider failure.
  code: 'MODEL_NOT_FOUND' | 'NO_CREDENTIAL' | 'HTTP_ERROR' | 'NO_JOB_ID' | 'STOPPED' | 'UNKNOWN';
}

export type SubmitVideoResult = SubmitVideoSuccess | SubmitVideoError;

interface ProviderRow { id: string; type: string; base_url: string | null }
interface ModelRow { id: string; api_model_id: string; provider_id: string }

// Provider job state, normalized to four values (providers vary: 'processing', 'succeeded', ...).
export interface ProviderPollResult {
  ok: true;
  status: 'queued' | 'in_progress' | 'completed' | 'failed';
  progress: number | null;   // 0-100 when the provider reports it
  error: string | null;
  durationSeconds: number | null;
}
// `stopped` tells a user stop apart from a provider failure: it is not retryable and must not reach `markFailed`.
export interface ProviderPollError { ok: false; error: string; retryable: boolean; stopped?: true }
export type ProviderPollOutcome = ProviderPollResult | ProviderPollError;

function getModelProvider(modelId: string): { model: ModelRow; provider: ProviderRow; credential: string } | { error: SubmitVideoError } {
  const db = getDb();
  const model = db.prepare('SELECT id, api_model_id, provider_id FROM models WHERE id = ?')
    .get(modelId) as ModelRow | undefined;
  if (!model) return { error: { ok: false, error: `Model ${modelId} not found.`, code: 'MODEL_NOT_FOUND' } };
  const provider = db.prepare('SELECT id, type, base_url FROM providers WHERE id = ?')
    .get(model.provider_id) as ProviderRow | undefined;
  if (!provider) return { error: { ok: false, error: `Provider ${model.provider_id} not found.`, code: 'MODEL_NOT_FOUND' } };
  const credential = getProviderCredential(provider.id);
  if (!credential) {
    return { error: { ok: false, error: `No credential for provider ${provider.id}. Add it in Settings → Providers.`, code: 'NO_CREDENTIAL' } };
  }
  return { model, provider, credential };
}

function resolveProvider(providerId: string): { baseUrl: string | null; credential: string } | null {
  const db = getDb();
  const provider = db.prepare('SELECT id, type, base_url FROM providers WHERE id = ?')
    .get(providerId) as ProviderRow | undefined;
  if (!provider) return null;
  const credential = getProviderCredential(provider.id);
  if (!credential) return null;
  return { baseUrl: provider.base_url, credential };
}

// The asset download's headers window; the body then earns time from its declared size, capped.
const ASSET_HEADERS_TIMEOUT_MS = 30_000;
const ASSET_BODY_BASE_TIMEOUT_MS = 120_000;
const ASSET_BODY_CEILING_MS = 30 * 60_000;

const COMMON_HEADERS = (credential: string): Record<string, string> => ({
  Authorization: `Bearer ${credential}`,
  'X-Title': 'Dojo Agent Platform',
});

/** A video job's one charge in the ledger, under the job's id: written before the provider is asked and restated
 *  when more is known. `refused` restates it to nothing: the provider made no job. Returns the priced cost. */
export function recordVideoCost(
  job: { id: string; agent_id: string; model_id: string; provider_id: string }, seconds: number, refused = false,
): number | null {
  const charge = clipCharge(job.model_id, seconds);
  recordCost({
    id: job.id,
    agentId: job.agent_id,
    modelId: job.model_id,
    providerId: job.provider_id,
    inputTokens: 0,
    outputTokens: 0,
    latencyMs: 0,
    requestType: 'video_generation',
    units: charge.units,
    costUsd: refused ? 0 : undefined,
    outOfTurn: true,
  });
  return charge.costUsd;
}

/** Submit a new video job: writes a `video_jobs` row (status='queued') and returns the dojo job id. */
export async function submitVideoJob(req: SubmitVideoRequest): Promise<SubmitVideoResult> {
  // The 'turn' scope: this leg runs inside `video_create`, which is still waiting, and no job exists yet.
  const slot = openAgentCall(req.agentId, 'turn');
  try {
    if (slot.refused) {
      logger.info('Video submit refused: the user stopped this agent', { modelId: req.modelId });
      return { ok: false, error: STOPPED_BY_USER, code: 'STOPPED' };
    }
    return await dialVideoSubmit(req, slot);
  } finally {
    slot.release();
  }
}

async function dialVideoSubmit(req: SubmitVideoRequest, slot: AgentCallSlot): Promise<SubmitVideoResult> {
  ensureGeneratedDir();
  const resolved = getModelProvider(req.modelId);
  if ('error' in resolved) return resolved.error;
  const { model, provider, credential } = resolved;

  const endpoint = openAiCompatibleUrl(provider.base_url, 'videos');

  // Provider wire fields come from the agent's canonical values per this model's spec; no silent param drop.
  const wire = buildWireBody(req.paramSpec, req.canonicalParams);

  // A reference image is the first frame. OpenRouter takes it as a data URL in a JSON body; other providers take
  // multipart (file part `input_reference`).
  const hasRef = !!req.refImagePath && fs.existsSync(req.refImagePath);
  const fields: Record<string, unknown> = { model: model.api_model_id, prompt: req.prompt, ...wire };
  let form: FormData | null = null;
  if (hasRef) {
    try {
      const refBytes = fs.readFileSync(req.refImagePath!);
      const ext = path.extname(req.refImagePath!).toLowerCase();
      const refMime = MIME_BY_EXT[ext] ?? 'image/png';
      if (isOpenRouterHost(provider.base_url)) {
        const url = `data:${refMime};base64,${refBytes.toString('base64')}`;
        fields.frame_images = [{ type: 'image_url', image_url: { url }, frame_type: 'first_frame' }];
      } else {
        form = new FormData();
        for (const [k, v] of Object.entries(fields)) form.append(k, String(v));
        form.append('input_reference', new Blob([refBytes], { type: refMime }), `reference${ext || '.png'}`);
      }
    } catch (err) {
      return { ok: false, error: `Failed to read reference image: ${err instanceof Error ? err.message : String(err)}`, code: 'HTTP_ERROR' };
    }
  }
  const requestInit: RequestInit = {
    method: 'POST',
    headers: form ? COMMON_HEADERS(credential) : { ...COMMON_HEADERS(credential), 'Content-Type': 'application/json' },
    body: form ?? JSON.stringify(fields),
    // Composed with the stop signal; the 60s submit ceiling stays armed.
    signal: AbortSignal.any([slot.signal, AbortSignal.timeout(60_000)]),
  };

  logger.info('Video gen: submitting job', {
    endpoint, modelId: req.modelId, apiModelId: model.api_model_id,
    wire, hasRefImage: hasRef, promptLength: req.prompt.length,
  });

  const jobId = `vid_${uuidv4().replace(/-/g, '').slice(0, 16)}`;
  // The length asked for is kept: it prices the video when the provider reports none.
  const asked = Number(req.canonicalParams.duration);
  const seconds = Number.isFinite(asked) && asked > 0 ? asked : null;
  const job = { id: jobId, agent_id: req.agentId, model_id: model.id, provider_id: provider.id };
  // Nothing is awaited between the limit check in `video_create` and this charge, so a second video sees it.
  recordVideoCost(job, seconds ?? 0);

  let response: Response;
  try {
    response = await fetch(endpoint, requestInit);
  } catch (err) {
    if (slot.cutByStop()) return { ok: false, error: STOPPED_BY_USER, code: 'STOPPED' };
    if (neverConnected(classifyProviderError(err))) recordVideoCost(job, 0, true);
    return { ok: false, error: `Video submit request failed: ${err instanceof Error ? err.message : String(err)}`, code: 'HTTP_ERROR' };
  }

  if (!response.ok) {
    if (!noAnswerBehind(response.status)) recordVideoCost(job, 0, true);
    const errText = await response.text().catch(() => '');
    return { ok: false, error: `Video provider returned HTTP ${response.status}: ${errText.slice(0, 400)}`, code: 'HTTP_ERROR' };
  }

  let data: { id?: string; status?: string; error?: { message?: string } | string };
  try {
    data = await response.json() as typeof data;
  } catch (err) {
    if (slot.cutByStop()) return { ok: false, error: STOPPED_BY_USER, code: 'STOPPED' };
    return { ok: false, error: `Failed to parse video submit response: ${err instanceof Error ? err.message : String(err)}`, code: 'HTTP_ERROR' };
  }

  const providerJobId = data.id;
  if (!providerJobId) {
    return { ok: false, error: 'Video provider response had no job id.', code: 'NO_JOB_ID' };
  }

  getDb().prepare(`
    INSERT INTO video_jobs
      (id, agent_id, model_id, provider_id, provider_job_id, prompt, title, status, attempt_count,
       source_message_id, turn_number, task_id, conversation_id, duration_seconds)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'queued', 0, ?, ?, ?, ?, ?)
  `).run(jobId, req.agentId, model.id, provider.id, providerJobId, req.prompt, req.title ?? null,
    ...jobLineage(req.agentId), seconds);

  logger.info('Video gen: job queued', { jobId, providerJobId, agentId: req.agentId });
  return { ok: true, jobId, providerJobId, status: 'queued' };
}

/**
 * Poll the provider for a job's current state. Each poll leg registers as an abortable call of
 * `agentId`, since the poller outlives the turn and a stop must reach the leg on the wire.
 */
export async function pollProviderVideo(agentId: string, providerId: string, providerJobId: string): Promise<ProviderPollOutcome> {
  // The 'background' scope: driven by the poll loop, minutes after its turn ended.
  const slot = openAgentCall(agentId, 'background');
  try {
    if (slot.refused) return { ok: false, error: STOPPED_BY_USER, retryable: false, stopped: true };
    return await dialVideoPoll(slot, providerId, providerJobId);
  } finally {
    slot.release();
  }
}

async function dialVideoPoll(slot: AgentCallSlot, providerId: string, providerJobId: string): Promise<ProviderPollOutcome> {
  const resolved = resolveProvider(providerId);
  if (!resolved) return { ok: false, error: `Provider ${providerId} unavailable (no credential?).`, retryable: false };

  let response: Response;
  try {
    response = await fetch(openAiCompatibleUrl(resolved.baseUrl, `videos/${encodeURIComponent(providerJobId)}`), {
      method: 'GET',
      headers: COMMON_HEADERS(resolved.credential),
      // Composed with the stop signal; the 30s poll ceiling stays armed.
      signal: AbortSignal.any([slot.signal, AbortSignal.timeout(30_000)]),
    });
  } catch (err) {
    if (slot.cutByStop()) return { ok: false, error: STOPPED_BY_USER, retryable: false, stopped: true };
    return { ok: false, error: `Poll request failed: ${err instanceof Error ? err.message : String(err)}`, retryable: true };
  }

  if (!response.ok) {
    const errText = await response.text().catch(() => '');
    // 5xx and 429 are transient; other 4xx mean the job id is bad or gone.
    const retryable = response.status >= 500 || response.status === 429;
    return { ok: false, error: `Poll HTTP ${response.status}: ${errText.slice(0, 300)}`, retryable };
  }

  let data: {
    status?: string;
    progress?: number;
    error?: { message?: string } | string | null;
    seconds?: number | string;
    duration_seconds?: number;
  };
  try {
    data = await response.json() as typeof data;
  } catch (err) {
    if (slot.cutByStop()) return { ok: false, error: STOPPED_BY_USER, retryable: false, stopped: true };
    return { ok: false, error: `Poll parse failed: ${err instanceof Error ? err.message : String(err)}`, retryable: true };
  }

  const raw = (data.status ?? '').toLowerCase();
  if (!raw) return { ok: false, error: 'The poll answer carried no status.', retryable: true };
  const status: ProviderPollResult['status'] =
    raw === 'completed' || raw === 'succeeded' || raw === 'success' ? 'completed'
    : raw === 'failed' || raw === 'error' || raw === 'cancelled' || raw === 'canceled' || raw === 'expired' ? 'failed'
    : raw === 'queued' || raw === 'pending' ? 'queued'
    : 'in_progress';

  const errMsg = typeof data.error === 'string' ? data.error
    : data.error && typeof data.error === 'object' ? (data.error.message ?? null)
    : null;

  const durRaw = data.duration_seconds ?? (typeof data.seconds === 'string' ? Number(data.seconds) : data.seconds);
  const durationSeconds = typeof durRaw === 'number' && Number.isFinite(durRaw) ? durRaw : null;

  return {
    ok: true,
    status,
    progress: typeof data.progress === 'number' ? data.progress : null,
    error: errMsg,
    durationSeconds,
  };
}

/** `stopped` marks the user's own stop so the poller does not record it as a failure. */
export type VideoAssetOutcome =
  | { ok: true; filePath: string; filename: string; sizeBytes: number }
  | { ok: false; error: string; retryable?: boolean; stopped?: true };

/** Download the finished asset to ~/.dojo/uploads/generated/<uuid>.mp4. */
export async function fetchVideoAsset(agentId: string, providerId: string, providerJobId: string): Promise<VideoAssetOutcome> {
  // The longest of the three wires; 'background' for the same reason as the poll leg.
  const slot = openAgentCall(agentId, 'background');
  try {
    if (slot.refused) return { ok: false, error: STOPPED_BY_USER, stopped: true };
    return await dialVideoAsset(slot, providerId, providerJobId);
  } finally {
    slot.release();
  }
}

async function dialVideoAsset(slot: AgentCallSlot, providerId: string, providerJobId: string): Promise<VideoAssetOutcome> {
  ensureGeneratedDir();
  const resolved = resolveProvider(providerId);
  if (!resolved) return { ok: false, error: `Provider ${providerId} unavailable.` };

  // The provider must answer within the headers window, then the body gets a deadline from its declared
  // content-length (see transfer-deadline.ts): the clip is already rendered and billed, so it must not be aborted.
  const deadline = phasedTransferDeadline({
    headersMs: ASSET_HEADERS_TIMEOUT_MS,
    bodyBaseMs: ASSET_BODY_BASE_TIMEOUT_MS,
    bodyCeilingMs: ASSET_BODY_CEILING_MS,
    external: slot.signal,
  });

  let response: Response;
  try {
    response = await fetch(openAiCompatibleUrl(resolved.baseUrl, `videos/${encodeURIComponent(providerJobId)}/content`), {
      method: 'GET',
      headers: COMMON_HEADERS(resolved.credential),
      // Composed: the agent's stop still cuts this, alongside the phased deadline.
      signal: deadline.signal,
    });
  } catch (err) {
    deadline.done();
    if (slot.cutByStop()) return { ok: false, error: STOPPED_BY_USER, stopped: true };
    // Name the phase: "never answered" and "stalled mid-body" are different failures.
    if (deadline.firedPhase() === 'headers') {
      return { ok: false, error: `Asset download failed: the provider did not answer within ${Math.round(ASSET_HEADERS_TIMEOUT_MS / 1000)}s.`, retryable: true };
    }
    return { ok: false, error: `Asset download failed: ${err instanceof Error ? err.message : String(err)}`, retryable: true };
  }

  if (!response.ok) {
    deadline.done();
    const errText = await response.text().catch(() => '');
    const retryable = response.status >= 500 || response.status === 429;
    return { ok: false, error: `Asset HTTP ${response.status}: ${errText.slice(0, 300)}`, retryable };
  }

  // Headers are in: re-arm from the size the provider declared for this clip.
  deadline.armBody(Number(response.headers.get('content-length') ?? '0') || null);

  let bytes: Buffer;
  try {
    bytes = Buffer.from(await response.arrayBuffer());
  } catch (err) {
    // A stop landing mid-body surfaces here.
    if (slot.cutByStop()) { deadline.done(); return { ok: false, error: STOPPED_BY_USER, stopped: true }; }
    const stalled = deadline.firedPhase() === 'body';
    const granted = deadline.grantedBodyMs();
    deadline.done();
    if (stalled) {
      return { ok: false, error: `Asset download stalled: the clip stopped arriving inside its ${Math.round((granted ?? 0) / 1000)}s transfer window.`, retryable: true };
    }
    return { ok: false, error: `Asset download failed: ${err instanceof Error ? err.message : String(err)}`, retryable: true };
  }
  deadline.done();
  if (bytes.length === 0) return { ok: false, error: 'Asset download returned an empty body.' };
  // A video opens with its format's mark (`ftyp` for mp4 and mov, a number for webm): an error message does not.
  if (bytes.toString('latin1', 4, 8) !== 'ftyp' && bytes.toString('hex', 0, 4) !== '1a45dfa3') {
    const type = response.headers.get('content-type') ?? 'no content type';
    // Its words are quoted without any web address: a link to a stored file can carry its own key.
    const said = /json|text|xml/i.test(type)
      ? `: ${redactText(bytes.toString('utf8', 0, 4000)).replace(/https?:[^\s"'<>]+/gi, '(link left out)').slice(0, 300)}` : '';
    return { ok: false, error: `Asset download brought a reply that is not a video file (${type})${said}` };
  }

  const filename = `${uuidv4()}.mp4`;
  const filePath = path.join(GENERATED_DIR, filename);
  try {
    fs.writeFileSync(filePath, bytes);
  } catch (err) {
    return { ok: false, error: `Failed to write video to disk: ${err instanceof Error ? err.message : String(err)}` };
  }
  return { ok: true, filePath, filename, sizeBytes: bytes.length };
}

/**
 * Best-effort provider-side cancel; true if the provider accepted it. Deliberately NOT registered as an
 * abortable call: it enacts the cancel, and the stop that asked for it must not abort the request.
 */
export async function cancelProviderVideo(providerId: string, providerJobId: string): Promise<boolean> {
  const resolved = resolveProvider(providerId);
  if (!resolved) return false;
  try {
    const response = await fetch(openAiCompatibleUrl(resolved.baseUrl, `videos/${encodeURIComponent(providerJobId)}/cancel`), {
      method: 'POST',
      headers: COMMON_HEADERS(resolved.credential),
      signal: AbortSignal.timeout(30_000),
    });
    return response.ok;
  } catch {
    return false;
  }
}
