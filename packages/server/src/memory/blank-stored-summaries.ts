// Once per Dojo: the secrets in summaries stored before every summary was blanked at its writing (`summarize.ts`,
// `out-of-view.ts`) are blanked where they stand. Read in small pieces, so the server keeps answering meanwhile;
// the mark is set only at the end, so a pass cut by a restart runs again. Nothing it finds is logged.

import { getDb } from '../db/connection.js';
import { getConfigValue, setConfigValue } from '../config/config-value.js';
import { createLogger } from '../logger.js';
import { redactText } from '../inspect/redact.js';
import { openedCredentials } from '../credentials/store.js';
import { noteSavedLogin, savedLoginSecrets } from '../credentials/secret-values.js';
import { estimateTokens } from './budget.js';

const logger = createLogger('blank-stored-summaries');
const DONE_KEY = 'stored_summaries_blanked_at';
const PIECE = 20;

export async function blankStoredSummariesOnce(): Promise<void> {
  try {
    if (getConfigValue(DONE_KEY) !== null) return;
    const db = getDb();
    const read = db.prepare('SELECT rowid AS rid, agent_id, content FROM summaries WHERE rowid > ? ORDER BY rowid LIMIT ?');
    const write = db.prepare('UPDATE summaries SET content = ?, token_count = ? WHERE rowid = ?');
    // Read here too: were they unknown because the read at start failed, the pass would end as done with them left in.
    for (const { credentials } of openedCredentials()) noteSavedLogin(credentials);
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
