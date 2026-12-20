// The one reader of the cache share: how much of what the agents on paid models sent was read
// from the provider's cache, and what caused each miss. A leaf: it reads the ledger and sends nothing.

import type { CacheShare } from '@dojo/shared';
import { getDb } from '../db/connection.js';
import { costsNothing } from './spend.js';
import { periodToSql } from './tracker.js';

// A gap this long between one agent's calls is a pause: the provider's cache window has closed.
const PAUSE_SECONDS = 300;

interface CacheRow {
  agentId: string;
  modelId: string;
  inputTokens: number;
  cacheReadTokens: number;
  cacheCreationTokens: number | null;
  createdAt: string;
}

// created_at is zoneless UTC text; read it as UTC so the gap does not depend on the box's own zone.
const at = (createdAt: string): number => Date.parse(createdAt.replace(' ', 'T') + 'Z');

export function cacheShare(period: '24h' | '7d' | '30d' | 'all'): CacheShare | null {
  const rows = getDb().prepare(`
    SELECT agent_id AS agentId, model_id AS modelId, input_tokens AS inputTokens,
           cache_read_tokens AS cacheReadTokens, cache_creation_tokens AS cacheCreationTokens,
           created_at AS createdAt
    FROM cost_records
    WHERE call_purpose = 'agent_turn' AND cache_read_tokens IS NOT NULL ${periodToSql(period)}
    ORDER BY agent_id, created_at, rowid
  `).iterate() as Iterable<CacheRow>;

  // A free model's rows say nothing about paid cache use; ask each distinct model once.
  const freeVerdicts = new Map<string, boolean>();
  const isFree = (modelId: string): boolean => {
    let verdict = freeVerdicts.get(modelId);
    if (verdict === undefined) {
      verdict = costsNothing(modelId);
      freeVerdicts.set(modelId, verdict);
    }
    return verdict;
  };

  const misses = { pause: 0, model: 0, other: 0 };
  let read = 0;
  let sent = 0;
  let prev: CacheRow | null = null;
  for (const row of rows) {
    if (isFree(row.modelId)) continue;
    read += row.cacheReadTokens;
    // Creation counts as input too: it is what the caller sent.
    sent += row.inputTokens + row.cacheReadTokens + (row.cacheCreationTokens ?? 0);
    if (prev && prev.agentId === row.agentId && row.cacheReadTokens === 0) {
      if (row.modelId !== prev.modelId) misses.model++;
      else if (at(row.createdAt) - at(prev.createdAt) >= PAUSE_SECONDS * 1000) misses.pause++;
      else misses.other++;
    }
    prev = row;
  }
  if (sent === 0) return null;
  return { share: read / sent, misses };
}
