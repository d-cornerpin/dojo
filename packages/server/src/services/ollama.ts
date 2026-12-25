// Ollama provider integration: health, model listing and per-model detail.

import { createLogger } from '../logger.js';
import { upkeepWhenIncomplete } from './ollama-upkeep.js';
import { getDb } from '../db/connection.js';
import { clearOn } from '../memory/writer.js';
import { releaseFreeDownStops } from '../agent/v2/honest-stop-lock.js';

const logger = createLogger('ollama');

const DEFAULT_OLLAMA_URL = 'http://localhost:11434';

interface OllamaModel {
  name: string;
  size: number;
  capabilities: string[];
}

let cachedStatus: {
  available: boolean;
  models: string[];
  lastCheck: string;
} = {
  available: false,
  models: [],
  lastCheck: '',
};
const upUrls = new Set<string>();   // the addresses whose last health check got a good answer

export async function checkOllamaHealth(baseUrl?: string): Promise<boolean> {
  const url = baseUrl ?? DEFAULT_OLLAMA_URL;

  try {
    const response = await fetch(`${url}/api/tags`, {
      signal: AbortSignal.timeout(5000),
    });

    const healthy = response.ok;

    cachedStatus.available = healthy;
    cachedStatus.lastCheck = new Date().toISOString();

    if (healthy) {
      const data = await response.json() as { models?: Array<{ name: string }> };
      cachedStatus.models = (data.models ?? []).map(m => m.name);
      upkeepWhenIncomplete(cachedStatus.models, url);   // Ollama answering is the signal to finish the pair
      ollamaAnswered(url);   // a waiting summary writer on this Ollama is re-tested
      // Newly up (back from down, or first seen since the start), not merely still up.
      if (!upUrls.has(url)) { upUrls.add(url); await releaseFreeDownStops(); }
    } else upUrls.delete(url);

    return healthy;
  } catch (err) {
    logger.debug('Ollama health check failed', {
      url,
      error: err instanceof Error ? err.message : String(err),
    });
    upUrls.delete(url);
    cachedStatus.available = false;
    cachedStatus.lastCheck = new Date().toISOString();
    return false;
  }
}

export async function listOllamaModels(baseUrl?: string): Promise<OllamaModel[]> {
  const url = baseUrl ?? DEFAULT_OLLAMA_URL;

  try {
    const response = await fetch(`${url}/api/tags`, {
      signal: AbortSignal.timeout(5000),
    });

    if (!response.ok) {
      logger.warn('Ollama list models failed', { status: response.status });
      return [];
    }

    const data = await response.json() as {
      models?: Array<{
        name: string;
        size: number;
        details?: {
          family?: string;
          parameter_size?: string;
        };
      }>;
    };

    return (data.models ?? []).map(m => {
      // Infer capabilities from model name/family
      const capabilities: string[] = ['chat'];
      const nameLower = m.name.toLowerCase();
      if (nameLower.includes('code') || nameLower.includes('deepseek')) {
        capabilities.push('code');
      }
      if (nameLower.includes('vision') || nameLower.includes('llava')) {
        capabilities.push('vision');
      }

      return {
        name: m.name,
        size: m.size,
        capabilities,
      };
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    // Ollama is optional: a connection failure is debug (as in the health check), anything else is an error.
    const notRunning = /ECONNREFUSED|fetch failed|aborted|timeout|ENOTFOUND|network/i.test(msg);
    if (notRunning) logger.debug('Ollama not reachable while listing models', { error: msg });
    else logger.error('Failed to list Ollama models', { error: msg });
    return [];
  }
}

// The installed model names in the `name:tag` form `ollama list` prints. Over HTTP, never the CLI: on macOS
// the `ollama` CLI auto-launches Ollama.app when no daemon listens, so a probe could start a daemon with
// the caller's environment. An HTTP GET cannot launch anything, so daemon-down answers [].
export async function listOllamaModelNames(baseUrl?: string): Promise<string[]> {
  return (await listOllamaModels(baseUrl)).map(m => m.name);
}

// Fetch detailed model info from /api/show (context length, parameter count, etc.)
export async function getOllamaModelInfo(modelName: string, baseUrl?: string): Promise<{
  contextWindow: number | null;
  maxOutputTokens: number | null;
} | null> {  const url = baseUrl ?? DEFAULT_OLLAMA_URL;

  try {
    const response = await fetch(`${url}/api/show`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: modelName }),
      signal: AbortSignal.timeout(10000),
    });

    if (!response.ok) return null;

    const data = await response.json() as {
      model_info?: Record<string, unknown>;
      parameters?: string;
    };

    // Extract context length from model_info or parameters.
    // NULL means the server did not say: a guessed window or cap written to a model row looks real.
    let contextWindow: number | null = null;
    let maxOutputTokens: number | null = null;
    // Whether num_predict was actually parsed, so the ctx/4 heuristic below applies only to unset models.
    let maxOutputExplicit = false;

    // The model's own window is the exact `<arch>.context_length` key (the one num-ctx-calculator reads). A
    // loose walk over all keys is only the fallback when it is absent, and it must skip rope-scaling figures
    // (`*.rope.scaling.original_context_length`), which sort after the real key.
    if (data.model_info) {
      const arch = data.model_info['general.architecture'];
      const ownWindow = typeof arch === 'string' ? data.model_info[`${arch}.context_length`] : undefined;
      if (typeof ownWindow === 'number' && ownWindow > 0) {
        contextWindow = ownWindow;
      } else {
        for (const [key, value] of Object.entries(data.model_info)) {
          const keyLower = key.toLowerCase();
          if (keyLower.includes('rope') || keyLower.endsWith('original_context_length')) continue;
          if ((keyLower.includes('context_length') || keyLower === 'num_ctx') && typeof value === 'number') {
            contextWindow = value;
          }
        }
      }
    }

    // parameters string may contain "num_ctx" or "num_predict"
    if (data.parameters) {
      const ctxMatch = data.parameters.match(/num_ctx\s+(\d+)/);
      if (ctxMatch) contextWindow = parseInt(ctxMatch[1], 10);

      const predictMatch = data.parameters.match(/num_predict\s+(\d+)/);
      if (predictMatch) {
        maxOutputTokens = parseInt(predictMatch[1], 10);
        maxOutputExplicit = true;
      }
    }

    // Max output is a fraction of the window, derived only from a window the server reported, and gated on
    // the parsed flag so an explicit num_predict is respected.
    if (!maxOutputExplicit && contextWindow !== null && contextWindow > 32000) {
      maxOutputTokens = Math.min(Math.floor(contextWindow / 4), 32768);
    }

    logger.info('Ollama model info fetched', { modelName, contextWindow, maxOutputTokens });
    return { contextWindow, maxOutputTokens };
  } catch (err) {
    logger.debug('Failed to fetch Ollama model info', {
      modelName,
      error: err instanceof Error ? err.message : String(err),
    });
    return null;
  }
}

/** Ollama at `url` answered: its free memory may be readable again, and each Ollama provider there is a signal for a
 *  summary span waiting on a writer it serves (`memory/writer.ts`). */
function ollamaAnswered(url: string): void {
  clearOn({ kind: 'memory-readable' });
  try {
    const norm = (u: string | null): string => (u ?? DEFAULT_OLLAMA_URL).replace(/\/+$/, '');
    const rows = getDb().prepare("SELECT id, base_url FROM providers WHERE type = 'ollama'").all() as Array<{ id: string; base_url: string | null }>;
    for (const r of rows) if (norm(r.base_url) === norm(url)) clearOn({ kind: 'writer-answered', providerKey: r.id });
  } catch { /* no database yet: nothing waits */ }
}

export function getOllamaStatus(): { available: boolean; models: string[]; lastCheck: string } {
  return { ...cachedStatus };
}
