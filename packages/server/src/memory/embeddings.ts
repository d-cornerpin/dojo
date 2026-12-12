// Embedding generation via Ollama.

import { v4 as uuidv4 } from 'uuid';
import { getDb } from '../db/connection.js';
import { createLogger } from '../logger.js';
import { openAgentCall } from '../agent/abortable-call.js';
import { localWorkBegins } from '../services/ollama-lock.js';
import { readEmbeddingConfig, embeddingModelKey, type EmbeddingConfig } from './embedding-model.js';

const logger = createLogger('embeddings');


function getEmbeddingConfig(): EmbeddingConfig {
  return readEmbeddingConfig();
}

// ── Backend absence, reported as a fact instead of guessed from prose ──
//
// The embedder is OPTIONAL and fires on every message, response and summary, so its absence must not be an ERROR
// storm. The reported CODE decides (`provider-error.ts`; prose is the LAST resort): a 404 leaves the fetch as a
// TYPE, and prose covers only a daemon that never answered at all.
export class EmbeddingBackendUnavailableError extends Error {
  /** Duck-typed marker: `instanceof` is not reliable across module instances. */
  readonly backendUnavailable = true;
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = 'EmbeddingBackendUnavailableError';
  }
}

/** True when THE BACKEND IS NOT THERE: the daemon never answered (transport) or has no such model (HTTP 404).
 *  A 500, a malformed body or a DB write fault is a genuine failure and keeps the ERROR branch. */
export function isEmbeddingBackendUnavailable(err: unknown): boolean {
  if (err instanceof Error && (err as { backendUnavailable?: unknown }).backendUnavailable === true) return true;
  const msg = err instanceof Error ? err.message : String(err);
  return /ECONNREFUSED|fetch failed|aborted|timeout|ENOTFOUND|network/i.test(msg);
}

// ── The absence is announced ONCE, by whoever notices first ──
// Memory writes, the vault's per-entry embed and its per-search query embed share this latch, which re-arms the
// moment the backend ANSWERS (see generateEmbedding), not when some caller stores a row.
let backendAbsenceReported = false;

export function warnEmbeddingBackendAbsentOnce(context: Record<string, unknown>): void {
  if (backendAbsenceReported) return;
  backendAbsenceReported = true;
  logger.warn('Embedding backend unavailable: embeddings are paused until it answers again', context);
}

// The one place a non-OK embed response becomes an error: a 404, or a body that says so, is "no such model".
function embedResponseError(prefix: string, status: number, body: string): Error {
  const msg = `${prefix}: HTTP ${status} ${body.slice(0, 200)}`;
  return status === 404 || /model[^.]{0,40}not found|model_not_found|no such model/i.test(body)
    ? new EmbeddingBackendUnavailableError(msg, status)
    : new Error(msg);
}


// Default per-request embed deadline: background embeds tolerate a cold GPU load, while latency-sensitive callers
// (the router) pass a short timeoutMs so a slow embedder degrades to the fallback instead of stalling first token.
const DEFAULT_EMBED_TIMEOUT_MS = 30000;

// The char cap embeds most summaries whole; a dense input that overflows the model's token context is rescued by
// the halving retry in generateEmbedding.
const EMBED_CHAR_CAP = 7000;
// A long message is embedded as overlapping stretches so its middle and end stay findable by meaning; ten
// stretches are the most one message gets, the rest is still found by word search.
const EMBED_WINDOW_OVERLAP = 500;
const EMBED_MAX_WINDOWS = 10;

/** The stretches of content that get a vector: a long MESSAGE becomes overlapping windows (each next one starts
 *  EMBED_WINDOW_OVERLAP characters after the one before, at most EMBED_MAX_WINDOWS); every other source, and any
 *  message at or under the cap, is one window, the whole content. */
function embeddingWindows(sourceType: EmbeddingSourceType, content: string): string[] {
  if (sourceType !== 'message' || content.length <= EMBED_CHAR_CAP) return [content];
  const windows: string[] = [];
  let start = 0;
  while (windows.length < EMBED_MAX_WINDOWS) {
    windows.push(content.slice(start, start + EMBED_CHAR_CAP));
    if (start + EMBED_CHAR_CAP >= content.length) break;   // this window reached the end; no next one
    start += EMBED_CHAR_CAP - EMBED_WINDOW_OVERLAP;
  }
  return windows;
}

export async function generateEmbedding(
  text: string,
  // `agentId` is whose stop this answers to: an agent AWAITS this on seven paths (`recall-lane`, `vector-search`,
  // `vault_search`, four a2a). The corpus sweep passes none.
  opts?: { keepAlive?: string | number; timeoutMs?: number; agentId?: string },
): Promise<Float32Array> {
  const config = getEmbeddingConfig();
  const timeoutMs = opts?.timeoutMs ?? DEFAULT_EMBED_TIMEOUT_MS;

  let truncated = text.length > EMBED_CHAR_CAP ? text.slice(0, EMBED_CHAR_CAP) : text;

  const baseUrl = config.baseUrl.replace(/\/+$/, '');
  const slot = opts?.agentId === undefined ? null : openAgentCall(opts.agentId, 'turn');
  const endLocalWork = localWorkBegins(baseUrl);   // an Ollama restart waits for it
  try {
  // On a token-context overflow, halve the input and retry (up to 3x) so a dense input still embeds.
  for (let attempt = 0; attempt < 3; attempt++) {
    const response = await fetch(`${baseUrl}/api/embeddings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: config.model,
        prompt: truncated,
        // keep_alive: how long Ollama holds the model resident after this call (the router warmer passes a window).
        ...(opts?.keepAlive !== undefined ? { keep_alive: opts.keepAlive } : {}),
      }),
      signal: slot ? AbortSignal.any([slot.signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs),
    });
    if (response.ok) {
      const data = await response.json() as { embedding: number[] };
      backendAbsenceReported = false; // it ANSWERED, re-arm the absence warning
      return new Float32Array(data.embedding);
    }
    const errorText = await response.text().catch(() => '');
    if (response.status === 500 && /exceeds the context length/i.test(errorText) && truncated.length > 200) {
      truncated = truncated.slice(0, Math.floor(truncated.length / 2));
      continue;
    }
    throw embedResponseError('Ollama embedding failed', response.status, errorText);
  }
  throw new Error('Ollama embedding failed: input still exceeded the context length after 3 halving retries');
  } finally { endLocalWork(); slot?.release(); }   // the slot by identity, across the halving retries
}


// Source kinds, liveness rules and the guarded write are a LEAF (`embedding-sources.ts` says why).
import { insertEmbeddingIfSourceAlive, UNDECLARED_EMBEDDING_KIND_WARNING, type EmbeddingSourceType } from './embedding-sources.js';
export { EMBEDDING_SOURCE_TABLES, embeddingSourceAliveSql, type EmbeddingSourceType } from './embedding-sources.js';

export async function storeEmbedding(
  sourceType: EmbeddingSourceType,
  sourceId: string,
  agentId: string | null,
  content: string,
): Promise<void> {
  try {
    if (content.trim().length < 20) return;

    // The label is read BEFORE the model call, so a vector is stamped with the model that made it.
    const model = embeddingModelKey();

    const db = getDb();
    if (db.prepare('SELECT 1 FROM embeddings WHERE source_type = ? AND source_id = ? AND embedding_model = ?').get(sourceType, sourceId, model)) return;

    // Every window's vector is made before any row is written, so a failing window leaves nothing behind.
    const windows = embeddingWindows(sourceType, content);
    const vectors: Float32Array[] = [];
    for (const window of windows) vectors.push(await generateEmbedding(window));

    // A vector another model made for this source is replaced in the same step the new ones land.
    db.prepare('DELETE FROM embeddings WHERE source_type = ? AND source_id = ? AND embedding_model IS NOT ?').run(sourceType, sourceId, model);

    // GUARDED WRITE, in ONE transaction: the `await` above is the orphan class's whole mechanism; see
    // `embedding-sources.ts`. All windows of a source land together or not at all.
    const allWritten = db.transaction((): boolean => {
      let written = true;
      for (let i = 0; i < windows.length; i++) {
        const embedding = vectors[i];
        if (!insertEmbeddingIfSourceAlive(db, {
          id: uuidv4(), sourceType, sourceId, agentId, preview: windows[i].slice(0, 200),
          vector: Buffer.from(embedding.buffer), dimensions: embedding.length, model,
        }, (kind) => logger.warn(UNDECLARED_EMBEDDING_KIND_WARNING, { sourceType: kind, sourceId }, agentId ?? undefined))) {
          written = false;
        }
      }
      return written;
    })();
    if (!allWritten) {
      logger.debug('Embedding discarded: its source was deleted while it was being computed',
        { sourceType, sourceId }, agentId ?? undefined);
      return;
    }

    logger.debug('Embedding stored', { sourceType, sourceId, dimensions: vectors[0].length }, agentId ?? undefined);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    // The default embed backend (Ollama) is engine-optional: absent is WARN, said once (see the latch above).
    if (isEmbeddingBackendUnavailable(err)) {
      warnEmbeddingBackendAbsentOnce({ error: msg, site: 'memory.storeEmbedding', sourceType, sourceId });
      return; // best-effort, don't throw
    }
    logger.error('Failed to store embedding', {
      error: msg,
      sourceType,
      sourceId,
    });
  }
}


export function queueEmbedding(
  sourceType: EmbeddingSourceType,
  sourceId: string,
  agentId: string | null,
  content: string,
): void {
  storeEmbedding(sourceType, sourceId, agentId, content).catch(err => {
    logger.debug('Queued embedding failed', {
      error: err instanceof Error ? err.message : String(err),
      sourceType,
      sourceId,
    });
  });
}

// Re-embed a source whose content changed: the insert path dedups by (source_type, source_id), so updates must
// drop the stale row first.
export function refreshEmbedding(
  sourceType: EmbeddingSourceType,
  sourceId: string,
  agentId: string | null,
  content: string,
): void {
  try {
    getDb().prepare('DELETE FROM embeddings WHERE source_type = ? AND source_id = ?').run(sourceType, sourceId);
  } catch { /* best effort */ }
  queueEmbedding(sourceType, sourceId, agentId, content);
}


export function getEmbeddingStatus(): {
  total: number;
  embedded: number;
  pending: number;
  config: EmbeddingConfig;
} {
  const db = getDb();

  const msgCount = (db.prepare('SELECT COUNT(*) as count FROM messages WHERE length(content) >= 20').get() as { count: number }).count;
  const sumCount = (db.prepare('SELECT COUNT(*) as count FROM summaries').get() as { count: number }).count;
  const total = msgCount + sumCount;

  // A long message holds several windows; the census counts SOURCES, not rows.
  const embedded = (db.prepare("SELECT COUNT(DISTINCT source_type || ':' || source_id) as count FROM embeddings").get() as { count: number }).count;

  return {
    total,
    embedded,
    pending: Math.max(0, total - embedded),
    config: getEmbeddingConfig(),
  };
}
