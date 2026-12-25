
import type { AgentDetail, Briefing, DagResponse, HealthData, LogEntry, Message, Model, PermissionManifest, Project, Provider, SearchResult, SetupStatus, SummaryDetail, Task } from './types.js';

export interface ApiSuccess<T> {
  ok: true;
  data: T;
}

export interface ApiError {
  ok: false;
  error: string;
  /** HTTP status of the answer, when the request got one (absent for a dead network). */
  status?: number;
  /** A refused whole-document save: the text saved meanwhile. */
  current?: string;
}

export type ApiResponse<T> = ApiSuccess<T> | ApiError;

// manifest.json of an export file, readable without the password.
export interface ExportManifest {
  version: '1.0';
  platform_version: string;
  exported_at: string;
  exported_from: {
    hostname: string;
    username: string;
    home_directory: string;
    os_version: string;
    node_version: string;
  };
  contents: {
    database: boolean;
    database_size_bytes: number;
    prompts: string[];
    techniques_count: number;
    techniques: string[];
    vault_entries_count: number;
    agents_count: number;
    agents: Array<{ name: string; classification: string; model: string | null }>;
    google_workspace_connected: boolean;
    google_workspace_email: string | null;
    microsoft_connected: boolean;
    imessage_configured?: boolean; // absent in older exports, as is the next one
    ollama_models: string[];
    providers: string[];
    uploads_size_bytes: number;
    // True when the source dojo runs a NAMED Cloudflare tunnel (fixed hostname + key). The import warns
    // first, since a named tunnel runs on one machine only; quick tunnels never collide.
    cloudflare_named_tunnel?: boolean;
  };
  encryption: 'aes-256-cbc';
  checksum: string; // filled after encryption
}

export interface LoginResponse {
  token: string;
}

export interface AuthMeResponse {
  authenticated: boolean;
}

export type SetupStatusResponse = SetupStatus;

export interface CreateProviderRequest {
  id: string;
  name: string;
  type: string;
  baseUrl?: string;
  authType: string;
  credential?: string;
  // One of `BEHAVES_LIKE_PROFILES` (`agent/model-contract.ts`), sent only by the manual
  // OpenAI-compatible choice. Omitted means sniff the URL.
  behavesLike?: string;
  // The advanced patience pair, in milliseconds. Omitted means the standard bounds apply.
  firstChunkTimeoutMs?: number | null;
  streamIdleTimeoutMs?: number | null;
  // Tokens per second this box processes a prompt at. Omitted means undeclared, which keeps the
  // pre-dial doomed-request gate off for this provider.
  prefillTokensPerSec?: number | null;
}

// The edit sends only the fields present (creating over an existing id is a full replace). A blank or
// absent `credential` keeps the stored key, which is never sent to the client.
export interface EditProviderRequest {
  name?: string;
  baseUrl?: string | null;
  behavesLike?: string | null;
  credential?: string;
}

// True when the base URL or credential moved, so the stored "validated" badge is stale and the caller
// re-runs `POST /providers/:id/validate`.
export type EditProviderResponse = ApiResponse<Provider> & { revalidationRequired?: boolean };

export type ProvidersListResponse = Provider[];
export type ProviderResponse = Provider;

export type ModelsListResponse = Model[];

export interface IdentityFileResponse {
  content: string;
  /** USER.md only: the owner's mailboxes (connected Google/Microsoft accounts of kind 'user'). */
  mailboxes?: Array<{ address: string; provider: 'google' | 'microsoft'; accountId: string }>;
}

export interface GenerateIdentityRequest {
  agentName: string;
  communicationStyle?: string;
  rules: string;
  userName: string;
  userRole: string;
  userPreferences: string;
  /** True when the owner changed style or rules in this run (an edited soul is otherwise kept). */
  restyle?: boolean;
}

export interface GenerateIdentityResponse {
  soul: string;
  /** True when a restyle changed nothing because the soul has no "## Rules" heading. */
  soulHasNoRules?: boolean;
  user: string;
}

export interface SendMessageResponse {
  messageId: string;
}

export type ChatHistoryResponse = Message[];

export type AgentsListResponse = AgentDetail[];
export type AgentDetailResponse = AgentDetail;

export type DagApiResponse = DagResponse;
export type SummaryDetailResponse = SummaryDetail;
export type SearchResultsResponse = SearchResult[];
export type BriefingResponse = Briefing;
export interface CompactionResponse {
  leafSummariesCreated: number;
  /** True when a pass already running did it; the count is that pass's. */
  byRunningPass: boolean;
}

export type ProjectsListResponse = Project[];
export type TasksListResponse = Task[];
export type TaskDetailResponse = Task;
export interface CreateProjectRequest {
  title: string;
  description?: string;
  level: number;
  tasks?: Array<{
    title: string;
    description?: string;
    assignedTo?: string;
    priority?: string;
    stepNumber?: number;
    dependsOn?: string[];
    phase?: number;
  }>;
}
export interface CreateTaskRequest {
  projectId?: string;
  title: string;
  description?: string;
  assignedTo?: string;
  priority?: string;
  stepNumber?: number;
  dependsOn?: string[];
  phase?: number;
  scheduled_start?: string;
  repeat_interval?: number;
  repeat_unit?: string;
  repeat_end_type?: string;
  repeat_end_value?: string;
  /** CSV of day-of-week ints (0=Sun..6=Sat) for repeat_unit='specific_days'. */
  repeat_days_of_week?: string | null;
}
export interface UpdateTaskRequest {
  status?: string;
  /** `null` clears the assignee, absent leaves it alone (`JSON.stringify` drops `undefined`). */
  assignedTo?: string | null;
  priority?: string;
  scheduled_start?: string | null;
  repeat_interval?: number | null;
  repeat_unit?: string | null;
  repeat_end_type?: string | null;
  repeat_end_value?: string | null;
  repeat_days_of_week?: string | null;
}
export type CreateProjectResponse = { projectId: string; taskIds: string[] };

export interface CreateAgentRequest {
  name: string;
  systemPrompt: string;
  modelId?: string;
  permissions?: PermissionManifest;
  toolsPolicy?: { allow: string[]; deny: string[] };
  timeout?: number;
  taskId?: string;
  classification?: 'ronin' | 'apprentice';
}

export type HealthResponse = HealthData;
export type LogsResponse = LogEntry[];
