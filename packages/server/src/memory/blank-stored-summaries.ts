// Once per Dojo: the secrets in summaries stored before every summary was blanked at its writing (`summarize.ts`,
// `out-of-view.ts`) are blanked where they stand. Read in small pieces, so the server keeps answering meanwhile;
// the mark is set only at the end, so a pass cut by a restart runs again. Nothing it finds is logged.

import { getDb } from '../db/connection.js';
import { getConfigValue, setConfigValue } from '../config/config-value.js';
import { createLogger } from '../logger.js';
import { keyNamesCredential, redactText } from '../inspect/redact.js';
import { getCredentialByService, listCredentials } from '../credentials/store.js';
import { estimateTokens } from './budget.js';

const logger = createLogger('blank-stored-summaries');
const DONE_KEY = 'stored_summaries_blanked_at';
const PIECE = 20;

/** The secret fields of every saved login, longest first; a login that cannot be opened is passed over. */
function savedLoginSecrets(): string[] {
  return listCredentials().flatMap(({ serviceName }) => {
    try { return Object.entries(getCredentialByService(serviceName, null, { count: false })?.credentials ?? {}); } catch { return []; }
  }).flatMap(([field, v]) => (typeof v === 'string' && v.length >= 6 && keyNamesCredential(field) ? [v] : []))
    .sort((a, b) => b.length - a.length);
}

export async function blankStoredSummariesOnce(): Promise<void> {
  try {
    if (getConfigValue(DONE_KEY) !== null) return;
    const db = getDb();
    const read = db.prepare('SELECT rowid AS rid, agent_id, content FROM summaries WHERE rowid > ? ORDER BY rowid LIMIT ?');
    const write = db.prepare('UPDATE summaries SET content = ?, token_count = ? WHERE rowid = ?');
    const saved = savedLoginSecrets();
    let blanked = 0;
    let after = 0;
    for (;;) {
      const rows = read.all(after, PIECE) as Array<{ rid: number; agent_id: string; content: string }>;
      if (rows.length === 0) break;
      for (const r of rows) {
        const text = redactText(r.content, [r.agent_id], saved);
        if (text !== r.content) blanked += write.run(text, estimateTokens(text), r.rid).changes;
        after = r.rid;
      }
      await new Promise((resolve) => setImmediate(resolve));
    }
    setConfigValue(DONE_KEY, new Date().toISOString());
    if (blanked > 0) logger.info('Secrets blanked in stored summaries', { summaries: blanked });
  } catch (err) {
    logger.warn('Stored summaries could not all be blanked; the next start tries again', { error: err instanceof Error ? err.message : String(err) });
  }
}
