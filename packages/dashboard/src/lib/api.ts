import type {
  ApiResponse,
  LoginResponse,
  AuthMeResponse,
  SetupStatusResponse,
  CreateProviderRequest,
  EditProviderRequest,
  EditProviderResponse,
  ProviderResponse,
  ProvidersListResponse,
  ModelsListResponse,
  IdentityFileResponse,
  GenerateIdentityRequest,
  GenerateIdentityResponse,
  SendMessageResponse,
  ChatHistoryResponse,
  AgentsListResponse,
  AgentDetailResponse,
  HealthResponse,
  LogsResponse,
  UnattendedTurn,
  DagApiResponse,
  SummaryDetailResponse,
  SearchResultsResponse,
  BriefingResponse,
  CompactionResponse,
  ProjectsListResponse,
  ProjectDetail,
  CreateProjectRequest,
  CreateProjectResponse,
  TasksListResponse,
  TaskDetailResponse,
  CreateTaskRequest,
  UpdateTaskRequest,
  CreateAgentRequest,
  GenerationParamSpec,
  VoiceOption,
  InterAgentMessage,
  AccessGrants,
  ImportedFact,
} from '@dojo/shared';

// ── THE TRANSPORT LIVES NEXT DOOR ──
// `lib/door.ts` owns how a call is authenticated, what a 401 does, and the promise
// that a dead network is a VALUE rather than a throw. It is a separate file
// because that is a POLICY and this file is a CATALOGUE, but it is
// re-exported from here, so every caller keeps importing from `lib/api` and
// `vi.mock('../lib/api')` stays the one seam that mocks the network.
import { setToken, request, requestRaw, requestForm } from './door';
import { takeVoiceInstallFailure, clearVoiceInstallFailure, VOICE_INSTALL_RESTARTED } from './voice-install-failures';
import { downloadFilename } from './save-file';

export { request, requestRaw, requestForm, fetchUrl, getToken, clearToken } from './door';
export type { RawResult } from './door';

// ── Auth ──

export const login = async (password: string): Promise<ApiResponse<LoginResponse>> => {
  const result = await request<LoginResponse>('/auth/login', {
    method: 'POST',
    body: JSON.stringify({ password }),
  });
  if (result.ok) {
    setToken(result.data.token);
    // CSRF token is set via Set-Cookie header (non-httpOnly cookie)
  }
  return result;
};

export const logout = (): Promise<ApiResponse<null>> => request<null>('/auth/logout', { method: 'POST' });

export const checkAuth = async (): Promise<ApiResponse<AuthMeResponse>> => {
  return request<AuthMeResponse>('/auth/me');
};

export const changePassword = async (
  currentPassword: string,
  newPassword: string,
): Promise<ApiResponse<void>> => {
  return request<void>('/auth/change-password', {
    method: 'POST',
    body: JSON.stringify({ currentPassword, newPassword }),
  });
};

export interface DataExit { what: string; where: string }

export const getDataExits = async (): Promise<ApiResponse<DataExit[]>> => {
  return request<DataExit[]>('/config/data-exits');
};

// ── Setup ──

export const getSetupStatus = async (): Promise<ApiResponse<SetupStatusResponse>> => {
  return request<SetupStatusResponse>('/setup/status');
};

// ── Providers ──

export const createProvider = async (
  data: CreateProviderRequest,
): Promise<ApiResponse<ProviderResponse>> => {
  return request<ProviderResponse>('/config/providers', {
    method: 'POST',
    body: JSON.stringify(data),
  });
};

export const getProviders = async (): Promise<ApiResponse<ProvidersListResponse>> => {
  return request<ProvidersListResponse>('/config/providers');
};

export const deleteProvider = async (id: string): Promise<ApiResponse<void>> => {
  return request<void>(`/config/providers/${id}`, {
    method: 'DELETE',
  });
};

export const validateProvider = async (id: string): Promise<ApiResponse<{ valid: boolean }>> => {
  return request<{ valid: boolean }>(`/config/providers/${id}/validate`, {
    method: 'POST',
  });
};


// ── Browse Models (OpenRouter / aggregator providers) ──

export interface BrowseModelResult {
  apiModelId: string;
  name: string;
  contextWindow: number | null;
  maxOutputTokens: number | null;
  inputCostPerM: number | null;
  outputCostPerM: number | null;
  // Whether the provider catalog reported a nonzero price for this model.
  // False for media-only generators OpenRouter lists as free; drives the
  // red "no price" hint and the add-pricing modal default.
  priceAvailable?: boolean;
  // Output modalities from the catalog (e.g. ['image'], ['video']). Used
  // to default the pricing unit sensibly in the add modal.
  outputModalities?: string[];
  // Optional: when provided via the add modal / manual add, these are
  // stored directly instead of probing the provider catalog.
  capabilities?: string[];
  // Pricing unit + cost. Token rows use inputCostPerM/outputCostPerM;
  // every other unit stores costPerUnit. costPerMegapixel is the legacy
  // field kept for the compat window.
  pricingUnit?: 'token' | 'megapixel' | 'second' | 'character' | 'minute' | 'item';
  costPerUnit?: number | null;
  costPerMegapixel?: number | null;
}

export const browseProviderModels = async (providerId: string, query: string): Promise<ApiResponse<BrowseModelResult[]>> => {
  return request<BrowseModelResult[]>(`/config/providers/${providerId}/browse-models?q=${encodeURIComponent(query)}`);
};

export const addProviderModel = async (providerId: string, model: BrowseModelResult): Promise<ApiResponse<Record<string, unknown>>> => {
  return request<Record<string, unknown>>(`/config/providers/${providerId}/add-model`, {
    method: 'POST',
    body: JSON.stringify(model),
  });
};

// ── Models ──

export const enableModels = async (modelIds: string[]): Promise<ApiResponse<void>> => {
  return request<void>('/config/models/enable', {
    method: 'POST',
    body: JSON.stringify({ modelIds }),
  });
};

export const disableModels = async (modelIds: string[]): Promise<ApiResponse<{ disabled: number; agentsMoved: number }>> => {
  return request<{ disabled: number; agentsMoved: number }>('/config/models/disable', {
    method: 'POST',
    body: JSON.stringify({ modelIds }),
  });
};

export const checkModelUsage = async (modelIds: string[]): Promise<ApiResponse<{ usages: Array<{ modelId: string; modelName: string; usedBy: Array<{ type: string; id: string; name: string }> }> }>> => {
  return request<{ usages: Array<{ modelId: string; modelName: string; usedBy: Array<{ type: string; id: string; name: string }> }> }>('/config/models/check-usage', {
    method: 'POST',
    body: JSON.stringify({ modelIds }),
  });
};

export const getModels = async (): Promise<ApiResponse<ModelsListResponse>> => {
  return request<ModelsListResponse>('/config/models');
};

// ── LiteLLM pricing sync (Anthropic/OpenAI/DeepSeek refresh) ──

export interface LitellmSyncStatus {
  lastStatus: 'success' | 'failure' | null;
  lastRunAt: string | null;
  lastUpdatedCount: number | null;
  lastProvidersTouched: number | null;
  lastError: string | null;
}

export const getPricingSyncStatus = async (): Promise<ApiResponse<LitellmSyncStatus>> => {
  return request<LitellmSyncStatus>('/config/pricing-sync/status');
};

export const runPricingSync = async (): Promise<ApiResponse<LitellmSyncStatus>> => {
  return request<LitellmSyncStatus>('/config/pricing-sync/run', { method: 'POST' });
};

export const updateModelPricing = async (
  modelId: string,
  pricing: {
    inputCostPerM?: number;
    outputCostPerM?: number;
    pricingUnit?: 'token' | 'megapixel' | 'second' | 'character' | 'minute' | 'item';
    costPerUnit?: number | null;
    /** @deprecated send costPerUnit instead. */
    costPerMegapixel?: number | null;
  },
): Promise<ApiResponse<unknown>> => {
  return request(`/config/models/${modelId}/pricing`, {
    method: 'PUT',
    body: JSON.stringify(pricing),
  });
};

export const deleteModel = async (modelId: string): Promise<ApiResponse<unknown>> => {
  return request(`/config/models/${modelId}`, { method: 'DELETE' });
};

export const updateModelCapabilities = async (
  modelId: string,
  capabilities: string[],
): Promise<ApiResponse<unknown>> => {
  return request(`/config/models/${modelId}/capabilities`, {
    method: 'PUT',
    body: JSON.stringify({ capabilities }),
  });
};

export const updateModelGenerationParams = async (
  modelId: string,
  generationParams: GenerationParamSpec | null,
): Promise<ApiResponse<unknown>> => {
  return request(`/config/models/${modelId}/generation-params`, {
    method: 'PUT',
    body: JSON.stringify({ generationParams }),
  });
};

export const updateModelVoiceCatalog = async (
  modelId: string,
  voiceCatalog: VoiceOption[] | null,
): Promise<ApiResponse<unknown>> => {
  return request(`/config/models/${modelId}/voice-catalog`, {
    method: 'PUT',
    body: JSON.stringify({ voiceCatalog }),
  });
};

export const updateModelThinking = async (
  modelId: string,
  enabled: boolean,
): Promise<ApiResponse<unknown>> => {
  return request(`/config/models/${modelId}/thinking`, {
    method: 'PATCH',
    body: JSON.stringify({ enabled }),
  });
};

// How hard the model thinks. The server refuses a level the model's wire does not accept.
export const updateModelThinkingLevel = async (
  modelId: string,
  level: string,
): Promise<ApiResponse<unknown>> => {
  return request(`/config/models/${modelId}/thinking`, {
    method: 'PATCH',
    body: JSON.stringify({ level }),
  });
};

export const updateModelNumCtx = async (
  modelId: string,
  override: number | null,
): Promise<ApiResponse<unknown>> => {
  return request(`/config/models/${modelId}/num-ctx`, {
    method: 'PATCH',
    body: JSON.stringify({ override }),
  });
};

// The two numbers that decide how much answer fits. PARTIAL: only the fields passed
// are changed, so correcting an output cap cannot silently wipe a context window. `null` is a
// real value and means "let discovery decide"; omit a field to leave it alone.
export const updateModelLimits = async (
  modelId: string,
  limits: { maxOutputTokens?: number | null; contextWindow?: number | null },
): Promise<ApiResponse<unknown>> => {
  return request(`/config/models/${modelId}/limits`, {
    method: 'PATCH',
    body: JSON.stringify(limits),
  });
};

// Edit a provider that already exists. ONLY the fields present are changed, which is
// the whole reason this is not `createProvider` over the same id: that door full-replaces the
// identity fields, so an edit form built on it would clear a dialect declaration or a patience
// pair for anyone who did not re-send them. `credential` omitted or blank keeps the stored key
// (it is never sent to the client, so a form cannot round-trip it). The answer carries
// `revalidationRequired`, which is the caller's cue to run `validateProvider`.
export const updateProvider = async (
  providerId: string,
  edit: EditProviderRequest,
): Promise<EditProviderResponse> => {
  return await request<ProviderResponse>(`/config/providers/${providerId}`, {
    method: 'PATCH',
    body: JSON.stringify(edit),
  }) as EditProviderResponse;
};

// Set or clear how long this provider's streaming calls may wait. Null on a field
// means "use the standard bound". Its own narrow route rather than a re-POST of the provider:
// `POST /config/providers` over an existing id full-replaces the identity fields, so editing
// a timeout through it could rewrite a base URL.
export const updateProviderResponsePatience = async (
  providerId: string,
  patience: { firstChunkTimeoutMs?: number | null; streamIdleTimeoutMs?: number | null },
): Promise<ApiResponse<ProviderResponse>> => {
  return request<ProviderResponse>(`/config/providers/${providerId}/response-patience`, {
    method: 'PATCH',
    body: JSON.stringify(patience),
  });
};

// Set or clear the tokens-per-second this box's owner says it reads a prompt at. `null`
// leaves it undeclared, which means "use whatever the engine measured for itself", not
// "the feature is off". A declared figure always wins over a measured one. Its own narrow
// route: the identity door refuses this field by name.
export const updateProviderPrefillThroughput = async (
  providerId: string,
  prefillTokensPerSec: number | null,
): Promise<ApiResponse<ProviderResponse>> => {
  return request<ProviderResponse>(`/config/providers/${providerId}/prefill-throughput`, {
    method: 'PATCH',
    body: JSON.stringify({ prefillTokensPerSec }),
  });
};

export const updateProviderHostRam = async (
  providerId: string,
  ramGb: number | null,
): Promise<ApiResponse<unknown>> => {
  return request(`/config/providers/${providerId}/host-ram`, {
    method: 'PATCH',
    body: JSON.stringify({ ramGb }),
  });
};

// ── Identity ──

export const getIdentity = async (
  file: string,
): Promise<ApiResponse<IdentityFileResponse>> => {
  return request<IdentityFileResponse>(`/config/identity/${file}`);
};

export const updateIdentity = async (
  file: string,
  content: string,
  base?: string,   // the text this edit was built on; the server refuses the save if the stored text moved
): Promise<ApiResponse<void>> => {
  return request<void>(`/config/identity/${file}`, {
    method: 'PUT',
    body: JSON.stringify(base === undefined ? { content } : { content, base }),
  });
};

export const generateIdentity = async (
  data: GenerateIdentityRequest,
): Promise<ApiResponse<GenerateIdentityResponse>> => {
  return request<GenerateIdentityResponse>('/config/identity/generate', {
    method: 'POST',
    body: JSON.stringify(data),
  });
};

// ── Chat ──

export interface AttachmentInfo {
  fileId: string;
  filename: string;
  mimeType: string;
  size: number;
  path: string;
  category: 'image' | 'pdf' | 'text' | 'office' | 'audio' | 'video' | 'unknown';
}

// Files smaller than this threshold ride the one-shot multipart endpoint.
// Anything bigger gets streamed via the chunked endpoint so a Cloudflare
// tunnel's 100 MB per-request body limit doesn't drop the upload.
const CHUNKED_UPLOAD_THRESHOLD = 25 * 1024 * 1024;   // 25 MB
const UPLOAD_CHUNK_SIZE = 25 * 1024 * 1024;          // chunk size to send

async function uploadFileChunked(
  agentId: string,
  file: File,
): Promise<{ ok: true; data: AttachmentInfo } | { ok: false; error: string }> {
  // 1. Start a session, server allocates uploadId + a .part file.
  const start = await requestRaw(`/upload/start/${agentId}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      filename: file.name,
      mimeType: file.type || 'application/octet-stream',
      size: file.size,
    }),
  });
  if (!start.ok) return { ok: false, error: start.error || 'Failed to start chunked upload' };
  const startResp = start.response;
  const startJson = await startResp.json().catch(() => null) as { ok?: boolean; data?: { uploadId?: string }; error?: string } | null;
  if (!startResp.ok || !startJson?.ok || !startJson.data?.uploadId) {
    return { ok: false, error: startJson?.error ?? 'Failed to start chunked upload' };
  }
  const uploadId = startJson.data.uploadId;

  // 2. Send chunks sequentially. Chunks must arrive in order; any
  //    failure aborts the whole upload (server-side .part stays on disk
  //    and gets cleaned up by the 1h idle-session reaper).
  const totalChunks = Math.max(1, Math.ceil(file.size / UPLOAD_CHUNK_SIZE));
  for (let i = 0; i < totalChunks; i++) {
    const offset = i * UPLOAD_CHUNK_SIZE;
    const end = Math.min(offset + UPLOAD_CHUNK_SIZE, file.size);
    const slice = file.slice(offset, end);
    const form = new FormData();
    form.append('chunk', slice, file.name);
    const sent = await requestRaw(`/upload/chunk/${agentId}/${uploadId}/${i}`, {
      method: 'POST',
      body: form,
    });
    if (!sent.ok) return { ok: false, error: sent.error || `Chunk ${i + 1}/${totalChunks} failed` };
    const chunkResp = sent.response;
    const chunkJson = await chunkResp.json().catch(() => null) as { ok?: boolean; error?: string } | null;
    if (!chunkResp.ok || !chunkJson?.ok) {
      return { ok: false, error: chunkJson?.error ?? `Chunk ${i + 1}/${totalChunks} failed` };
    }
  }

  // 3. Finalize. Server validates assembled size, renames .part → final.
  const finish = await requestRaw(`/upload/finish/${agentId}/${uploadId}`, { method: 'POST' });
  if (!finish.ok) return { ok: false, error: finish.error || 'Failed to finalize upload' };
  const finishResp = finish.response;
  const finishJson = await finishResp.json().catch(() => null) as { ok?: boolean; data?: AttachmentInfo; error?: string } | null;
  if (!finishResp.ok || !finishJson?.ok || !finishJson.data) {
    return { ok: false, error: finishJson?.error ?? 'Failed to finalize upload' };
  }
  return { ok: true, data: finishJson.data };
}

export const uploadFiles = async (agentId: string, files: File[]): Promise<ApiResponse<AttachmentInfo[]>> => {
  // Route large files through the chunked path so they survive the
  // Cloudflare tunnel's 100 MB per-request body limit. Small files keep
  // using the one-shot multipart endpoint, fewer round trips.
  const largeFiles = files.filter(f => f.size >= CHUNKED_UPLOAD_THRESHOLD);
  const smallFiles = files.filter(f => f.size < CHUNKED_UPLOAD_THRESHOLD);
  const results: AttachmentInfo[] = [];

  for (const file of largeFiles) {
    const result = await uploadFileChunked(agentId, file);
    if (!result.ok) {
      return { ok: false as const, error: `Chunked upload failed for "${file.name}": ${result.error}` };
    }
    results.push(result.data);
  }

  if (smallFiles.length > 0) {
    const formData = new FormData();
    for (const file of smallFiles) {
      formData.append('files', file);
    }
    const data = await requestForm<AttachmentInfo[]>(`/upload/${agentId}`, formData);
    if (!data.ok) {
      return { ok: false as const, error: data.error || 'Upload failed' };
    }
    results.push(...data.data);
  }

  return { ok: true as const, data: results };
};

// A raw call's 2xx response, or the server's refusal words (its JSON `error`, else "<what> (<status>)").
const rawOrRefusal = async (path: string, init: RequestInit | undefined, what: string): Promise<{ ok: true; res: Response } | { ok: false; error: string }> => {
  const sent = await requestRaw(path, init);
  if (!sent.ok) return { ok: false, error: sent.error };
  if (sent.response.ok) return { ok: true, res: sent.response };
  const data = await sent.response.json().catch(() => null) as { error?: string } | null;
  return { ok: false, error: data?.error ?? `${what} (${sent.response.status})` };
};

// A picture of one window, taken server-side. The answer is the PNG itself,
// or a non-2xx JSON refusal whose words the caller reads (requestRaw keeps
// the status and body for exactly this).
export const windowPicture = async (windowId: number): Promise<{ ok: true; blob: Blob } | { ok: false; error: string }> => {
  const got = await rawOrRefusal('/upload/window-picture', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ windowId }),
  }, 'Window picture failed');
  return got.ok ? { ok: true, blob: await got.res.blob() } : got;
};

export const sendMessage = async (
  agentId: string,
  content: string,
  attachments?: AttachmentInfo[],
): Promise<ApiResponse<SendMessageResponse>> => {
  return request<SendMessageResponse>(`/chat/${agentId}/messages`, {
    method: 'POST',
    body: JSON.stringify({ content, attachments: attachments?.length ? attachments : undefined }),
  });
};

// Calls off a waiting owner send: the server marks it called off; the bubble is never deleted.
export const takeBackMessage = async (agentId: string, messageId: string): Promise<ApiResponse<{ messageId: string }>> => {
  return request<{ messageId: string }>(`/chat/${agentId}/messages/${messageId}/take-back`, {
    method: 'POST',
  });
};

export const getChatHistory = async (
  agentId: string,
  limit?: number,
  before?: string,
): Promise<ApiResponse<ChatHistoryResponse>> => {
  const params = new URLSearchParams();
  if (limit) params.set('limit', String(limit));
  if (before) params.set('before', before);
  const query = params.toString();
  return request<ChatHistoryResponse>(`/chat/${agentId}/messages${query ? `?${query}` : ''}`);
};

// The owner's conversation with one agent as a plain-text download. `requestRaw`, not `request`:
// the answer is a text file plus a Content-Disposition header, not a JSON envelope.
export const exportConversation = async (
  agentId: string,
): Promise<{ ok: true; blob: Blob; filename: string } | { ok: false; error: string }> => {
  const got = await rawOrRefusal(`/chat/${agentId}/export.txt`, undefined, 'Export failed');
  if (!got.ok) return got;
  return { ok: true, blob: await got.res.blob(), filename: downloadFilename(got.res, 'conversation.txt') };
};

// ── Inter-agent lane ──

// Load the inter-agent (A2A + engine-notice) messages the agent RECEIVED, in
// chronological order. Backs the dashboard's Inter-Agent lane; the live path is
// the `interagent:message` WS event.
export const getInterAgentMessages = async (
  agentId: string,
  limit?: number,
): Promise<ApiResponse<InterAgentMessage[]>> => {
  const params = new URLSearchParams();
  if (limit) params.set('limit', String(limit));
  const query = params.toString();
  return request<InterAgentMessage[]>(`/interagent/${agentId}${query ? `?${query}` : ''}`);
};

// Which helper threads sit behind each of an agent's answers. Backs the chat's "Helpers' own words" link.
export const getAnswerThreads = async (
  agentId: string,
): Promise<ApiResponse<Array<{ messageId: string; threadIds: string[] }>>> => {
  return request<Array<{ messageId: string; threadIds: string[] }>>(`/interagent/${agentId}/answer-threads`);
};

// ── Files ──

/** One row of the shared_files registry: a file an agent made or showed. */
export interface AgentFileRow {
  id: string;
  filename: string;
  mimeType: string;
  size: number;
  path: string;
  createdAt: string;
}

// Files the viewed agent made or showed the owner, newest first. Backs the Files page.
export const getAgentFiles = async (agentId: string): Promise<ApiResponse<{ files: AgentFileRow[] }>> => {
  return request<{ files: AgentFileRow[] }>(`/files/${agentId}`);
};

// ── Agents ──

/** Live agents only; `all` adds the ended ones (the Agents page's history). */
export const getAgents = async (opts?: { all?: boolean }): Promise<ApiResponse<AgentsListResponse>> => {
  return request<AgentsListResponse>(opts?.all ? '/agents?all=1' : '/agents');
};

export const getAgent = async (id: string): Promise<ApiResponse<AgentDetailResponse>> => {
  return request<AgentDetailResponse>(`/agents/${id}`);
};

export const setAgentModel = async (agentId: string, modelId: string): Promise<ApiResponse<AgentDetailResponse>> => {
  return request<AgentDetailResponse>(`/agents/${agentId}/model`, {
    method: 'PATCH',
    body: JSON.stringify({ modelId }),
  });
};

// ── System ──

export const getHealth = async (): Promise<ApiResponse<HealthResponse>> => {
  return request<HealthResponse>('/health');
};

// Server restart: hits the system route that exits the process so launchd
// brings it back. The response's `mode` distinguishes production (auto-
// restart via launchd) from dev (manual `npm run dev` re-run required).
export interface RestartServerResponse {
  restarting: boolean;
  mode: 'dev' | 'production';
  message: string;
}
export const restartServer = async (): Promise<ApiResponse<RestartServerResponse>> => {
  return request<RestartServerResponse>('/system/restart', { method: 'POST' });
};

// What is connected right now: one row per channel family and per integration,
// served from the server's capability registry.
export interface ReachResponse {
  channels: Array<{ name: string; configured: boolean }>;
  integrations: Array<{ name: string; connected: boolean }>;
}
export const getReach = async (): Promise<ApiResponse<ReachResponse>> => {
  return request<ReachResponse>('/system/reach');
};

// ── Platform backup cleanup ──
// The auto-update flow leaves a full platform.backup-<version> directory
// on disk per update (~100-200MB each). Auto-prune keeps the last 2 after
// every update; these endpoints let the user inspect + manually free more.
// Cleanup runs as a fire-and-forget background job - dashboard polls the
// status endpoint until inProgress flips to false.
export interface PlatformBackupInfo {
  name: string;
  version: string;
  mtime: string;
}
export interface ListPlatformBackupsResponse {
  count: number;
  keepDefault: number;
  backups: PlatformBackupInfo[];
}
export const listPlatformBackups = async (): Promise<ApiResponse<ListPlatformBackupsResponse>> => {
  return request<ListPlatformBackupsResponse>('/update/backups');
};

export interface StartCleanupResponse {
  status: 'started' | 'noop';
  targetCount?: number;
  kept: number;
  message: string;
}
export const cleanupPlatformBackups = async (keep: number): Promise<ApiResponse<StartCleanupResponse>> => {   // no default; the caller passes the server's keepDefault
  return request<StartCleanupResponse>('/update/backups/cleanup', {
    method: 'POST',
    body: JSON.stringify({ keep }),
  });
};

export interface CleanupStatusResponse {
  inProgress: boolean;
  startedAt: string | null;
  finishedAt: string | null;
  deletedCount: number;
  failedCount: number;
  targetCount: number;
  error: string | null;
  remainingOnDisk: number;
}
export const getCleanupStatus = async (): Promise<ApiResponse<CleanupStatusResponse>> => {
  return request<CleanupStatusResponse>('/update/backups/cleanup/status');
};

// ── Plaud integration ──
// Plaud is a meeting-recording service. Auth flow is unusual: the user
// clicks Connect, server spawns the Plaud CLI's `login` subprocess, the
// CLI emits an OAuth URL over WebSocket (`plaud:auth_url`), user opens
// it, completes the flow, server detects subprocess exit and broadcasts
// `plaud:connected`. Dashboard listens to both events.
export interface PlaudStatus {
  connected: boolean;
  /** Was connected, the login expired: a third state, and the only one that is an
   *  instruction to the user. Served by the route; NOT re-derived here: a client
   *  that guesses the wire shape is a lie held together by a remap. */
  reauthRequired: boolean;
  email: string | null;
  connectedAt: string | null;
  loginInProgress: boolean;
  loginUrl: string | null;
}
export const getPlaudStatus = async (): Promise<ApiResponse<PlaudStatus>> => {
  return request<PlaudStatus>('/plaud/status');
};

export const connectPlaud = async (): Promise<ApiResponse<{ status: 'started' | 'already_in_progress'; message: string }>> => {
  return request<{ status: 'started' | 'already_in_progress'; message: string }>('/plaud/connect', { method: 'POST' });
};

export const cancelPlaudConnect = async (): Promise<ApiResponse<{ cancelled: boolean }>> => {
  return request<{ cancelled: boolean }>('/plaud/cancel-connect', { method: 'POST' });
};

export const disconnectPlaud = async (): Promise<ApiResponse<{ disconnected: boolean }>> => {
  return request<{ disconnected: boolean }>('/plaud/disconnect', { method: 'POST' });
};


// ── GitHub integration ──
// Device flow: the user presses Connect, the server asks GitHub for a code,
// the user types it at github.com/login/device, and the server polls until
// GitHub answers. No redirect and no callback route, so it works over a
// tunnel, unlike the Google/Microsoft cards above.
//
// `GithubStatus` is declared twice ON PURPOSE: once server-side in
// `github/status.ts`, once here, because `packages/dashboard` cannot import
// from `packages/server`. Same eleven fields, same names, same types; the
// route serves that shape and this client NEVER re-derives or remaps it: a client
// that guesses the wire shape is a lie held together by a remap. If the two ever
// disagree, the server's is right;
// `the-github-card-reports-connection-truth.test.ts` fails from both sides.
export interface GithubStatus {
  connected: boolean;
  login: string | null;
  scope: string | null;
  connectedAt: string | null;
  /** The LAST LIVE OUTCOME of a real GitHub call. Not a heartbeat, not a guess. */
  lastOkAt: string | null;
  lastError: string | null;
  /** The seal will not open, or GitHub refused the credential. Served, never re-derived. */
  reauthRequired: boolean;
  clientIdConfigured: boolean;
  loginInProgress: boolean;
  userCode: string | null;
  verificationUri: string | null;
}
export const getGithubStatus = async (): Promise<ApiResponse<GithubStatus>> =>
  request<GithubStatus>('/github/status');
export const connectGithub = async (): Promise<ApiResponse<{
  userCode: string; verificationUri: string; expiresAt: number; intervalMs: number;
}>> => request('/github/connect', { method: 'POST' });
export const cancelGithubConnect = async (): Promise<ApiResponse<{ cancelled: boolean }>> =>
  request('/github/cancel-connect', { method: 'POST' });
export const disconnectGithub = async (): Promise<ApiResponse<{ disconnected: boolean }>> =>
  request('/github/disconnect', { method: 'POST' });

// ── Agent credentials vault ──
// Encrypted store for third-party API credentials that agents collect
// while building techniques. Separate from secrets.yaml (platform-
// managed) and vault entries (knowledge that decays). List endpoint
// returns metadata only; /reveal returns the decrypted value.
export interface CredentialSummary {
  id: string;
  service_name: string;
  description: string | null;
  created_by_agent_id: string | null;
  created_at: string;
  updated_at: string;
  last_accessed_at: string | null;
  last_accessed_by_agent_id: string | null;
  access_count: number;
}
export interface CredentialRevealed extends CredentialSummary {
  credentials: Record<string, unknown>;
}
export const listCredentials = async (): Promise<ApiResponse<{ count: number; credentials: CredentialSummary[] }>> => {
  return request<{ count: number; credentials: CredentialSummary[] }>('/credentials');
};
export const revealCredential = async (id: string): Promise<ApiResponse<Pick<CredentialRevealed, 'id' | 'service_name' | 'description' | 'credentials'>>> => {
  return request<Pick<CredentialRevealed, 'id' | 'service_name' | 'description' | 'credentials'>>(`/credentials/${encodeURIComponent(id)}/reveal`);
};
export const createCredential = async (input: { service_name: string; credentials: Record<string, unknown>; description?: string | null }): Promise<ApiResponse<{ id: string; service_name: string; description: string | null; created_at: string }>> => {
  return request<{ id: string; service_name: string; description: string | null; created_at: string }>('/credentials', {
    method: 'POST', body: JSON.stringify(input),
  });
};
export const updateCredentialApi = async (id: string, input: { credentials: Record<string, unknown>; description?: string }): Promise<ApiResponse<{ id: string; service_name: string }>> => {
  return request<{ id: string; service_name: string }>(`/credentials/${encodeURIComponent(id)}`, {
    method: 'PATCH', body: JSON.stringify(input),
  });
};
export const deleteCredential = async (id: string): Promise<ApiResponse<{ deleted: boolean }>> => {
  return request<{ deleted: boolean }>(`/credentials/${encodeURIComponent(id)}`, { method: 'DELETE' });
};

// Contacts: DOJO-native people store.
export interface ContactDto {
  id: string;
  display_name: string;
  preferred_name: string | null;
  emails: string[];
  phones: string[];
  imessage_handles: string[];
  company: string | null;
  role: string | null;
  notes: string | null;
  tags: string[];
  created_by_agent_id: string | null;
  last_updated_by_agent_id: string | null;
  created_at: string;
  updated_at: string;
}
export interface ContactInputDto {
  display_name?: string;
  preferred_name?: string | null;
  emails?: string[];
  phones?: string[];
  imessage_handles?: string[];
  company?: string | null;
  role?: string | null;
  notes?: string | null;
  tags?: string[];
}
export const listContactsApi = async (params: { q?: string; sort_by?: 'updated' | 'name' | 'company'; sort_dir?: 'asc' | 'desc'; limit?: number; offset?: number } = {}): Promise<ApiResponse<{ count: number; total: number; contacts: ContactDto[] }>> => {
  const qs = new URLSearchParams();
  if (params.q) qs.set('q', params.q);
  if (params.sort_by) qs.set('sort_by', params.sort_by);
  if (params.sort_dir) qs.set('sort_dir', params.sort_dir);
  if (params.limit) qs.set('limit', String(params.limit));
  if (params.offset) qs.set('offset', String(params.offset));
  const suffix = qs.toString() ? `?${qs.toString()}` : '';
  return request<{ count: number; total: number; contacts: ContactDto[] }>(`/contacts${suffix}`);
};
export const createContactApi = async (input: ContactInputDto): Promise<ApiResponse<ContactDto>> => {
  return request<ContactDto>('/contacts', { method: 'POST', body: JSON.stringify(input) });
};
/**
 * Update a contact. Pass `expectedUpdatedAt` for optimistic locking:
 * if the server's current updated_at doesn't match, the response is
 * a 409 with `data.current` containing the server-side record so the
 * UI can show a conflict resolution prompt.
 */
export const updateContactApi = async (
  id: string,
  input: ContactInputDto,
  expectedUpdatedAt?: string,
): Promise<ApiResponse<ContactDto> & { conflictCurrent?: ContactDto }> => {
  const body = expectedUpdatedAt ? { ...input, expected_updated_at: expectedUpdatedAt } : input;
  const res = await request<ContactDto>(`/contacts/${encodeURIComponent(id)}`, {
    method: 'PATCH', body: JSON.stringify(body),
  });
  if (!res.ok) {
    // The server includes the current record in data.current on 409 so
    // the UI can re-seed the edit form without an extra GET.
    const errData = (res as { data?: { code?: string; current?: ContactDto } }).data;
    if (errData?.code === 'conflict' && errData.current) {
      return { ...res, conflictCurrent: errData.current };
    }
  }
  return res;
};
export const deleteContactApi = async (id: string): Promise<ApiResponse<{ deleted: boolean }>> => {
  return request<{ deleted: boolean }>(`/contacts/${encodeURIComponent(id)}`, { method: 'DELETE' });
};


// Email/Teams watchers, visible health surface for the integrations'
// background polling. Returned shape mirrors WatcherStatus on the server.
export interface WatcherStatusDto {
  name: 'gmail' | 'outlook' | 'teams';
  running: boolean;
  enabled: boolean;
  connected: boolean;
  pollIntervalMs: number;
  lastPollAt: string | null;
  lastPollOk: boolean | null;
  lastPollError: string | null;
  consecutiveFailures: number;
  firstFailureAt: string | null;
  lastCheckedAt: string | null;
  totalPolls: number;
  totalNotifications: number;
  lastNotifiedAt: string | null;
  recentNotifications: Array<{ at: string; from: string; subject: string }>;
}

export interface WatchersResponse {
  gmail: WatcherStatusDto;
  outlook: WatcherStatusDto;
  teams: WatcherStatusDto;
}

export const getWatcherStatus = async (): Promise<ApiResponse<WatchersResponse>> => {
  return request<WatchersResponse>('/system/watchers');
};

export const getLogs = async (
  level?: string,
  component?: string,
  limit?: number,
): Promise<ApiResponse<LogsResponse>> => {
  const params = new URLSearchParams();
  if (level) params.set('level', level);
  if (component) params.set('component', component);
  if (limit) params.set('limit', String(limit));
  const query = params.toString();
  return request<LogsResponse>(`/system/logs${query ? `?${query}` : ''}`);
};

export const getUnattendedWork = async (): Promise<ApiResponse<{ turns: UnattendedTurn[] }>> =>
  request<{ turns: UnattendedTurn[] }>('/system/unattended');

export const getRecap = async (since: number): Promise<ApiResponse<{ words: string | null }>> =>
  request<{ words: string | null }>(`/system/recap?since=${since}`);

// ── Setup actions (password set during setup) ──


export const completeSetup = async (): Promise<ApiResponse<LoginResponse>> => {
  const result = await request<LoginResponse>('/setup/complete', {
    method: 'POST',
  });
  if (result.ok) {
    setToken(result.data.token);
  }
  return result;
};

// ── Platform Settings ──

export const getSetting = async (key: string): Promise<ApiResponse<{ key: string; value: string | null }>> => {
  return request<{ key: string; value: string | null }>(`/config/settings/${key}`);
};

// `base` is for the safe-sender lists: the exact saved text this edit was built on (null = nothing
// was saved). The server refuses the save if the stored list has moved since. `ownerChange` says the
// save adds, moves or removes the starred owner entry; the server refuses such a save without it.
export const setSetting = async (
  key: string, value: string, base?: string | null, opts?: { ownerChange?: boolean },
): Promise<ApiResponse<{ key: string; value: string }>> => {
  return request<{ key: string; value: string }>(`/config/settings/${key}`, {
    method: 'PUT',
    body: JSON.stringify(base === undefined ? { value } : { value, base, ...(opts?.ownerChange !== undefined ? { ownerChange: opts.ownerChange } : {}) }),
  });
};

export const getRaised = () => request<{ on: boolean; raised: Array<{ atMs: number; channel: string; topic: string | null; why: string | null; sent: boolean; tool: string | null; reply: string | null }>; looks: { count: number; inputTokens: number; outputTokens: number; costUsd: number } }>('/system/raised');


// ── Voice ──

export interface VoicePreset {
  id: string;
  name: string;
  language: string;
  gender: string;
  /** True when this preset was imported by the user (vs a Kokoro built-in). */
  custom?: boolean;
}

export interface CustomVoiceMeta {
  id: string;
  name: string;
  language: 'en-us' | 'en-gb';
  gender: 'Male' | 'Female';
  createdAt: string;
}

export interface VoiceModelInfo {
  kind: 'whisper' | 'kokoro';
  id: string;
  filename: string;
  bytes: number;
  installed: boolean;
  label?: string;
  approxBytes?: number | null;
}

export interface VoiceModelsResponse {
  whisper: VoiceModelInfo[];
  kokoro: VoiceModelInfo | null;
  // Moonshine (STT, transformers.js, no native deps). Optional in the type
  // so an older server build that hasn't shipped it still parses cleanly.
  moonshine?: VoiceModelInfo | null;
  defaultWhisper: string;
  // Canonical default STT engine key ('moonshine-base'). Optional
  // so an older server build that lacks the key still parses; the dashboard
  // falls back to defaultWhisper.
  defaultSttModel?: string;
  // True when the native whisper.cpp binary is on disk. The dashboard
  // greys out Whisper rows + the "switch to Whisper" button when this is
  // false (the binary is macOS Homebrew only today).
  whisperBinaryAvailable?: boolean;
  kokoroLoaded: boolean;
  totalDiskBytes: number;
  freeDiskMb: number;
  /** What the saved voice engines still need on disk, in install order; empty when voice is ready. */
  missing: VoiceMissingModel[];
}

export interface VoiceMissingModel {
  kind: 'whisper' | 'kokoro' | 'moonshine';
  id: string;
  label: string;
  approxBytes: number;
}

export const getVoicePresets = async (): Promise<ApiResponse<{ voices: VoicePreset[]; defaultVoice: string }>> => {
  return request('/voice/voices');
};

export const getVoiceModels = async (): Promise<ApiResponse<VoiceModelsResponse>> => {
  const res = await request<VoiceModelsResponse>('/voice/models');
  // A server mid-update may not send `missing` yet: read it as nothing missing.
  return res.ok ? { ok: true, data: { ...res.data, missing: res.data.missing ?? [] } } : res;
};

export const installVoiceModel = async (kind: 'whisper' | 'kokoro' | 'moonshine', id: string, signal?: AbortSignal): Promise<ApiResponse<{ kind: string; id: string }>> => {
  // The server returns 202 at once and streams progress over the `voice:model_download` WS frame
  // (a 1.5GB download held on one HTTP response hits Cloudflare's 524 cap); we poll until it is on disk.
  const kicked = await request<{ kind: string; id: string }>(`/voice/models/${kind}/${encodeURIComponent(id)}`, { method: 'POST' });
  if (!kicked.ok) return kicked;
  clearVoiceInstallFailure(kind, id);  // no clock: ends on the model landing, a reported failure, a lost-then-back connection, or the caller's signal
  let sawDown = false;
  while (!signal?.aborted) {
    await new Promise(r => setTimeout(r, 1500));
    if (signal?.aborted) break;
    const failed = takeVoiceInstallFailure(kind, id);
    if (failed !== undefined) return { ok: false, error: failed };
    const models = await request<VoiceModelsResponse>('/voice/models');
    if (!models.ok) { sawDown = true; continue; }  // the server is away: keep waiting
    const installed = kind === 'whisper'
      ? models.data.whisper.find(m => m.id === id)?.installed === true
      : kind === 'moonshine'
        ? models.data.moonshine?.installed === true
        : models.data.kokoro?.installed === true;
    if (installed) return { ok: true, data: { kind, id } };
    if (sawDown) return { ok: false, error: VOICE_INSTALL_RESTARTED };  // back up, no model: the download died with it
  }
  return { ok: false, error: 'This screen was closed, so it stopped following the download.' };
};

// The one installer for the setup screens: one model at a time, since two downloads at once fight over the
// model cache. The first refusal ends it.
export const installMissingVoiceModels = async (missing: VoiceMissingModel[], signal?: AbortSignal): Promise<ApiResponse<null>> => {
  for (const m of missing) {
    const res = await installVoiceModel(m.kind, m.id, signal);
    if (!res.ok) return res;
  }
  return { ok: true, data: null };
};

export const deleteVoiceModel = async (kind: 'whisper' | 'kokoro' | 'moonshine', id: string): Promise<ApiResponse<{ kind: string; id: string; deleted: boolean }>> => {
  return request(`/voice/models/${kind}/${encodeURIComponent(id)}`, { method: 'DELETE' });
};

/** Upload a Kokoro voicepack `.bin` and register it under the given id. */
export const importCustomVoice = async (
  args: { id: string; name: string; language: 'en-us' | 'en-gb'; gender: 'Male' | 'Female'; file: File },
): Promise<ApiResponse<CustomVoiceMeta>> => {
  const form = new FormData();
  form.append('id', args.id);
  form.append('name', args.name);
  form.append('language', args.language);
  form.append('gender', args.gender);
  form.append('file', args.file, args.file.name);
  return requestForm<CustomVoiceMeta>('/voice/custom-voices', form, { credentials: 'include' });
};

export const deleteCustomVoice = async (id: string): Promise<ApiResponse<{ id: string; deleted: boolean }>> => {
  return request(`/voice/custom-voices/${encodeURIComponent(id)}`, { method: 'DELETE' });
};

/** Fetch a synthesized preview clip as a Blob (audio/wav) for inline <audio> playback. */
export const fetchVoicePreview = async (voice: string, speed = 1, text?: string): Promise<Blob> => {
  const sent = await requestRaw('/voice/preview', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ voice, speed, text }),
  });
  if (!sent.ok) throw new Error(`preview failed: ${sent.error}`);
  const res = sent.response;
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`preview failed: ${res.status} ${body}`);
  }
  return res.blob();
};

// ── Hume cloud TTS ──

export interface HumeVoiceInfo {
  id: string;
  name: string;
  provider: 'HUME_AI' | 'CUSTOM_VOICE';
}

export const getHumeStatus = async (): Promise<ApiResponse<{ keySet: boolean }>> => {
  return request('/voice/hume/status');
};

export const setHumeKey = async (apiKey: string): Promise<ApiResponse<{ keySet: boolean }>> => {
  return request('/voice/hume/key', {
    method: 'POST',
    body: JSON.stringify({ apiKey }),
  });
};

export const clearHumeKey = async (): Promise<ApiResponse<{ keySet: boolean }>> => {
  return request('/voice/hume/key', { method: 'DELETE' });
};

export const listHumeVoices = async (): Promise<ApiResponse<{ voices: HumeVoiceInfo[] }>> => {
  return request('/voice/hume/voices');
};

/**
 * Fetch a preview for the Cloud engine. Distinct from `fetchVoicePreview`
 * because cloud previews carry extra fields (voice provider, delivery
 * description) and route to Hume on the server.
 */
export const fetchCloudVoicePreview = async (args: {
  voice: string;
  voiceProvider: 'HUME_AI' | 'CUSTOM_VOICE';
  description?: string;
  speed?: number;
  text?: string;
}): Promise<Blob> => {
  const sent = await requestRaw('/voice/preview', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      engine: 'cloud',
      voice: args.voice,
      voiceProvider: args.voiceProvider,
      description: args.description,
      speed: args.speed ?? 1,
      text: args.text,
    }),
  });
  if (!sent.ok) throw new Error(`cloud preview failed: ${sent.error}`);
  const res = sent.response;
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`cloud preview failed: ${res.status} ${body}`);
  }
  return res.blob();
};

// ── Memory ──

export const getMemoryDag = async (
  agentId: string,
  depths?: number[],
): Promise<ApiResponse<DagApiResponse>> => {
  const params = new URLSearchParams();
  if (depths) {
    depths.forEach((d) => params.append('depth', String(d)));
  }
  const query = params.toString();
  return request<DagApiResponse>(`/memory/${agentId}/dag${query ? `?${query}` : ''}`);
};

export const getSummaryDetail = async (
  agentId: string,
  summaryId: string,
): Promise<ApiResponse<SummaryDetailResponse>> => {
  return request<SummaryDetailResponse>(`/memory/${agentId}/summary/${summaryId}`);
};

export const deleteSummary = async (
  agentId: string,
  summaryId: string,
): Promise<ApiResponse<void>> => {
  return request<void>(`/memory/${agentId}/summary/${summaryId}`, {
    method: 'DELETE',
  });
};

export const updateSummary = async (
  agentId: string,
  summaryId: string,
  content: string,
): Promise<ApiResponse<SummaryDetailResponse>> => {
  return request<SummaryDetailResponse>(`/memory/${agentId}/summary/${summaryId}`, {
    method: 'PUT',
    body: JSON.stringify({ content }),
  });
};

export const searchMemory = async (
  agentId: string,
  query: string,
  scope?: 'messages' | 'summaries' | 'both',
  limit?: number,
): Promise<ApiResponse<SearchResultsResponse>> => {
  const params = new URLSearchParams();
  params.set('q', query);
  if (scope) params.set('scope', scope);
  if (limit) params.set('limit', String(limit));
  return request<SearchResultsResponse>(`/memory/${agentId}/search?${params.toString()}`);
};

export const getBriefing = async (
  agentId: string,
): Promise<ApiResponse<BriefingResponse | null>> => {   // null = a successful "none yet"
  return request<BriefingResponse | null>(`/memory/${agentId}/briefing`);
};

export const updateBriefing = async (
  agentId: string,
  content: string,
  baseId?: string,   // the briefing this edit was built on; the server refuses it if a newer one exists
): Promise<ApiResponse<void>> => {
  return request<void>(`/memory/${agentId}/briefing`, {
    method: 'PUT',
    body: JSON.stringify(baseId === undefined ? { content } : { content, baseId }),
  });
};

export const regenerateBriefing = async (
  agentId: string,
): Promise<ApiResponse<BriefingResponse>> => {
  return request<BriefingResponse>(`/memory/${agentId}/briefing/regenerate`, {
    method: 'POST',
  });
};

export const triggerCompaction = async (
  agentId: string,
): Promise<ApiResponse<CompactionResponse>> => {
  return request<CompactionResponse>(`/memory/${agentId}/compact`, {
    method: 'POST',
  });
};

// ── Tracker ──

export const getProjects = async (): Promise<ApiResponse<ProjectsListResponse>> => {
  return request<ProjectsListResponse>('/tracker/projects');
};

export const getProject = async (id: string): Promise<ApiResponse<ProjectDetail>> => {
  return request<ProjectDetail>(`/tracker/projects/${encodeURIComponent(id)}`);
};


export const createProject = async (data: CreateProjectRequest): Promise<ApiResponse<CreateProjectResponse>> => {
  return request<CreateProjectResponse>('/tracker/projects', {
    method: 'POST',
    body: JSON.stringify(data),
  });
};

/** Re-review 2 (S4): the finished tasks come a page at a time. `closedBefore` + `closedBeforeId` (the
 *  oldest finished task held) asks for the page before; the answer's `closedHasOlder` says one exists. */
export const getTasks = async (filter?: {
  status?: string;
  assignedTo?: string;
  priority?: string;
  projectId?: string;
  closedBefore?: string;
  closedBeforeId?: string;
}): Promise<ApiResponse<TasksListResponse> & { closedHasOlder?: boolean }> => {
  const params = new URLSearchParams();
  if (filter?.status) params.set('status', filter.status);
  if (filter?.assignedTo) params.set('assignedTo', filter.assignedTo);
  if (filter?.priority) params.set('priority', filter.priority);
  if (filter?.projectId) params.set('projectId', filter.projectId);
  if (filter?.closedBefore && filter?.closedBeforeId) {
    params.set('closedBefore', filter.closedBefore);
    params.set('closedBeforeId', filter.closedBeforeId);
  }
  const query = params.toString();
  return request<TasksListResponse>(`/tracker/tasks${query ? `?${query}` : ''}`);
};

export const getTrackerTask = (id: string): Promise<ApiResponse<TaskDetailResponse>> => request<TaskDetailResponse>(`/tracker/tasks/${id}`);


// One structured audit-log entry of a task.
export interface TaskLogEntry {
  id: string;
  taskId: string;
  fromEntity: string;
  entryKind: string;
  fromStatus: string | null;
  toStatus: string | null;
  reason: string | null;
  actionTaken: string | null;
  note: string | null;
  evidenceJson: string | null;
  createdAt: string;
}

export const getTaskLog = async (
  id: string,
  opts?: { limit?: number; kinds?: string[] },
): Promise<ApiResponse<TaskLogEntry[]>> => {
  const params = new URLSearchParams();
  if (opts?.limit) params.set('limit', String(opts.limit));
  if (opts?.kinds && opts.kinds.length > 0) params.set('kinds', opts.kinds.join(','));
  const q = params.toString();
  return request<TaskLogEntry[]>(`/tracker/tasks/${id}/log${q ? `?${q}` : ''}`);
};

export const addTaskObservation = async (
  id: string,
  note: string,
): Promise<ApiResponse<{ entryId: string }>> => {
  return request<{ entryId: string }>(`/tracker/tasks/${id}/observation`, {
    method: 'POST',
    body: JSON.stringify({ note }),
  });
};

// The owner's decision on a task: approve or send back a hand-in, or close or cancel it himself.
export const decideTask = async (
  id: string,
  verdict: 'approve' | 'send_back' | 'owner_done' | 'cancel',
  reason: string,
): Promise<ApiResponse<{ to: string; text: string }>> => {
  return request<{ to: string; text: string }>(`/tracker/tasks/${id}/decision`, {
    method: 'POST',
    body: JSON.stringify({ verdict, reason }),
  });
};

export const createTask = async (data: CreateTaskRequest): Promise<ApiResponse<{ taskId: string }>> => {
  return request<{ taskId: string }>('/tracker/tasks', {
    method: 'POST',
    body: JSON.stringify(data),
  });
};

export const deleteProject = async (id: string, anyway = false): Promise<ApiResponse<void>> => {
  return request<void>(`/tracker/projects/${id}${anyway ? '?anyway=1' : ''}`, { method: 'DELETE' });
};

export const closeProject = async (
  id: string,
  body: { status: 'complete' | 'cancelled'; reason: string },
): Promise<ApiResponse<{ projectId: string; tasksClosed: number; alreadyClosed: number }>> => {
  return request<{ projectId: string; tasksClosed: number; alreadyClosed: number }>(
    `/tracker/projects/${id}/close`,
    { method: 'POST', body: JSON.stringify(body) },
  );
};

export const deleteTask = async (id: string): Promise<ApiResponse<void>> => {
  return request<void>(`/tracker/tasks/${id}`, { method: 'DELETE' });
};

export const updateTask = async (id: string, updates: UpdateTaskRequest): Promise<ApiResponse<TaskDetailResponse>> => {
  return request<TaskDetailResponse>(`/tracker/tasks/${id}`, {
    method: 'PUT',
    body: JSON.stringify(updates),
  });
};

export const runTaskNow = async (id: string): Promise<ApiResponse<TaskDetailResponse>> => request<TaskDetailResponse>(`/tracker/tasks/${id}/run-now`, { method: 'POST' });

// ── Agents (expanded) ──

export const createAgent = async (data: CreateAgentRequest): Promise<ApiResponse<AgentDetailResponse>> => {
  return request<AgentDetailResponse>('/agents', {
    method: 'POST',
    body: JSON.stringify(data),
  });
};

export const terminateAgent = async (id: string): Promise<ApiResponse<void>> => {
  return request<void>(`/agents/${id}`, {
    method: 'DELETE',
  });
};

export const stopAgent = async (id: string): Promise<ApiResponse<{ said: string }>> => {
  return request<{ said: string }>(`/agents/${id}/stop`, {
    method: 'POST',
  });
};

export const getAgentSystemPrompt = async (id: string): Promise<ApiResponse<{ content: string }>> => {
  return request<{ content: string }>(`/agents/${id}/system-prompt`);
};

// The Access panel's catalog: the tool groups it draws
// checkboxes for, the four presets, and which tool group each channel's send
// tool lives in (so the panel can say when a channel grant would be inert).
// Served from the server's own index; a copy in the dashboard would be a second
// truth that drifts the first time a tool is re-filed.
export interface AccessCatalog {
  categories: Array<{ label: string; tools: number }>;
  presets: Array<{ id: string; label: string; description: string; grants: AccessGrants }>;
  channelGroups: Record<string, string[]>;
  /** The published techniques the grant section draws from. */
  techniques: Array<{ id: string; name: string }>;
}

export const getAccessCatalog = async (): Promise<ApiResponse<AccessCatalog>> => {
  return request<AccessCatalog>('/access/catalog');
};

export type TryAction = 'read' | 'write' | 'run' | 'web';
export type TryAnswer = { outcome: 'runs' | 'refused' | 'held'; reason: string | null };
/** What the engine would do with one action of this agent, by its saved settings. Nothing runs. */
export const tryAgentCall = (agentId: string, action: TryAction, target: string): Promise<ApiResponse<TryAnswer>> =>
  request<TryAnswer>(`/access/try/${agentId}`, { method: 'POST', body: JSON.stringify({ action, target }) });

export const updateAgentConfig = async (
  id: string,
  updates: { modelId?: string; systemPrompt?: string; systemPromptBase?: string; basePermissions?: Record<string, unknown>; baseToolsPolicy?: { allow: string[]; deny: string[] }; permissions?: Record<string, unknown>; toolsPolicy?: { allow: string[]; deny: string[] }; dreamerIgnore?: boolean; silentWindowMinutes?: number | null; config?: Record<string, unknown>; grants?: Record<string, unknown> },
): Promise<ApiResponse<AgentDetailResponse>> => {
  return request<AgentDetailResponse>(`/agents/${id}`, {
    method: 'PUT',
    body: JSON.stringify(updates),
  });
};

export const archiveOldAgents = async (): Promise<ApiResponse<{ archived: number }>> => {
  return request<{ archived: number }>('/agents/archive', {
    method: 'POST',
  });
};

export const purgeAgent = async (id: string): Promise<ApiResponse<void>> => {
  return request<void>(`/agents/${id}/purge`, {
    method: 'POST',
  });
};


// ── Router ──

export const getRouterConfig = async (): Promise<ApiResponse<{
  tiers: Array<{
    id: string;
    name: string;
    description: string;
    models: Array<{ modelId: string; modelName: string; priority: number }>;
  }>;
  dimensions: Array<{ id: string; name: string; weight: number; isEnabled: boolean }>;
  /** The one window every automatic pick runs at; null with no model on light/standard/heavy. */
  window: { tokens: number; floorTokens: number; floorModelName: string; minTokens: number; minAgentName: string | null; unmeasuredAgentNames: string[] } | null;
}>> => {
  return request('/router/config');
};

export const updateTierModels = async (
  tierId: string,
  models: Array<{ modelId: string; priority: number }>,
): Promise<ApiResponse<void>> => {
  return request<void>(`/router/tiers/${tierId}/models`, {
    method: 'PUT',
    body: JSON.stringify({ models }),
  });
};

export const updateDimension = async (
  dimensionId: string,
  updates: { weight?: number; isEnabled?: boolean },
): Promise<ApiResponse<void>> => {
  return request<void>(`/router/dimensions/${dimensionId}`, {
    method: 'PUT',
    body: JSON.stringify(updates),
  });
};

export const testRouter = async (
  prompt: string,
): Promise<ApiResponse<{
  scores: Array<{ dimension: string; score: number; weight: number; weighted: number }>;
  rawScore: number;
  confidence: number;
  tier: string;
  method?: string;
  selectedModel: string;
}>> => {
  return request('/router/test', {
    method: 'POST',
    body: JSON.stringify({ prompt }),
  });
};

export const getRouterStats = async (
  period: string,
): Promise<ApiResponse<{
  totalDecisions: number;
  fallbackCount: number;
  fallbackRate: number;
  byTier: Array<{ tierId: string; count: number; avgLatencyMs: number; avgRawScore: number }>;
  byModel: Array<{ modelId: string; count: number }>;
  byMethod: Array<{ method: string; count: number }>;
  autoRouterEnabled: boolean;
}>> => {
  return request(`/router/stats?period=${encodeURIComponent(period)}`);
};

// ── Screen Share ──

export interface ScreenShareStatus {
  enabled: boolean;
  managedByDojo: boolean;
  running: boolean;
  restartStrands: boolean | null;
}

export interface ScreenShareActionResult {
  state: 'ready' | 'error';
  status: ScreenShareStatus;
  error?: string;
}

export const getScreenShareStatus = () =>
  request<ScreenShareStatus>('/screen-share/status');

export const enableScreenShare = () =>
  request<ScreenShareActionResult>('/screen-share/enable', { method: 'POST' });

export const disableScreenShare = () =>
  request<{ success: boolean; status: ScreenShareStatus; error?: string }>(
    '/screen-share/disable', { method: 'POST' },
  );

// Saved VNC password (opt-in auto-fill). The dojo stores it encrypted only if
// the user checks "Save password" and the connection succeeds.
export const getSavedVncPassword = () =>
  request<{ password: string | null }>('/screen-share/vnc-password');

export const saveVncPassword = (password: string) =>
  request<{ saved: boolean }>('/screen-share/vnc-password', {
    method: 'POST',
    body: JSON.stringify({ password }),
  });

export const forgetVncPassword = () =>
  request<{ saved: boolean }>('/screen-share/vnc-password', { method: 'DELETE' });


// ── Canvas (right dock) ──
// The canvas is persisted server-side PER AGENT so it survives a refresh / server
// restart and follows the user across devices. Both calls carry the viewed
// agentId: getCanvas restores that agent's slot on mount / agent switch;
// setCanvasStatus records a collapse (close → edge handle) or a re-open of it.
export interface CanvasPersisted {
  state: {
    kind: 'canvas' | 'iframe' | 'screenshot';
    html?: string;
    url?: string;
    path?: string;
    title?: string;
    sourceUrl?: string;
  };
  status: 'open' | 'collapsed';
}
export const getCanvas = (agentId: string) =>
  request<CanvasPersisted | null>(`/canvas?agentId=${encodeURIComponent(agentId)}`);
export const setCanvasStatus = (agentId: string, status: 'open' | 'collapsed') =>
  request<CanvasPersisted | null>('/canvas/status', {
    method: 'POST',
    body: JSON.stringify({ agentId, status }),
  });


// ── Costs ──

export const getCostSummary = async (
  period: string,
): Promise<ApiResponse<{
  totalSpend: number;
  dailyAvg: number;
  byModel: Array<{ modelId: string; modelName: string; spend: number }>;
  byAgent: Array<{ agentId: string; agentName: string; spend: number }>;
  byTier: Array<{ tier: string; count: number; percentage: number }>;
}>> => {
  return request(`/costs/summary?period=${encodeURIComponent(period)}`);
};


export const getBudgets = async (): Promise<ApiResponse<{
  global: { limitUsd: number; spentUsd: number } | null;
  agents: Array<{
    agentId: string;
    agentName: string;
    limitUsd: number;
    period: string;
    spentUsd: number;
  }>;
}>> => {
  return request('/costs/budget');
};

export const setGlobalBudget = async (limitUsd: number | null): Promise<ApiResponse<void>> => {
  return request<void>('/costs/budget/global', {
    method: 'PUT',
    body: JSON.stringify({ limitUsd }),
  });
};

export const setAgentBudget = async (
  agentId: string,
  limitUsd: number | null,
  period: string,
): Promise<ApiResponse<void>> => {
  return request<void>(`/costs/budget/agent/${agentId}`, {
    method: 'PUT',
    body: JSON.stringify({ limitUsd, period }),
  });
};

// ── Services ──

// Both shapes below are the WIRE's, field for field; a conformance test compares
// each against the payload its route actually returns. The iMessage route also
// serves `approvedSenders`/`safeSenders`/`lastSeenRowId`, which no page reads: a
// declared SUBSET is honest; a declared field that does not exist is not.
export const getWatchdogStatus = async (): Promise<ApiResponse<{
  running: boolean;
  lastHeartbeat: string | null;
  lastAlert: { message: string; at: string } | null;
}>> => {
  return request('/system/watchdog');
};

export const getIMBridgeStatus = async (): Promise<ApiResponse<{
  running: boolean;
  enabled: boolean;
  connected: boolean;
  ownerAddress: string | null;
}>> => {
  return request('/system/imessage');
};

export const sendTestIMessage = async (recipient: string, message: string): Promise<ApiResponse<void>> => {
  return request<void>('/system/imessage/test', {
    method: 'POST',
    body: JSON.stringify({ recipient, message }),
  });
};

export const getProviderHealth = async (): Promise<ApiResponse<{
  providers: Array<{
    id: string;
    name: string;
    healthy: boolean;
    lastSuccess: string | null;
    errorCount: number;
  }>;
}>> => {
  return request('/system/providers/health');
};

export interface OllamaLockData {
  maxConcurrentModels: number;
  slots: Array<{ providerId: string; modelName: string; activeRequests: number }>;
  queuedRequests: number;
  queuedModels: Array<{ providerId: string; modelName: string }>;
  // Requests for the identical model serialized behind each other; distinct from queuedRequests (one slot, other models).
  sameModelWaiters: number;
  sameModelWaitingModels: Array<{ providerId: string; modelName: string; count: number }>;
}

export interface ResourceData {
  memory: { used: number; total: number; free: number; percentage: number };
  cpu: { usage: number; loadAvg: number[] };
  ollama: { running: boolean; models: string[] } | null;
  ollamaLock: OllamaLockData;
}

export const getResources = async (): Promise<ApiResponse<ResourceData>> => request('/system/resources');

// ── Search Config ──

export const getSearchConfig = async (): Promise<ApiResponse<{ provider: string; hasKey: boolean }>> => {
  return request<{ provider: string; hasKey: boolean }>('/config/search');
};

export const setSearchConfig = async (
  provider: string,
  apiKey: string,
): Promise<ApiResponse<{ provider: string; hasKey: boolean }>> => {
  return request<{ provider: string; hasKey: boolean }>('/config/search', {
    method: 'PUT',
    body: JSON.stringify({ provider, apiKey }),
  });
};

export const validateSearchKey = async (
  provider: string,
  apiKey: string,
): Promise<ApiResponse<{ valid: boolean }>> => {
  return request<{ valid: boolean }>('/config/search/validate', {
    method: 'POST',
    body: JSON.stringify({ provider, apiKey }),
  });
};

// ── Router (available models) ──

export const getAvailableRouterModels = async (): Promise<ApiResponse<Array<{
  id: string;
  name: string;
  api_model_id: string;
  provider_name: string;
  provider_type: string;
  notForAgents?: string | null;
}>>> => {
  return request('/router/available-models');
};

// ── Vector Search ──

export interface VectorSearchResult {
  sourceType: string;
  sourceId: string;
  preview: string;
  similarity: number;
  agentId: string | null;
}

export const vectorSearchMemory = async (
  query: string,
  agentId?: string,
  limit?: number,
): Promise<ApiResponse<VectorSearchResult[]>> => {
  const params = new URLSearchParams();
  params.set('q', query);
  if (agentId) params.set('agent_id', agentId);
  if (limit) params.set('limit', String(limit));
  return request<VectorSearchResult[]>(`/memory/vector-search?${params.toString()}`);
};

// ── Embedding Status ──

export const getEmbeddingStatus = async (): Promise<ApiResponse<{
  total: number;
  embedded: number;
  pending: number;
  backfillRunning: boolean;
  config: { provider: string; model: string; dimensions: number };
}>> => {
  return request('/memory/embeddings/status');
};

// ── Groups ──

export interface AgentGroup {
  id: string;
  name: string;
  description: string | null;
  createdBy: string;
  color: string;
  memberCount: number;
  dreamerIgnore?: boolean;
  createdAt: string;
}

export const getGroups = async (): Promise<ApiResponse<AgentGroup[]>> => {
  return request<AgentGroup[]>('/groups');
};

export const createGroupApi = async (name: string, description: string, color?: string): Promise<ApiResponse<AgentGroup>> => {
  return request<AgentGroup>('/groups', {
    method: 'POST',
    body: JSON.stringify({ name, description, color }),
  });
};

export const deleteGroupApi = async (id: string): Promise<ApiResponse<void>> => {
  return request<void>(`/groups/${id}`, { method: 'DELETE' });
};

export const updateGroupApi = async (id: string, updates: { name?: string; description?: string; color?: string; dreamerIgnore?: boolean }): Promise<ApiResponse<unknown>> => {
  return request(`/groups/${id}`, { method: 'PUT', body: JSON.stringify(updates) });
};

export const assignAgentToGroupApi = async (agentId: string, groupId: string | null): Promise<ApiResponse<void>> => {
  return request<void>(`/groups/agents/${agentId}/group`, {
    method: 'PUT',
    body: JSON.stringify({ group_id: groupId }),
  });
};

// ── Task Runs ──

export interface TaskRun {
  id: string;
  taskId: string;
  runNumber: number;
  scheduledFor: string;
  startedAt: string | null;
  completedAt: string | null;
  status: string; statusLabel?: string | null;   // the owner-facing words when the status alone would mislead
  assignedTo: string | null;
  agentName: string | null;
  resultSummary: string | null;
  error: string | null;
  costUsd: number | null;
  unpriced: boolean;
}

export const getTaskRuns = async (taskId: string): Promise<ApiResponse<TaskRun[]>> => {
  return request<TaskRun[]>(`/tasks/${taskId}/runs`);
};

// ── Ollama Lock Status (per-provider) ──

export interface OllamaLockWarning {
  providerId: string;
  providerName: string;
  count: number;
  maxConcurrentModels: number;
  models: string[];
}

export interface OllamaProviderActiveModels {
  providerId: string;
  providerName: string;
  count: number;
  models: string[];
}

export interface OllamaLockStatus {
  maxConcurrentModels: number;
  slots: Array<{ providerId: string; modelName: string; activeRequests: number }>;
  queuedRequests: number;
  queuedModels: Array<{ providerId: string; modelName: string }>;
  activeAgentModelsByProvider: OllamaProviderActiveModels[];
  warnings: OllamaLockWarning[];
}

export const getOllamaLockStatus = async (): Promise<ApiResponse<OllamaLockStatus>> => {
  return request<OllamaLockStatus>('/system/ollama/lock');
};

// ── Vault ──

export interface VaultEntry {
  id: string;
  agentId: string;
  agentName: string | null;
  type: string;
  content: string;
  context: string | null;
  confidence: number;
  isPermanent: boolean;
  tags: string[];
  isPinned: boolean;
  isObsolete: boolean;
  supersededBy: string | null;
  retrievalCount: number;
  lastRetrievedAt: string | null;
  sourceConversationId: string | null;
  source: string;
  // Compact JSON citation of the fact's original source, or null. Shape:
  // { "kind": "url"|"file", "ref": "<url-or-path>", "page": 3, "section": "..." }
  citation: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface VaultStats {
  totalEntries: number;
  byType: Record<string, number>;
  permanentCount: number;
  pinnedCount: number;
  avgConfidence: number;
  retrievedToday: number;
  unprocessedArchives: number;
  lastDreamAt: string | null;
}

export interface DreamReport {
  id: string;
  archivesProcessed: number;
  memoriesExtracted: number;
  techniquesFound: number;
  duplicatesMerged: number;
  contradictionsResolved: number;
  entriesPruned: number;
  entriesConsolidated: number;
  totalEntries: number;
  pinnedCount: number;
  permanentCount: number;
  reportText: string | null;
  modelId: string | null;
  durationMs: number | null;
  createdAt: string;
}

export interface DreamingConfig {
  modelId: string | null;
  dreamTime: string;
}

export const getVaultEntries = async (params?: {
  type?: string;
  agent?: string;
  tag?: string;
  pinned?: boolean;
  permanent?: boolean;
  hidden?: boolean;
  notFromOwner?: boolean;
  search?: string;
  limit?: number;
}): Promise<ApiResponse<VaultEntry[]>> => {
  const q = new URLSearchParams();
  if (params?.type) q.set('type', params.type);
  if (params?.agent) q.set('agent', params.agent);
  if (params?.tag) q.set('tag', params.tag);
  if (params?.pinned) q.set('pinned', 'true');
  if (params?.permanent) q.set('permanent', 'true');
  if (params?.hidden) q.set('hidden', '1');
  if (params?.notFromOwner) q.set('notFromOwner', '1');
  if (params?.search) q.set('search', params.search);
  if (params?.limit) q.set('limit', String(params.limit));
  return request<VaultEntry[]>(`/vault/entries?${q.toString()}`);
};


export const updateVaultEntry = async (id: string, body: {
  content?: string;
  tags?: string[];
  pin?: boolean;
  permanent?: boolean;
  confidence?: number;
  keep?: boolean;
}): Promise<ApiResponse<VaultEntry>> => {
  return request<VaultEntry>(`/vault/entries/${id}`, {
    method: 'PUT',
    body: JSON.stringify(body),
  });
};

export const markVaultEntryObsolete = async (id: string, reason: string): Promise<ApiResponse<void>> => {
  return request<void>(`/vault/entries/${id}/obsolete`, {
    method: 'POST',
    body: JSON.stringify({ reason }),
  });
};

export const restoreVaultEntry = async (id: string): Promise<ApiResponse<VaultEntry>> => {
  return request<VaultEntry>(`/vault/entries/${id}/restore`, { method: 'POST' });
};

export const deleteVaultEntry = async (id: string): Promise<ApiResponse<void>> => {
  return request<void>(`/vault/entries/${id}`, { method: 'DELETE' });
};

export const getVaultStats = async (): Promise<ApiResponse<VaultStats>> => {
  return request<VaultStats>('/vault/stats');
};

// Memories brought in from another assistant. The engine reads the pasted notes
// into fact lines; the dashboard only shows them and sends back the ticked ones.
export const readImportedFacts = async (text: string): Promise<ApiResponse<{ facts: ImportedFact[] }>> => {
  return request<{ facts: ImportedFact[] }>('/vault/import/read', {
    method: 'POST',
    body: JSON.stringify({ text }),
  });
};

export const saveImportedFacts = async (facts: ImportedFact[]): Promise<ApiResponse<{ saved: number; skipped: number; known: number }>> => {
  return request<{ saved: number; skipped: number; known: number }>('/vault/import/save', {
    method: 'POST',
    body: JSON.stringify({ facts }),
  });
};

export const bulkDiscardArchives = async (filter: {
  agentId?: string;
  olderThanDays?: number;
  all?: boolean;
}): Promise<ApiResponse<{ deleted: number }>> => {
  return request<{ deleted: number }>('/vault/conversations/discard', {
    method: 'POST',
    body: JSON.stringify(filter),
  });
};

export const triggerDream = async (): Promise<ApiResponse<{ dreamerId: string | null; message: string }>> => {
  return request<{ dreamerId: string | null; message: string }>('/vault/dream', { method: 'POST' });
};

export const getDreamHistory = async (limit = 10): Promise<ApiResponse<DreamReport[]>> => {
  return request<DreamReport[]>(`/vault/dream/history?limit=${limit}`);
};

export const getLatestDream = async (): Promise<ApiResponse<DreamReport | null>> => {
  return request<DreamReport | null>('/vault/dream/latest');
};

export const getDreamingConfig = async (): Promise<ApiResponse<DreamingConfig>> => {
  return request<DreamingConfig>('/vault/dream/config');
};

export const updateDreamingConfig = async (config: Partial<DreamingConfig>): Promise<ApiResponse<DreamingConfig>> => {
  return request<DreamingConfig>('/vault/dream/config', {
    method: 'PUT',
    body: JSON.stringify(config),
  });
};

// ── Updates ──

export type UpdateChannel = 'stable' | 'preflight';

/**
 * The update's disk-space pre-flight, measured server-side at check
 * time. Rides the check result so the tab can warn BEFORE the owner commits, with no second
 * round-trip. `measured: false` means the volume could not be read, which is reported and
 * never treated as a refusal.
 */
export interface UpdateDiskNeed {
  ok: boolean;
  measured: boolean;
  freeBytes: number | null;
  dbBytes: number;
  backupNeedBytes: number;
  artifactBytes: number;
  platformBytes: number;
  totalNeedBytes: number;
  shortfallBytes: number;
}

export interface UpdateCheckResult {
  currentVersion: string;
  latestVersion: string | null;
  latestTag?: string;
  releaseName?: string;
  publishedAt?: string;
  releaseNotes?: string | null;
  updateAvailable: boolean;
  downloadUrl?: string | null;
  downloadSize?: number | null;
  channel?: UpdateChannel;
  disk?: UpdateDiskNeed;
  error?: string;
}

export const checkForUpdates = async (): Promise<ApiResponse<UpdateCheckResult>> => {
  return request<UpdateCheckResult>('/update/check');
};

export const getUpdateChannel = async (): Promise<ApiResponse<{ channel: UpdateChannel }>> => {
  return request<{ channel: UpdateChannel }>('/update/channel');
};

export const setUpdateChannel = async (channel: UpdateChannel): Promise<ApiResponse<{ channel: UpdateChannel; check: UpdateCheckResult }>> => {
  return request<{ channel: UpdateChannel; check: UpdateCheckResult }>('/update/channel', {
    method: 'POST',
    body: JSON.stringify({ channel }),
  });
};

export interface UpdateEpisode { phase: string; targetVersion: string | null; previousVersion: string | null; failedReason: string | null }
/** What an install is waiting for before it takes effect: who is mid-turn, and since when. */
export interface UpdateWait { target: string; since: string; waitingFor: string[] }
type VersionInfo = { version: string; episode: UpdateEpisode | null; waiting?: UpdateWait | null; waitFailed?: { target: string; message: string } | null };
export const getVersion = async (): Promise<ApiResponse<VersionInfo>> => request<VersionInfo>('/update/version');

/**
 * What happened to the DATA backup on the last update that changed the database.
 * Not the same thing as `/update/backups`, which lists copies of the app, putting an
 * old app back does not undo a database change; only this snapshot does.
 */
export interface MigrationBackupOutcome {
  status: 'written' | 'skipped-low-disk' | 'failed' | 'not-applicable';
  at: string;
  overridden: boolean;
  pendingMigrations: number;
  path?: string;
  bytes?: number;
  durationMs?: number;
  freeBytes?: number;
  dbBytes?: number;
  neededBytes?: number;
  error?: string;
  reason?: string;
}

export const getDbBackupStatus = async (): Promise<ApiResponse<{ backup: MigrationBackupOutcome | null }>> => {
  return request<{ backup: MigrationBackupOutcome | null }>('/update/db-backup');
};

export const applyUpdate = async (): Promise<ApiResponse<{ message: string; previousVersion: string; newVersion: string; backupDir: string; waiting?: string[] }>> => {
  return request<{ message: string; previousVersion: string; newVersion: string; backupDir: string; waiting?: string[] }>('/update/apply', {
    method: 'POST',
  });
};

/** Ends the wait before an update installs, the owner's way out of it. */
export const updateNow = async () => request<{ started: boolean }>('/update/now', { method: 'POST' });

export interface ReleaseInfo {
  version: string;
  tag: string;
  name: string;
  publishedAt: string;
  notes: string | null;
  downloadUrl: string | null;
  downloadSize: number | null;
  isCurrent: boolean;
}

export const listReleases = async (): Promise<ApiResponse<{ currentVersion: string; releases: ReleaseInfo[] }>> => {
  return request<{ currentVersion: string; releases: ReleaseInfo[] }>('/update/releases');
};

export const rollbackToVersion = async (tag: string): Promise<ApiResponse<{ message: string; previousVersion: string; newVersion: string; backupDir: string }>> => {
  return request<{ message: string; previousVersion: string; newVersion: string; backupDir: string }>('/update/rollback', {
    method: 'POST',
    body: JSON.stringify({ tag }),
  });
};

// ── Healer ──

export interface HealerConfig {
  modelId: string | null;
  healerTime: string;
  healerMode: 'active' | 'monitor';
  // Provider-isolation surface: true when the Healer and the
  // primary agent are on the same provider, which defeats the cross-
  // provider safety net (if that provider goes down both go down).
  providerSharedWithPrimary?: boolean;
  primaryProviderName?: string | null;
  healerProviderName?: string | null;
}

export interface HealerProposal {
  id: string;
  diagnostic_id: string | null;
  category: string;
  severity: string;
  title: string;
  description: string;
  proposed_fix: string;
  fix_action: string | null;
  confidence: number | null;
  status: string;
  user_note: string | null;
  result_summary: string | null;
  agent_id: string | null;
  created_at: string;
  resolved_at: string | null;
  // Set when the Healer calls healer_mark_applied AFTER an
  // approved proposal has been carried out. Distinguishes "approved
  // (waiting for Healer to execute)" from "applied (done)".
  applied_at?: string | null;
  // JSON-encoded array of evidence bullets the healer cited when
  // proposing the fix. Required for new proposals; null for legacy rows.
  evidence_json?: string | null;
  // Diagnostic code the proposal traces back to (e.g. AGENT_PAUSED),
  // captured for the stale-proposal sweep. Null for legacy rows.
  diagnostic_code?: string | null;
  // D-B step 3: engine-derived urgency + delivery surface, stamped at file time
  // (approval-routing.ts). Empty/NULL on legacy rows.
  urgency?: 'routine' | 'urgent' | null;
  surface?: 'vitals' | 'imessage' | null;
}

export interface HealerAction {
  id: string;
  diagnostic_id: string | null;
  category: string;
  description: string;
  agent_id: string | null;
  action_taken: string;
  result: string | null;
  created_at: string;
}

export interface HealerDiagnostic {
  id: string;
  report: string;
  critical_count: number;
  warning_count: number;
  info_count: number;
  created_at: string;
}

export const getHealerConfig = async (): Promise<ApiResponse<HealerConfig>> => {
  return request<HealerConfig>('/healer/config');
};

export const updateHealerConfig = async (config: Partial<HealerConfig>): Promise<ApiResponse<HealerConfig>> => {
  return request<HealerConfig>('/healer/config', {
    method: 'POST',
    body: JSON.stringify(config),
  });
};

export const getHealerProposals = async (): Promise<ApiResponse<HealerProposal[]>> => {
  return request<HealerProposal[]>('/healer/proposals');
};

export const resolveHealerProposal = async (id: string, action: 'approve' | 'deny', note?: string): Promise<ApiResponse<{ status: string }>> => {
  return request<{ status: string }>(`/healer/proposals/${id}`, {
    method: 'POST',
    body: JSON.stringify({ action, note }),
  });
};

export const getHealerActions = async (): Promise<ApiResponse<HealerAction[]>> => {
  return request<HealerAction[]>('/healer/actions');
};

export const getHealerDiagnostic = async (): Promise<ApiResponse<HealerDiagnostic | null>> => {
  return request<HealerDiagnostic | null>('/healer/diagnostics');
};

export const triggerHealerRun = async (): Promise<ApiResponse<{ diagnosticId: string; autoFixCount: number; llmTriggered: boolean }>> => {
  return request<{ diagnosticId: string; autoFixCount: number; llmTriggered: boolean }>('/healer/run', { method: 'POST' });
};

export const sendHealerReport = async (): Promise<ApiResponse<{ message: string }>> => {
  return request<{ message: string }>('/healer/report/send', { method: 'POST' });
};

// ── Twilio ──

export interface TwilioNumberDto {
  number: string;
  label: string | null;
  isDefault: boolean;
  smsEnabled: boolean;
  voiceEnabled: boolean;
}

export interface TwilioConfigDto {
  configured: boolean;
  enabled: boolean;
  smsEnabled: boolean;
  voiceEnabled: boolean;
  accountSid: string | null;
  defaultFromNumber: string | null;
  voiceMaxMinutesPerCall: number;
  voiceUnknownCallerAction: 'reject' | 'voicemail' | 'agent';
  voiceVoicemailGreeting: string;
  numbers: TwilioNumberDto[];
  webhooks: { sms: string; voice: string; voiceStatus: string } | null;
  webhookError: string | null;
}

export interface TwilioSafeSenderDto {
  address: string;
  name: string;
  description?: string;
  is_primary: boolean;
  sharing_level: 'open_book' | 'dont_overshare' | 'cautious' | 'project_only';
}

export const getTwilioConfigApi = async (): Promise<ApiResponse<TwilioConfigDto>> => {
  return request<TwilioConfigDto>('/twilio/config');
};

export const saveTwilioCredentialsApi = async (account_sid: string, auth_token: string): Promise<ApiResponse<{ accountSid: string; friendlyName: string | null }>> => {
  return request<{ accountSid: string; friendlyName: string | null }>('/twilio/credentials', {
    method: 'POST',
    body: JSON.stringify({ account_sid, auth_token }),
  });
};

export const clearTwilioCredentialsApi = async (): Promise<ApiResponse<{ cleared: boolean }>> => {
  return request<{ cleared: boolean }>('/twilio/credentials', { method: 'DELETE' });
};

export const testTwilioConnectionApi = async (account_sid?: string, auth_token?: string): Promise<ApiResponse<{ friendlyName: string | null }>> => {
  const body = account_sid && auth_token ? JSON.stringify({ account_sid, auth_token }) : '{}';
  return request<{ friendlyName: string | null }>('/twilio/test-connection', { method: 'POST', body });
};

export interface TwilioSettingsPatchDto {
  enabled?: boolean;
  smsEnabled?: boolean;
  voiceEnabled?: boolean;
  defaultFromNumber?: string | null;
  voiceMaxMinutesPerCall?: number;
  voiceUnknownCallerAction?: 'reject' | 'voicemail' | 'agent';
  voiceVoicemailGreeting?: string;
}

export const patchTwilioSettingsApi = async (patch: TwilioSettingsPatchDto): Promise<ApiResponse<TwilioConfigDto>> => {
  return request<TwilioConfigDto>('/twilio/settings', {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });
};

export const upsertTwilioNumberApi = async (number: string, opts: { label?: string | null; is_default?: boolean; sms_enabled?: boolean; voice_enabled?: boolean } = {}): Promise<ApiResponse<TwilioNumberDto[]>> => {
  return request<TwilioNumberDto[]>('/twilio/numbers', {
    method: 'POST',
    body: JSON.stringify({ number, ...opts }),
  });
};

export const removeTwilioNumberApi = async (number: string): Promise<ApiResponse<TwilioNumberDto[]>> => {
  return request<TwilioNumberDto[]>(`/twilio/numbers/${encodeURIComponent(number)}`, { method: 'DELETE' });
};

export const listTwilioSmsSafeSendersApi = async (): Promise<ApiResponse<TwilioSafeSenderDto[]>> => {
  return request<TwilioSafeSenderDto[]>('/twilio/safe-senders/sms');
};

export const addTwilioSmsSafeSenderApi = async (sender: { name: string; address: string; is_primary?: boolean; sharing_level?: string }): Promise<ApiResponse<{ added: boolean; totalSenders: number }>> => {
  return request<{ added: boolean; totalSenders: number }>('/twilio/safe-senders/sms', {
    method: 'POST',
    body: JSON.stringify(sender),
  });
};

export const removeTwilioSmsSafeSenderApi = async (address: string): Promise<ApiResponse<{ totalSenders: number }>> => {
  return request<{ totalSenders: number }>(`/twilio/safe-senders/sms/${encodeURIComponent(address)}`, { method: 'DELETE' });
};

export const listTwilioVoiceSafeCallersApi = async (): Promise<ApiResponse<TwilioSafeSenderDto[]>> => {
  return request<TwilioSafeSenderDto[]>('/twilio/safe-senders/voice');
};

export const addTwilioVoiceSafeCallerApi = async (sender: { name: string; address: string; is_primary?: boolean; sharing_level?: string }): Promise<ApiResponse<{ added: boolean; totalSenders: number }>> => {
  return request<{ added: boolean; totalSenders: number }>('/twilio/safe-senders/voice', {
    method: 'POST',
    body: JSON.stringify(sender),
  });
};

export const removeTwilioVoiceSafeCallerApi = async (address: string): Promise<ApiResponse<{ totalSenders: number }>> => {
  return request<{ totalSenders: number }>(`/twilio/safe-senders/voice/${encodeURIComponent(address)}`, { method: 'DELETE' });
};

// ── Video generation jobs ──

// Unified media-generation job (image / audio / music / video). The
// /config/generation-jobs endpoint merges the run-once generation_jobs
// table with the async video_jobs table and tags each row with a `kind`,
// so the orb can show one list across every generator.
export interface GenJobDto {
  id: string;
  kind: 'image' | 'audio' | 'music' | 'video';
  agentId: string;
  modelId: string;
  providerId: string;
  prompt: string;
  title: string | null;
  status: 'queued' | 'running' | 'polling' | 'succeeded' | 'failed' | 'cancelled';
  startedAt: string;
  updatedAt: string;
  finishedAt: string | null;
  durationSeconds: number | null;
  costUsd: number | null;
  error: string | null;
}

export const listActiveGenerationJobs = async (): Promise<ApiResponse<GenJobDto[]>> => {
  return request<GenJobDto[]>('/config/generation-jobs?status=active');
};

// ── Problem reports ──
// `ReportBrief`/`ReportRow` are declared twice ON PURPOSE: once server-side in
// `report/store.ts`, once here, because `packages/dashboard` cannot import from
// `packages/server`. Same fields, same names, same types; the route serves that shape and
// this client NEVER re-derives or remaps it. If the two ever disagree the server's is right,
// and `only-the-card-can-post-a-report.test.ts` drives the real routes, so a field renamed
// on the wire fails there. `destinationRepo` on the LIST answer is a per-BOX fact served beside the
// rows: the `owner/name` the poster and the export both resolve to, which the consent sentence names
// and this client never re-derives.
export interface ReportBrief {
  title: string; whatHappened: string; whatShouldHaveHappened: string;
  whyItWentWrong: string; fixIdeas: string;
}
export interface ReportRow {
  id: string; agentId: string;
  status: 'drafting' | 'awaiting_approval' | 'approved' | 'posted' | 'cancelled';
  lane: string; signature: string;
  brief: ReportBrief | null; telemetry: Record<string, unknown> | null;
  bundlePath: string | null; createdAt: string; updatedAt: string;
  approvedAt: string | null; postedAt: string | null;
  issueUrl: string | null; issueNumber: number | null; exportPath: string | null;
}
/** What the ONE door answers: `issueUrl` connected, `exportPath` not, `duplicate` =
 *  ask first. `labelsDropped` = the issue landed but the labels are not on it: GitHub
 *  either refused them or accepted them and saved the issue without them (measured by
 *  a read-back), and only write access can add them. */
export interface ReportDelivery {
  status: string; issueUrl: string | null; issueNumber: number | null;
  exportPath: string | null; newIssueUrl?: string; bodyWasTrimmed?: boolean; reportText?: string;
  duplicate?: { number: number; url: string; title: string } | null; labelsDropped?: string | null;
}
/** The owner's answer to "someone already reported this". No answer = they were never asked. */
export type PostChoice = { addToExisting: number } | { postSeparately: true };
export const listOpenReports = async (): Promise<ApiResponse<ReportRow[]> & { destinationRepo?: string }> =>
  request<ReportRow[]>('/reports');
/** Only the fields the owner actually changed. An empty patch is refused by the door. */
export const editReportBrief = async (id: string, edits: Partial<ReportBrief>): Promise<ApiResponse<ReportRow>> =>
  request<ReportRow>(`/reports/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(edits) });
/** THE ONE DOOR. Nothing else in this file can publish a report. */
export const approveReport = async (id: string, choice?: PostChoice): Promise<ApiResponse<ReportDelivery>> =>
  request<ReportDelivery>(`/reports/${encodeURIComponent(id)}/approve`,
    { method: 'POST', body: JSON.stringify(choice ?? {}) });
export const cancelReport = async (id: string): Promise<ApiResponse<{ status: string }>> =>
  request(`/reports/${encodeURIComponent(id)}/cancel`, { method: 'POST' });

