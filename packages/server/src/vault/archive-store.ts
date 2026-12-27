// Archive store: the raw conversation archives in vault_conversations, the Dreamer's work queue, its retry and poison bookkeeping, the forensic reads and the discards.

import { v4 as uuidv4 } from 'uuid';
import { getDb } from '../db/connection.js';
import { dominantMessageLineage } from '../memory/conversations.js';
import { createLogger } from '../logger.js';
import { estimateTokens } from '../memory/budget.js';

const logger = createLogger('vault-store');

export interface VaultConversation {
  id: string;
  agentId: string;
  agentName: string | null;
  messages: string;
  messageCount: number;
  tokenCount: number;
  earliestAt: string;
  latestAt: string;
  isProcessed: boolean;
  processedAt: string | null;
  // Bounded Dreamer retry and poison escalation.
  attempts: number;
  poisoned: boolean;
  createdAt: string;
}

interface VaultConversationRow {
  id: string;
  agent_id: string;
  agent_name: string | null;
  messages: string;
  message_count: number;
  token_count: number;
  earliest_at: string;
  latest_at: string;
  is_processed: number;
  processed_at: string | null;
  // Older rows predate these columns; the mapper defaults them so NULL never surfaces as NaN.
  attempts: number | null;
  poisoned: number | null;
  created_at: string;
}

function rowToConversation(row: VaultConversationRow): VaultConversation {
  return {
    id: row.id,
    agentId: row.agent_id,
    agentName: row.agent_name,
    messages: row.messages,
    messageCount: row.message_count,
    tokenCount: row.token_count,
    earliestAt: row.earliest_at,
    latestAt: row.latest_at,
    isProcessed: row.is_processed === 1,
    processedAt: row.processed_at,
    attempts: row.attempts ?? 0,
    poisoned: row.poisoned === 1,
    createdAt: row.created_at,
  };
}


export function archiveConversation(params: {
  agentId: string;
  agentName?: string;
  messages: unknown[];
  messageCount: number;
  tokenCount: number;
  earliestAt: string;
  latestAt: string;
  // The highest message `seq` in this archive, the one archival high-water: compared only against
  // `messages.seq`, since a number from another keyspace would silently skip real history. Null when
  // the batch carried no key.
  latestRowid?: number | null;
}): string {
  const db = getDb();
  const id = uuidv4();

  const archiveIds = (params.messages as Array<{ id?: unknown }>)
    .map(m => (typeof m?.id === 'string' ? m.id : null))
    .filter((v): v is string => v !== null);
  const lineage = dominantMessageLineage(archiveIds);

  db.prepare(`
    INSERT INTO vault_conversations (id, agent_id, agent_name, messages, message_count, token_count, earliest_at, latest_at, latest_rowid, conversation_id, is_processed, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, datetime('now'))
  `).run(
    id,
    params.agentId,
    params.agentName ?? null,
    JSON.stringify(params.messages),
    params.messageCount,
    params.tokenCount,
    params.earliestAt,
    params.latestAt,
    params.latestRowid ?? null,
    lineage.conversationId,
  );

  logger.info('Conversation archived to vault', {
    id,
    agentId: params.agentId,
    messageCount: params.messageCount,
    tokenCount: params.tokenCount,
  });

  return id;
}

export function getUnprocessedConversations(): VaultConversation[] {
  const db = getDb();
  // Poisoned archives (the Dreamer failed to distill them after the bounded retry) are excluded from the
  // work queue; the DREAM_POISONED Healer diagnostic surfaces them instead.
  // This loads every archive's FULL messages JSON synchronously: callers needing only counts, ids or
  // sizes must use getUnprocessedConversationMeta / getUnprocessedConversationCount, and load content
  // per row via getUnprocessedConversationById.
  const rows = db.prepare(
    'SELECT * FROM vault_conversations WHERE is_processed = 0 AND poisoned = 0 ORDER BY created_at ASC'
  ).all() as VaultConversationRow[];
  return rows.map(rowToConversation);
}

/** Metadata-only view of the unprocessed queue (no messages blob); same filter and order as above. */
export interface VaultConversationMeta {
  id: string;
  agentId: string;
  agentName: string | null;
  messageCount: number;
  tokenCount: number;
  createdAt: string;
}

export function getUnprocessedConversationMeta(): VaultConversationMeta[] {
  const db = getDb();
  const rows = db.prepare(
    `SELECT id, agent_id, agent_name, message_count, token_count, created_at
     FROM vault_conversations WHERE is_processed = 0 AND poisoned = 0 ORDER BY created_at ASC`
  ).all() as Array<{ id: string; agent_id: string; agent_name: string | null; message_count: number; token_count: number; created_at: string }>;
  return rows.map((r) => ({
    id: r.id, agentId: r.agent_id, agentName: r.agent_name,
    messageCount: r.message_count, tokenCount: r.token_count, createdAt: r.created_at,
  }));
}

export function getUnprocessedConversationCount(): number {
  const db = getDb();
  const row = db.prepare(
    'SELECT COUNT(*) AS n FROM vault_conversations WHERE is_processed = 0 AND poisoned = 0'
  ).get() as { n: number };
  return row.n;
}

/** Full single-row load (blob included); null if the row is gone or no longer unprocessed. */
export function getUnprocessedConversationById(id: string): VaultConversation | null {
  const db = getDb();
  const row = db.prepare(
    'SELECT * FROM vault_conversations WHERE id = ? AND is_processed = 0 AND poisoned = 0'
  ).get(id) as VaultConversationRow | undefined;
  return row ? rowToConversation(row) : null;
}


// Bumps the per-archive attempt counter after a Dreamer batch ended without distilling it, so a failing
// archive escalates instead of retrying forever. Touches only rows still awaiting processing; returns
// the new count so the caller can decide whether to poison.
export function incrementArchiveAttempt(id: string): number {
  const db = getDb();
  db.prepare(
    'UPDATE vault_conversations SET attempts = attempts + 1 WHERE id = ? AND is_processed = 0 AND poisoned = 0'
  ).run(id);
  const row = db.prepare('SELECT attempts FROM vault_conversations WHERE id = ?').get(id) as
    | { attempts: number } | undefined;
  return row?.attempts ?? 0;
}

// Marks an archive poisoned after it crossed the attempt cap. Deliberately does NOT set is_processed = 1:
// it was never distilled. poisoned = 1 excludes it from the work queue, backlog count and DREAM_STALE
// signal, and lights DREAM_POISONED. Guarded on is_processed = 0 so a racing 'complete' pass wins.
export function markArchivePoisoned(id: string, reason: string): void {
  const db = getDb();
  db.prepare(
    "UPDATE vault_conversations SET poisoned = 1, poisoned_at = datetime('now'), poison_reason = ? WHERE id = ? AND is_processed = 0"
  ).run(reason, id);
}

// Summary for the DREAM_POISONED Healer diagnostic: parked count plus the latest reason and time.
export function getPoisonedArchiveStats(): { count: number; latestReason: string | null; latestAt: string | null } {
  const db = getDb();
  const count = (db.prepare('SELECT COUNT(*) as c FROM vault_conversations WHERE poisoned = 1').get() as { c: number }).c;
  const latest = db.prepare(
    'SELECT poison_reason, poisoned_at FROM vault_conversations WHERE poisoned = 1 ORDER BY poisoned_at DESC LIMIT 1'
  ).get() as { poison_reason: string | null; poisoned_at: string | null } | undefined;
  return { count, latestReason: latest?.poison_reason ?? null, latestAt: latest?.poisoned_at ?? null };
}

// Backs the unfiled-archive recall bridge (`vault/retrieval.ts`): the newest archives the Dreamer has not
// filed yet, as only the columns the bridge needs. Only the caller's own archives, not the household recall scope;
// filing ends the bridge, and a poisoned archive (never filed) is left out as in every other unread reader.
export function getUnfiledArchivesForAgent(
  agentId: string,
  limit = 3,
): Array<{ id: string; messages: string; latestAt: string }> {
  const db = getDb();
  const rows = db.prepare(
    'SELECT id, messages, latest_at FROM vault_conversations WHERE agent_id = ? AND is_processed = 0 AND poisoned = 0 ORDER BY created_at DESC LIMIT ?',
  ).all(agentId, limit) as Array<{ id: string; messages: string; latest_at: string }>;
  return rows.map(r => ({ id: r.id, messages: r.messages, latestAt: r.latest_at }));
}

export function markConversationProcessed(id: string): void {
  const db = getDb();
  db.prepare('UPDATE vault_conversations SET is_processed = 1, processed_at = datetime(\'now\') WHERE id = ?').run(id);
}

// A discarded archive keeps its row, emptied and marked processed: its `latest_rowid` is the archival high-water
// mark (`getArchiveHighWaterMark`), so deleting the row would make the next reset copy that history again.
const EMPTY_ARCHIVE = "SET messages = '[]', message_count = 0, token_count = 0, poisoned = 0, is_processed = 1, processed_at = datetime('now')";

// Archives discarded or cut since last asked: text the Dreamer's queue made from them is out of date.
const withdrawn = new Set<string>();
export function takeWithdrawnArchives(): string[] {
  const ids = [...withdrawn];
  withdrawn.clear();
  return ids;
}

/** Discards a conversation archive without extracting entries (the Dreamer's vault_discard_archives tool). */
export function discardConversation(id: string): boolean {
  withdrawn.add(id);
  return getDb().prepare(`UPDATE vault_conversations ${EMPTY_ARCHIVE} WHERE id = ?`).run(id).changes > 0;
}

type FoundArchiveMessage = { archiveId: string; agentId: string; messageId: string; content: string; createdAt: string };

// A LIKE pre-filter for `q` over stored message text, which may be JSON: the longest piece of characters SQLite
// folds (ASCII letters only); non-ASCII letters split it, else LIKE would drop rows a fully case-insensitive
// match would keep.
export function likeAsciiPiece(q: string): string {
  return `%${q.split(/["\\\u0000-\u001f\u0080-\uffff]/).reduce((best, piece) => (piece.length > best.length ? piece : best), '')}%`;
}

// Forensic search over the copies in UNREAD archives.
export function findUnreadArchiveMessages(
  q: string,
  limit: number,
): FoundArchiveMessage[] {
  const db = getDb();
  const rows = db.prepare('SELECT id, agent_id, messages FROM vault_conversations WHERE is_processed = 0 AND messages LIKE ? ORDER BY created_at DESC')
    .iterate(likeAsciiPiece(q)) as IterableIterator<{ id: string; agent_id: string; messages: string }>;
  const want = q.toLowerCase();
  const out: FoundArchiveMessage[] = [];
  for (const row of rows) {
    if (out.length >= limit) break;
    let messages: Array<{ id?: string; content?: string; createdAt?: string }>;
    try { messages = JSON.parse(row.messages); } catch { continue; } // A row whose JSON cannot be parsed is skipped.
    if (!Array.isArray(messages)) continue;
    for (const m of messages.reverse()) {   // newest first, as the conversations are: the limit cuts the oldest
      if (!m || typeof m.content !== 'string' || !m.content.toLowerCase().includes(want)) continue;
      out.push({ archiveId: row.id, agentId: row.agent_id, messageId: m.id ?? '', content: m.content, createdAt: m.createdAt ?? '' });
    }
  }
  return out.slice(0, limit);
}

// Removes one message object from an UNREAD archive copy; the last one empties it exactly as a discard does,
// keeping the `latest_rowid` high-water mark. The stored `messages` table is never touched.
export function removeArchiveMessage(archiveId: string, messageId: string): boolean {
  const db = getDb();
  return db.transaction((): boolean => {
    const row = db.prepare('SELECT messages, token_count FROM vault_conversations WHERE id = ? AND is_processed = 0').get(archiveId) as { messages: string; token_count: number } | undefined;
    if (!row) return false;
    let messages: Array<{ id?: string; content?: string; tokenCount?: number }>;
    try { messages = JSON.parse(row.messages); } catch { return false; }
    if (!Array.isArray(messages)) return false;
    const idx = messages.findIndex((m) => m && m.id === messageId);
    if (idx === -1) return false;
    withdrawn.add(archiveId);
    if (messages.length === 1) {
      db.prepare(`UPDATE vault_conversations ${EMPTY_ARCHIVE} WHERE id = ?`).run(archiveId);
      return true;
    }
    const kept = messages.filter((_, i) => i !== idx);
    const removed = messages[idx];
    const removedTokens = typeof removed.tokenCount === 'number' ? removed.tokenCount
      : estimateTokens(typeof removed.content === 'string' ? removed.content : '');
    db.prepare('UPDATE vault_conversations SET messages = ?, message_count = ?, token_count = MAX(token_count - ?, 0) WHERE id = ?')
      .run(JSON.stringify(kept), kept.length, removedTokens, archiveId);
    return true;
  })();
}

/**
 * Bulk-discards (empties) unprocessed archives (the dashboard's backlog discard). Only is_processed = 0 rows, so
 * archives with extracted entries are never orphaned. Filters: agentId, olderThanIso, or `all`;
 * with none, returns 0 (refuses to delete without intent).
 */
export function bulkDiscardUnprocessedConversations(filter: {
  agentId?: string;
  olderThanIso?: string;
  all?: boolean;
}): number {
  const db = getDb();
  const conds: string[] = ['is_processed = 0'];
  const params: unknown[] = [];

  if (filter.agentId) {
    conds.push('agent_id = ?');
    params.push(filter.agentId);
  }
  if (filter.olderThanIso) {
    conds.push('created_at < ?');
    params.push(filter.olderThanIso);
  }
  if (!filter.agentId && !filter.olderThanIso && !filter.all) return 0;

  const sql = `UPDATE vault_conversations ${EMPTY_ARCHIVE} WHERE ${conds.join(' AND ')} RETURNING id`;
  const gone = db.prepare(sql).all(...params) as Array<{ id: string }>;
  for (const row of gone) withdrawn.add(row.id);
  return gone.length;
}

export function getConversation(id: string): VaultConversation | null {
  const db = getDb();
  const row = db.prepare('SELECT * FROM vault_conversations WHERE id = ?').get(id) as VaultConversationRow | undefined;
  return row ? rowToConversation(row) : null;
}
