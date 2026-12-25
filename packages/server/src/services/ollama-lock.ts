// Ollama concurrency manager, per provider: limits how many distinct models are loaded at once on EACH
// provider (`ollama_max_concurrent_models`, the same limit for every provider, each host counted alone).
// One call runs per loaded model. Everything else waits in one line: a waiting person before background
// work, then the oldest first.

import { createLogger } from '../logger.js';
import { getDb } from '../db/connection.js';
import { isLocalOllamaBaseUrl } from './num-ctx-calculator.js';

const logger = createLogger('ollama-lock');

const QUEUE_TIMEOUT_MS = 60000; // 60 seconds

interface QueuedRequest {
  providerId: string;
  modelName: string;
  /** A person is waiting on this call's answer. */
  person: boolean;
  /** Hands this request the slot: ends its timer and its Stop listener. */
  grant: () => void;
}

interface ModelSlot {
  providerId: string;
  modelName: string;
  activeRequests: number;
}

/**
 * How long a request may wait BEHIND a same-model call already running before giving up.
 *
 * `declaredFirstChunkMs` is the queuing caller's own first-chunk patience for the model it asks for. Both
 * callers ask for the same model on the same provider, so it is the bound the running call declared too.
 * Without it the flat `QUEUE_TIMEOUT_MS` would starve a request queued behind a legitimately long prefill.
 *
 * A floor, not a guarantee: it bounds the occupying call's prefill only. Once streaming, that call can hold
 * the slot far longer (its idle bound re-arms per chunk), so a waiter can still time out behind a slow but
 * healthy completion; the error names that cause.
 */
function sameModelQueueTimeoutMs(declaredFirstChunkMs?: number): number {
  if (typeof declaredFirstChunkMs === 'number' && Number.isFinite(declaredFirstChunkMs) && declaredFirstChunkMs > 0) {
    return Math.max(QUEUE_TIMEOUT_MS, declaredFirstChunkMs);
  }
  return QUEUE_TIMEOUT_MS;
}

class OllamaModelLock {
  // Every slot carries its providerId; all search and accounting filter by it first.
  private slots: ModelSlot[] = [];
  private queue: QueuedRequest[] = [];
  private maxConcurrentModels: number = 1;

  constructor() {
    this.loadConfig();
  }

  private loadConfig(): void {
    try {
      const db = getDb();
      const row = db.prepare("SELECT value FROM config WHERE key = 'ollama_max_concurrent_models'").get() as { value: string } | undefined;
      if (row) {
        const val = parseInt(row.value, 10);
        if (val > 0) this.maxConcurrentModels = val;
      }
    } catch {
    }
  }

  /** Reload config when settings change. */
  reloadConfig(): void {
    this.loadConfig();
    logger.info('Ollama lock config reloaded', { maxConcurrentModels: this.maxConcurrentModels });
  }

  private slotsForProvider(providerId: string): ModelSlot[] {
    return this.slots.filter(s => s.providerId === providerId);
  }

  private findSlot(providerId: string, modelName: string): ModelSlot | undefined {
    return this.slots.find(s => s.providerId === providerId && s.modelName === modelName);
  }

  /** Why a request gave up, told from where it stands at that moment. */
  private gaveUp(providerId: string, modelName: string, timeoutMs: number): string {
    const after = `after ${Math.round(timeoutMs / 1000)}s`;
    if (this.findSlot(providerId, modelName)) {
      return `Ollama request timed out ${after} waiting behind a long ` +
        `prefill on the same model (${modelName}) on provider ${providerId}: the calls ` +
        `ahead of it have not finished yet. Try again once they do, or raise this provider's ` +
        `declared patience if this keeps happening.`;
    }
    const currentModels = this.slotsForProvider(providerId).map(s => s.modelName).join(', ');
    return `Ollama model swap timed out ${after} on provider ${providerId}: other model(s) (${currentModels}) ` +
      `still in use. Try again, switch this agent to the same model, or raise this provider's declared patience.`;
  }

  /** A lowered limit takes this provider's idle slots beyond it, other models' before `wanted`'s. */
  private dropSurplusSlots(providerId: string, wanted?: string): void {
    const slots = this.slotsForProvider(providerId);
    const idle = slots.filter(s => s.activeRequests === 0)
      .sort((a, b) => Number(a.modelName === wanted) - Number(b.modelName === wanted));
    const surplus = new Set(idle.slice(0, Math.max(0, slots.length - this.maxConcurrentModels)));
    this.slots = this.slots.filter(s => !surplus.has(s));
  }

  /**
   * Acquire a slot for the given provider+model. Resolves when the caller may proceed.
   *
   * `declaredFirstChunkMs` is the caller's declared first-chunk patience (`agent/model.ts` passes the same
   * lifted `bounds.firstChunkMs` its watchdog arms); it bounds the wait, and `signal` (the call's Stop) ends
   * it at once. A request that gave up leaves the line, so it is never handed a slot it would not release.
   */
  async acquire(providerId: string, modelName: string, declaredFirstChunkMs?: number, pinned = false, signal?: AbortSignal, person = false): Promise<void> {
    // An ENGINE call on the Dojo's own resident pair (`pinned`, decided by the caller from the call and the
    // local provider's own row, never by tag) holds no slot: it never waits behind an agent's turn and the
    // lock never swaps the agent's model for it. It counts as unslotted local work; `release` mirrors this.
    if (pinned) { unslotted++; return; }
    this.loadConfig();   // re-read config on each acquire (single DB read, ~0.1ms)
    this.dropSurplusSlots(providerId, modelName);
    const timeoutMs = sameModelQueueTimeoutMs(declaredFirstChunkMs);

    return new Promise<void>((resolve, reject) => {
      const done = (): void => { clearTimeout(timer); signal?.removeEventListener('abort', stopped); };
      const request: QueuedRequest = { providerId, modelName, person, grant: () => { done(); resolve(); } };
      const leave = (message: string): void => {
        done();
        this.queue = this.queue.filter(q => q !== request);
        this.logQueueWarnings();
        reject(new Error(message));
      };
      const stopped = (): void => leave(`Stopped while waiting for the Ollama model ${modelName}.`);
      const timer = setTimeout(() => leave(this.gaveUp(providerId, modelName, timeoutMs)), timeoutMs);
      if (signal?.aborted) { stopped(); return; }
      signal?.addEventListener('abort', stopped, { once: true });
      this.queue.push(request);
      this.serve(providerId);
      this.logQueueWarnings();
    });
  }

  /** Release a slot after a call completes, success or error. */
  release(providerId: string, modelName: string, pinned = false): void {
    if (pinned) { unslotted = Math.max(0, unslotted - 1); return; }   // it took no slot (see `acquire`)
    const slot = this.findSlot(providerId, modelName);
    if (!slot) {
      logger.warn('Ollama lock release: no slot found', { providerId, modelName });
      return;
    }

    slot.activeRequests = Math.max(0, slot.activeRequests - 1);
    logger.debug('Ollama lock released', { providerId, modelName, activeRequests: slot.activeRequests });

    if (slot.activeRequests === 0) {
      // A slot beyond the limit goes; then whoever is next in line starts.
      this.dropSurplusSlots(providerId);
      this.serve(providerId);
    }

    this.logQueueWarnings();
  }

  /** How much is in flight on `providerId` now: its slots' requests plus the unslotted local work. */
  localBusy(providerId: string): number {
    return this.slotsForProvider(providerId).reduce((n, s) => n + s.activeRequests, 0) + unslotted;
  }

  /** Starts every waiting request of one provider that can run now, in line order. A model never gets a second
   *  slot, and a request whose model is busy does not hold back one that can run. */
  private serve(providerId: string): void {
    // The sort is stable, so arrival order holds within people and within background work.
    const line = this.queue.filter(q => q.providerId === providerId).sort((a, b) => Number(b.person) - Number(a.person));
    for (const request of line) {
      let slot = this.findSlot(providerId, request.modelName);
      if (slot?.activeRequests) continue;
      if (!slot) {
        const slots = this.slotsForProvider(providerId);
        if (slots.length < this.maxConcurrentModels) {
          slot = { providerId, modelName: request.modelName, activeRequests: 0 };
          this.slots.push(slot);
        } else {
          slot = slots.find(s => s.activeRequests === 0);
          if (!slot) continue;
          logger.info('Ollama model swap', { providerId, from: slot.modelName, to: request.modelName });
          slot.modelName = request.modelName;
        }
      }
      slot.activeRequests = 1;
      this.queue = this.queue.filter(q => q !== request);
      logger.debug('Ollama lock acquired', { providerId, modelName: request.modelName, person: request.person });
      request.grant();
    }
  }

  /** Get current status for the Health page / API. */
  getStatus(): {
    maxConcurrentModels: number;
    slots: Array<{ providerId: string; modelName: string; activeRequests: number }>;
    queuedRequests: number;
    queuedModels: Array<{ providerId: string; modelName: string }>;
    // Same-model waiters are a different condition from `queuedRequests`: the GPU is asked for more of
    // one model than it can run at once, not two models contending for a slot. Reported separately.
    sameModelWaiters: number;
    sameModelWaitingModels: Array<{ providerId: string; modelName: string; count: number }>;
  } {
    // Waiting behind its own model, or waiting for a slot to swap to.
    const behind = (q: QueuedRequest): boolean => this.findSlot(q.providerId, q.modelName) !== undefined;
    const forSwap = this.queue.filter(q => !behind(q));
    const sameModelWaitingModels = this.slots
      .map(s => ({ providerId: s.providerId, modelName: s.modelName, count: this.queue.filter(q => q.providerId === s.providerId && q.modelName === s.modelName).length }))
      .filter(m => m.count > 0);
    return {
      maxConcurrentModels: this.maxConcurrentModels,
      slots: this.slots.map(s => ({
        providerId: s.providerId,
        modelName: s.modelName,
        activeRequests: s.activeRequests,
      })),
      queuedRequests: forSwap.length,
      queuedModels: [
        ...new Map(forSwap.map(q => [`${q.providerId}:${q.modelName}`, { providerId: q.providerId, modelName: q.modelName }])).values(),
      ],
      sameModelWaiters: sameModelWaitingModels.reduce((sum, m) => sum + m.count, 0),
      sameModelWaitingModels,
    };
  }

  // Last-known offending providers, so the warning logs only when the set changes.
  private lastWarningKey = '';

  private logQueueWarnings(): void {
    const status = this.getStatus();

    if (status.queuedRequests > 0) {
      logger.warn(`Ollama requests queuing: ${status.queuedRequests} waiting for model swap`, {
        queuedRequests: status.queuedRequests,
        queuedModels: status.queuedModels,
        currentSlots: status.slots.map(s => `${s.providerId}:${s.modelName}(${s.activeRequests})`),
      });
    }

    if (status.sameModelWaiters > 0) {
      logger.warn(`Ollama requests queuing behind a same-model call: ${status.sameModelWaiters} waiting`, {
        sameModelWaiters: status.sameModelWaiters,
        sameModelWaitingModels: status.sameModelWaitingModels,
      });
    }

    // Warn when any provider has more distinct active agent models than
    // the limit. Computed per-provider from `getActiveOllamaModelsByProvider`.
    const byProvider = getActiveOllamaModelsByProvider();
    const offenders = byProvider.filter(p => p.count > this.maxConcurrentModels);
    const offenderKey = offenders
      .map(o => `${o.providerId}:${o.count}`)
      .sort()
      .join('|');
    if (offenderKey !== this.lastWarningKey) {
      if (offenders.length > 0) {
        for (const o of offenders) {
          logger.warn(
            `${o.count} different Ollama models assigned across active agents on provider "${o.providerName}" (limit: ${this.maxConcurrentModels}). Agents may experience delays waiting for model swaps.`,
            {
              providerId: o.providerId,
              providerName: o.providerName,
              count: o.count,
              models: o.models,
              maxConcurrentModels: this.maxConcurrentModels,
            },
          );
        }
      }
      this.lastWarningKey = offenderKey;
    }
  }
}

let unslotted = 0;
const ollamaLock = new OllamaModelLock();

/** Work on this box's Ollama that takes no slot (decide(), the embedder, a pull) begins; the returned function
 *  ends it, once. A restart waits until nothing is in flight (`ollama-restart.ts whenQuiet`). */
export function localWorkBegins(baseUrl?: string): () => void {
  if (baseUrl !== undefined && !isLocalOllamaBaseUrl(baseUrl)) return () => {};
  unslotted++;
  let ended = false;
  return () => { if (!ended) { ended = true; unslotted--; } };
}

export function getOllamaLock(): OllamaModelLock {
  return ollamaLock;
}


export interface OllamaProviderActiveModels {
  providerId: string;
  providerName: string;
  count: number;
  models: string[];
}

/** One record per Ollama provider: how many distinct active-agent models are assigned to it. */
export function getActiveOllamaModelsByProvider(): OllamaProviderActiveModels[] {
  try {
    const db = getDb();
    const rows = db.prepare(`
      SELECT
        p.id AS provider_id,
        p.name AS provider_name,
        m.api_model_id
      FROM agents a
      JOIN models m ON m.id = a.model_id
      JOIN providers p ON p.id = m.provider_id
      WHERE a.status != 'terminated'
        AND p.type = 'ollama'
    `).all() as Array<{
      provider_id: string;
      provider_name: string;
      api_model_id: string;
    }>;

    const byProvider = new Map<string, { providerName: string; models: Set<string> }>();
    for (const r of rows) {
      let entry = byProvider.get(r.provider_id);
      if (!entry) {
        entry = { providerName: r.provider_name, models: new Set<string>() };
        byProvider.set(r.provider_id, entry);
      }
      entry.models.add(r.api_model_id);
    }

    return Array.from(byProvider.entries()).map(([providerId, entry]) => ({
      providerId,
      providerName: entry.providerName,
      count: entry.models.size,
      models: Array.from(entry.models),
    }));
  } catch {
    return [];
  }
}

export function getOllamaMaxConcurrent(): number {
  return ollamaLock.getStatus().maxConcurrentModels;
}
