// Generates embeddings for sources with no vector from the current model: the scheduled drain.

import { getDb } from '../db/connection.js';
import { createLogger } from '../logger.js';
import { PURGED_SUMMARY_TEXT } from './dag.js';
import { storeEmbedding } from './embeddings.js';
import { embeddingModelKey } from './embedding-model.js';
import { reembedNullVaultEntries } from '../vault/embedding-refresh.js';
import { EMBEDDING_SOURCE_TABLES, type EmbeddingSourceType } from './embedding-sources.js';

const logger = createLogger('backfill');

// Cap per run: a months-deep backlog embedded in one pass would peg the local embedder for hours.
// The boot drain (index.ts) re-fires on an interval; embedded rows drop out via the LEFT JOIN.
const BACKFILL_PER_RUN_CAP = 500;

let backfillRunning = false;
let backfillProgress = { total: 0, completed: 0, failed: 0 };

export function isBackfillRunning(): boolean {
  return backfillRunning;
}

// The same floor `storeEmbedding` applies, so a row it would skip is never picked (and never counted failed).
const LONG_ENOUGH = (t: string, column = 'content'): string => `length(trim(${t}.${column}, char(9, 10, 13, 32))) >= 20`;

// Per kind: the columns to read, the extra WHERE condition (empty for kinds that add none) and the order.
const BACKFILL_READS: Record<EmbeddingSourceType, { columns: string; extra: string; newestFirst: boolean }> = {
  message: { columns: 'm.id, m.agent_id, m.content, m.channel, m.inbound_meta, m.sender_id', extra: LONG_ENOUGH('m'), newestFirst: true },
  summary: { columns: 's.id, s.agent_id, s.content', extra: `s.kind != 'uncondensed' AND s.content != '${PURGED_SUMMARY_TEXT}' AND ${LONG_ENOUGH('s')}`, newestFirst: false },
  // Techniques read the intent surface only, since recall matches the ask against what a technique is for.
  technique: { columns: 't.id, t.name, t.description, t.tags', extra: '', newestFirst: false },
  // A raise is matched by its topic alone, and read last: a raise written now is embedded where it is written.
  raise: { columns: 'r.id, r.agent_id, r.topic', extra: LONG_ENOUGH('r', 'topic'), newestFirst: false },
};

export async function runBackfill(): Promise<{ completed: number; failed: number; total: number }> {
  if (backfillRunning) {
    throw new Error('Backfill is already running');
  }

  backfillRunning = true;
  backfillProgress = { total: 0, completed: 0, failed: 0 };

  const db = getDb();
  const model = embeddingModelKey();   // another model's vector is re-made (the local embedder costs nothing)

  // The read every kind shares: this kind's un-embedded rows, capped to the per-run budget. A message backlog
  // drains newest first, so text arriving now is embedded on the next run instead of waiting for the old rows.
  const readUnembedded = <T>(kind: EmbeddingSourceType): T[] => {
    const alias = kind[0];
    const { columns, extra, newestFirst } = BACKFILL_READS[kind];
    return db.prepare(`
      SELECT ${columns}
      FROM ${EMBEDDING_SOURCE_TABLES[kind]} ${alias}
      LEFT JOIN embeddings e ON e.source_type = '${kind}' AND e.source_id = ${alias}.id AND e.embedding_model = ?
      WHERE e.id IS NULL${extra ? ` AND ${extra}` : ''}
      ORDER BY ${alias}.created_at ${newestFirst ? 'DESC' : 'ASC'}
      LIMIT ?
    `).all(model, BACKFILL_PER_RUN_CAP) as T[];
  };

  try {
    const messages = readUnembedded<{ id: string; agent_id: string; content: string; channel: string | null; inbound_meta: string | null; sender_id: string | null }>('message');
    const summaries = readUnembedded<{ id: string; agent_id: string; content: string }>('summary');
    const techniques = readUnembedded<{ id: string; name: string; description: string | null; tags: string | null }>('technique');
    const raises = readUnembedded<{ id: string; agent_id: string; topic: string }>('raise');

    // A message is embedded as what the person wrote, anchored on the name the owner saved for them, when that
    // text clears the 20-character floor (a shorter text would be skipped by storeEmbedding for ever).
    const { anchoredWords } = await import('../services/channel-safe-senders.js');
    // One combined per-run budget; messages first so a deep message backlog drains before the tails.
    const messageItems = messages.map(m => {
      const anchored = anchoredWords(m).trim();
      return { type: 'message' as const, id: m.id, agentId: m.agent_id, content: anchored.length >= 20 ? anchored : m.content };
    });
    const summaryItems = summaries.map(s => ({ type: 'summary' as const, id: s.id, agentId: s.agent_id, content: s.content }));
    const items: Array<{ type: EmbeddingSourceType; id: string; agentId: string | null; content: string }> = [
      ...messageItems, ...summaryItems,
      ...techniques.map(t => {
        let tags: string[] = [];
        try { tags = JSON.parse(t.tags ?? '[]'); } catch { /* malformed tags column */ }
        return { type: 'technique' as const, id: t.id, agentId: null, content: `${t.name}\n${t.description ?? ''}\n${tags.join(' ')}` };
      }),
      ...raises.map(r => ({ type: 'raise' as const, id: r.id, agentId: r.agent_id, content: r.topic })),
    ].slice(0, BACKFILL_PER_RUN_CAP);

    backfillProgress.total = items.length;

    logger.info(`Backfill started: embedding ${items.length} item(s) this run (cap ${BACKFILL_PER_RUN_CAP})`);

    const batchSize = 10;

    // storeEmbedding is best-effort: it swallows every failure and returns void,
    // so a call that returned may have written NO row. Count the row that landed,
    // not the call that returned.
    const stored = db.prepare('SELECT 1 FROM embeddings WHERE source_type = ? AND source_id = ? AND embedding_model IS ?');
    for (let i = 0; i < items.length; i += batchSize) {
      const batch = items.slice(i, i + batchSize);

      // Process batch sequentially to avoid overwhelming the embedding API
      for (const item of batch) {
        try {
          await storeEmbedding(item.type, item.id, item.agentId, item.content);
          if (stored.get(item.type, item.id, model)) {
            backfillProgress.completed++;
          } else {
            backfillProgress.failed++;
            logger.debug('Backfill item not embedded', { type: item.type, id: item.id });
          }
        } catch (err) {
          backfillProgress.failed++;
          logger.debug('Backfill item failed', {
            error: err instanceof Error ? err.message : String(err),
            type: item.type,
            id: item.id,
          });
        }
      }

      // Log progress every few batches
      if (i % (batchSize * 5) === 0 || i + batchSize >= items.length) {
        logger.info(`Backfill progress: ${backfillProgress.completed}/${backfillProgress.total} (${backfillProgress.failed} failed)`);
      }
    }

    logger.info(`Backfill completed: ${backfillProgress.completed} embedded, ${backfillProgress.failed} failed, ${backfillProgress.total} total`);
    await reembedNullVaultEntries();   // a memory keeps its vector on its own row

    return { ...backfillProgress };
  } finally {
    backfillRunning = false;
  }
}
