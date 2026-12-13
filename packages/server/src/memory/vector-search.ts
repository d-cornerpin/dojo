// Vector search: cosine similarity over embeddings, and the hybrid (FTS5 + vector) search.

import { getDb } from '../db/connection.js';
import { createLogger } from '../logger.js';
import { generateEmbedding } from './embeddings.js';
import { embeddingSourceAliveSql, type EmbeddingSourceType } from './embedding-sources.js';
import { ftsSafeQuery } from './fts-query.js';
import {
  agentMessagesFloor, boundedRecencyScan, embeddingScopeWindow, logBoundedFallback,
  EMBEDDING_CANDIDATE_ROWS, CANDIDATE_CHUNK_ROWS, CANDIDATE_MAX_BYTES, yieldToLoop,
} from './search-bounds.js';
import { embeddingModelKey } from './embedding-model.js';
import { bySearchRank } from '../vault/bounded-reads.js';

const logger = createLogger('vector-search');

function cosineSimilarity(a: Float32Array, b: Float32Array): number {
  if (a.length !== b.length) return 0;

  let dotProduct = 0;
  let normA = 0;
  let normB = 0;

  for (let i = 0; i < a.length; i++) {
    dotProduct += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }

  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  if (denom === 0) return 0;
  return dotProduct / denom;
}

export interface VectorSearchResult {
  sourceType: string;
  sourceId: string;
  preview: string;
  similarity: number;
  agentId: string | null;
}

// ── Vector Search ──

/**
 * Every question of a turn scored against ONE bounded walk of the stored vectors: one window, one pass, and each
 * question answered from a list of its own per kind of source. `kinds` empty means every kind, answered as one
 * list under the key `'all'`; a listed kind gets its own list under its own name.
 */
export async function vectorSearchMany(
  queries: Float32Array[],
  agentId: string | undefined,
  opts: {
    kinds: EmbeddingSourceType[];
    limit: Record<string, number>;
    minSimilarity: number;
    candidateRows?: number;
    /** Rows whose vector does not relate to this one at least `line` are left out of every list. */
    mustRelateTo?: { vector: Float32Array; line: number };
  },
): Promise<Array<Record<string, VectorSearchResult[]>>> {
  // A scored row carries the two keys the walk needs before the answer is cut: its rowid and its question.
  type Scored = VectorSearchResult & { rid: number; query: number };

  const candidateRows = opts.candidateRows ?? EMBEDDING_CANDIDATE_ROWS;
  const lists: readonly string[] = opts.kinds.length > 0 ? opts.kinds : ['all'];

  const db = getDb();
  const conditions: string[] = ['1=1'];
  const params: unknown[] = [];

  if (agentId) {
    conditions.push('e.agent_id = ?');
    params.push(agentId);
  }

  if (opts.kinds.length > 0) {
    // The plus sign keeps SQLite off the source-kind index, so an agent-scoped search seeks the agent's index.
    const placeholders = opts.kinds.map(() => '?').join(', ');
    conditions.push(agentId ? `+e.source_type IN (${placeholders})` : `e.source_type IN (${placeholders})`);
    params.push(...opts.kinds);
  }

  // An embedding may not serve once its source is gone: previews are served straight to the caller. The
  // cascades (triggers) clean up, but cannot fire for rows lost to a `DROP TABLE`, so this serve-side check
  // is deliberately not redundant. The predicate is built from `EMBEDDING_SOURCE_TABLES`, the one declared
  // map, so a new source kind cannot be half-wired.
  conditions.push(embeddingSourceAliveSql('e'));

  conditions.push('e.embedding_model = ?'); params.push(embeddingModelKey());   // one model's vectors only: embedding-model.ts

  const where = conditions.join(' AND ');

  // The window asked for once: rows above the floor are this scope's newest `candidateRows` vectors.
  const { ceiling, floor } = embeddingScopeWindow(db, agentId, opts.kinds.length > 0 ? opts.kinds : undefined, candidateRows);

  const pageStmt = db.prepare(`
    SELECT e.id, e.source_type, e.source_id, e.agent_id, e.content_preview, e.embedding, e.dimensions, e.rowid AS rid
    FROM embeddings e
    WHERE ${where} AND e.rowid <= ? AND e.rowid > ?
  `);

  const scan = await boundedRecencyScan<Scored>({
    // One question per window row: the walk ends on the window, never on a budget the extra questions would trip.
    limit: candidateRows * queries.length,
    maxRows: candidateRows,
    startRowidCeiling: ceiling,
    floorRowid: floor,
    chunkRows: CANDIDATE_CHUNK_ROWS,
    // Always passed: the walk's 64 MB default would stop ordinary vector scans too early.
    maxBytes: CANDIDATE_MAX_BYTES,
    breathe: yieldToLoop,
    fetchChunk: (chunkCeiling, chunkRows) => {
      const page = pageStmt.all(...params, chunkCeiling, Math.max(floor, chunkCeiling - chunkRows)) as Array<{
        id: string;
        source_type: string;
        source_id: string;
        agent_id: string | null;
        content_preview: string;
        embedding: Buffer;
        dimensions: number;
        rid: number;
      }>;
      const kept: Scored[] = [];
      let bytesRead = 0;
      for (const row of page) {
        const embedding = new Float32Array(
          row.embedding.buffer,
          row.embedding.byteOffset,
          row.dimensions,
        );
        // A row too far from the required vector is dropped before it is scored against any question.
        if (opts.mustRelateTo
          && cosineSimilarity(opts.mustRelateTo.vector, embedding) < opts.mustRelateTo.line) continue;
        // One read of the row scores it against every question; its bytes are counted once.
        const matched = queries
          .map((query, index) => ({ index, similarity: cosineSimilarity(query, embedding) }))
          .filter((score) => score.similarity >= opts.minSimilarity);
        if (matched.length === 0) continue;
        bytesRead += row.embedding.length;
        for (const { index, similarity } of matched) {
          kept.push({
            sourceType: row.source_type,
            sourceId: row.source_id,
            preview: row.content_preview,
            similarity,
            agentId: row.agent_id,
            rid: row.rid,
            query: index,
          });
        }
      }
      return { rows: kept, rowsExamined: page.length, bytesRead };
    },
  });

  // A window that dropped older rows, or a budget that cut the walk short: said once, loudly.
  if (floor > 0 || scan.report.truncated) {
    logBoundedFallback('vector-search',
      `the search by meaning scored only the newest ${candidateRows} stored vectors of its scope; older ones were not scored`,
      { ...scan.report, truncated: true }, agentId);
  }

  const answer: Array<Record<string, Scored[]>> = queries.map(() =>
    Object.fromEntries(lists.map((list) => [list, [] as Scored[]])));
  // A hit lands in the list of its kind, or in the one list an unlisted search answers everything under.
  for (const hit of scan.rows) answer[hit.query][lists.includes(hit.sourceType) ? hit.sourceType : 'all'].push(hit);

  for (const perQuery of answer) {
    for (const list of lists) {
      const scored = perQuery[list];
      // Best first, two matches equal to two decimals broken toward the newer row.
      scored.sort(bySearchRank);

      // One place per source: the list is best first, so the first hit of a source is its best window, and a long
      // message stored as several windows takes a single place in the result.
      const seen = new Set<string>();
      const kept = scored.filter((hit) => {
        const key = `${hit.sourceType}:${hit.sourceId}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });

      perQuery[list] = kept.slice(0, opts.limit[list] ?? 10);
    }
  }

  return answer.map((perQuery) =>
    Object.fromEntries(lists.map((list) =>
      [list, perQuery[list].map(({ rid: _rid, query: _query, ...hit }) => hit)])));
}

export async function vectorSearch(
  query: string,
  agentId?: string,
  options?: {
    limit?: number;
    sourceType?: 'all' | 'message' | 'summary' | 'technique';
    minSimilarity?: number;
    // A pre-computed query embedding: when the caller already embedded the per-turn recall query, pass it
    // so the same query is not re-embedded once per search lane (messages, summaries, vault).
    queryEmbedding?: Float32Array;
  },
): Promise<VectorSearchResult[]> {
  const limit = options?.limit ?? 10;
  const sourceType = options?.sourceType ?? 'all';
  const minSimilarity = options?.minSimilarity ?? 0.3;

  logger.info('Vector search', { query: query.slice(0, 80), agentId, limit, sourceType });

  // Reuse the caller's embedding when provided; otherwise embed the query.
  const queryEmbedding = options?.queryEmbedding ?? await generateEmbedding(query, { agentId });

  const answer = await vectorSearchMany([queryEmbedding], agentId, {
    kinds: sourceType === 'all' ? [] : [sourceType],
    limit: { [sourceType]: limit },
    minSimilarity,
  });
  return answer[0]?.[sourceType] ?? [];
}

// ── Hybrid Search (FTS5 + Vector) ──

export async function hybridSearch(
  query: string,
  agentId: string,
  options?: { limit?: number },
): Promise<Array<{ source: 'fts' | 'vector'; sourceType: string; sourceId: string; preview: string; score: number }>> {
  const limit = options?.limit ?? 10;

  // Run both searches in parallel
  const db = getDb();

  // The FTS5 keyword arm must stay in line with `searchMessagesInner` in retrieval.ts, which owns it: the
  // MATCH text is FTS-safe (`ftsSafeQuery`; a `?`, `.`, `'` or `-` must not throw a syntax error the catch
  // swallows, dropping the keyword half); it ranks only the agent's newest `FTS_CANDIDATE_ROWS` rows (a common term
  // over a large table is a full synchronous walk on the serving thread); it drops the agent's own pure
  // tool_use echo (`isPureToolCallMessage`), which would trigger the grep-the-grep loop; it ranks scheduled-run
  // rows last, with the same order key.
  const ftsResults: Array<{ sourceType: string; sourceId: string; preview: string; score: number }> = [];
  const pattern = ftsSafeQuery(query);
  if (pattern.length > 0) {
    try {
      // Dynamic import: retrieval.ts already imports this module dynamically, so a static import
      // here would close the cycle.
      const { isPureToolCallMessage, SCHEDULED_RUN_TURN_JOIN, SCHEDULED_RUNS_LAST } = await import('./retrieval.js');

      const candidateFloor = agentMessagesFloor(db, agentId);

      // Over-fetch, then drop echoes, then keep the first `limit`: the same shape as
      // `searchMessagesInner`, so the two arms cannot drift apart.
      const fetchLimit = limit * 3;
      const params: unknown[] = [pattern, agentId];
      let floorClause = '';
      if (candidateFloor > 0) {
        floorClause = ' AND fts.rowid > ?';
        params.push(candidateFloor);
      }
      params.push(fetchLimit);

      const ftsRows = db.prepare(`
        SELECT m.id, m.content, m.role, rank
        FROM messages_fts fts
        CROSS JOIN messages m ON m.rowid = fts.rowid
        ${SCHEDULED_RUN_TURN_JOIN}
        WHERE messages_fts MATCH ? AND m.agent_id = ?${floorClause}
        ORDER BY ${SCHEDULED_RUNS_LAST}, rank
        LIMIT ?
      `).all(...params) as Array<{ id: string; content: string; role: string; rank: number }>;

      const kept = ftsRows.filter((r) => !isPureToolCallMessage(r.content)).slice(0, limit);
      for (const row of kept) {
        ftsResults.push({
          sourceType: 'message',
          sourceId: row.id,
          preview: row.content.slice(0, 200),
          score: -row.rank, // FTS5 rank is negative (lower = better)
        });
      }
    } catch (error) {
      // Message text only, never the query text, which is user input and must not land in logs.
      logger.warn('hybrid search keyword arm failed', { patternChars: query.length, error });
    }
  }

  // Vector search
  let vectorResults: VectorSearchResult[] = [];
  try {
    vectorResults = await vectorSearch(query, agentId, { limit, sourceType: 'all' });
  } catch {
    // Vector search might fail if no embeddings or model unavailable
  }

  // Merge and deduplicate
  const seen = new Set<string>();
  const merged: Array<{ source: 'fts' | 'vector'; sourceType: string; sourceId: string; preview: string; score: number }> = [];

  // Normalize scores to [0,1] range
  const maxFtsScore = ftsResults.length > 0 ? Math.max(...ftsResults.map(r => r.score)) : 1;
  const ftsNorm = maxFtsScore > 0 ? maxFtsScore : 1;

  for (const r of ftsResults) {
    const key = `${r.sourceType}:${r.sourceId}`;
    if (!seen.has(key)) {
      seen.add(key);
      merged.push({ source: 'fts', ...r, score: r.score / ftsNorm });
    }
  }

  for (const r of vectorResults) {
    const key = `${r.sourceType}:${r.sourceId}`;
    if (!seen.has(key)) {
      seen.add(key);
      merged.push({
        source: 'vector',
        sourceType: r.sourceType,
        sourceId: r.sourceId,
        preview: r.preview,
        score: r.similarity,
      });
    }
  }

  // Sort by score descending
  merged.sort((a, b) => b.score - a.score);
  return merged.slice(0, limit);
}
