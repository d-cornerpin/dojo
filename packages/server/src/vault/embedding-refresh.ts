// Re-embeds vault entries whose vector is missing or was made by another model.

import { getDb } from '../db/connection.js';
import { createLogger } from '../logger.js';
import { generateEmbedding } from '../memory/embeddings.js';
import { embeddingModelKey } from '../memory/embedding-model.js';

const logger = createLogger('vault-embedding-refresh');

// An entry with no vector, or one from another model, never matches a semantic vault_search: re-embed it (best effort, up to `limit`).
export async function reembedNullVaultEntries(limit = 200): Promise<number> {
  const db = getDb();
  const rows = db.prepare(
    'SELECT id, content FROM vault_entries WHERE (embedding IS NULL OR embedding_model IS NOT ?) AND is_obsolete = 0 LIMIT ?',
  ).all(embeddingModelKey(), limit) as Array<{ id: string; content: string }>;
  let fixed = 0;
  for (const row of rows) {
    try {
      const model = embeddingModelKey();   // read before the call: the label of the model that makes this vector
      const emb = await generateEmbedding(row.content);
      fixed += db.prepare('UPDATE vault_entries SET embedding = ?, embedding_model = ? WHERE id = ? AND content = ?')
        .run(Buffer.from(emb.buffer), model, row.id, row.content).changes;
    } catch { /* best effort, retry next pass */ }
  }
  if (fixed > 0) logger.info('Re-embedded vault entries', { fixed });
  return fixed;
}
