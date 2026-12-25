import { v4 as uuidv4 } from 'uuid';
import { getDb } from '../db/connection.js';
import { turnContext } from '../agent/turn-context.js';
import { createLogger } from '../logger.js';
import { getMessagesByIds } from './store.js';
import { queueEmbedding, refreshEmbedding } from './embeddings.js';
import { estimateTokens } from './budget.js';
import { renderInstant } from './message-stamp.js';
import { subjectKeyOfIds, lineageOf, SEVERAL_SUBJECTS } from './summary-subject.js';
import { UNCONDENSED_KIND } from './uncondensed-head.js';
import type { Message, Summary as SharedSummary } from '@dojo/shared';

const logger = createLogger('memory-dag');

// ── Summary Type ──

export interface Summary {
  id: string;
  agentId: string;
  depth: number;
  kind: SharedSummary['kind'];
  content: string;
  tokenCount: number;
  earliestAt: string;
  latestAt: string;
  descendantCount: number;
  createdAt: string;
  /** its ONE conversation (`summary-subject.ts`); migration 192's state for an older mixed note. */
  subjectKey?: string | null; rebuildState?: string | null;
}

interface SummaryRow {
  id: string;
  agent_id: string;
  depth: number;
  kind: SharedSummary['kind'];
  content: string;
  token_count: number;
  earliest_at: string;
  latest_at: string;
  descendant_count: number;
  created_at: string;
  subject_key?: string | null; rebuild_state?: string | null;
}

function rowToSummary(row: SummaryRow): Summary {
  return {
    id: row.id,
    agentId: row.agent_id,
    depth: row.depth,
    kind: row.kind,
    content: row.content,
    tokenCount: row.token_count,
    earliestAt: row.earliest_at,
    latestAt: row.latest_at,
    descendantCount: row.descendant_count,
    createdAt: row.created_at,
    subjectKey: row.subject_key ?? null, rebuildState: row.rebuild_state ?? null,
  };
}

// ── Create Functions ──

export function createLeafSummary(
  agentId: string,
  content: string,
  tokenCount: number,
  messageIds: string[],
  earliestAt: string,
  latestAt: string,
): Summary {
  const db = getDb();
  const id = `sum_${uuidv4()}`;

  // ONE conversation per leaf (chunks are built per conversation). A writer that hands a mixed chunk anyway gets
  // the truthful `several`, and the log says so.
  const subjectKey = subjectKeyOfIds(messageIds);
  if (subjectKey === SEVERAL_SUBJECTS) logger.error('DEFECT: a leaf summary was handed rows of more than one conversation', { messageCount: messageIds.length }, agentId);
  const lineage = lineageOf(subjectKey);

  const insertSummary = db.prepare(`
    INSERT INTO summaries (id, agent_id, depth, kind, content, token_count, earliest_at, latest_at, descendant_count, conversation_id, a2a_thread_id, subject_key, created_at)
    VALUES (?, ?, 0, 'leaf', ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
  `);

  // `summary_messages.message_id` carries a real foreign key to `messages(id)`. This SELECT form (selecting the id
  // out of `messages`) makes an unresolvable id a link not written rather than a compaction that cannot complete:
  // the summarizer's model call sits BETWEEN reading a chunk and writing it, so a reset_session or the PM prune can
  // delete a named row inside that window. OR IGNORE absorbs a chunk that names the same message twice. Nothing is
  // lost that was not already lost: such a link resolves to nothing, and `descendant_count` (the chunk size) is
  // written above, unaffected.
  const insertLink = db.prepare(`
    INSERT OR IGNORE INTO summary_messages (summary_id, message_id)
      SELECT ?, m.id FROM messages m WHERE m.id = ?
  `);

  const txn = db.transaction(() => {
    insertSummary.run(id, agentId, content, tokenCount, earliestAt, latestAt, messageIds.length, lineage.conversationId, lineage.a2aThreadId, subjectKey);

    for (const messageId of messageIds) {
      insertLink.run(id, messageId);
    }
  });

  txn();

  // Embed at creation so compressed history is reachable by meaning, not only by recency.
  queueEmbedding('summary', id, agentId, content);

  logger.info('Created leaf summary', {
    summaryId: id,
    messageCount: messageIds.length,
    tokenCount,
  }, agentId);

  return {
    id,
    agentId,
    depth: 0,
    kind: 'leaf',
    content,
    tokenCount,
    earliestAt,
    latestAt,
    descendantCount: messageIds.length,
    createdAt: new Date().toISOString(),
    subjectKey, rebuildState: null,
  };
}

// ── Read Functions ──

export function getSummary(id: string): Summary | null {
  const db = getDb();
  const row = db.prepare('SELECT * FROM summaries WHERE id = ?').get(id) as SummaryRow | undefined;
  return row ? rowToSummary(row) : null;
}

export function getSummariesByAgent(agentId: string): Summary[] {
  const rows = getDb().prepare('SELECT * FROM summaries WHERE agent_id = ? ORDER BY earliest_at ASC, id ASC')
    .all(agentId) as SummaryRow[];
  return rows.map(rowToSummary);
}

export function getSummaryChildren(summaryId: string): Summary[] {
  const db = getDb();
  const rows = db.prepare(`
    SELECT s.* FROM summaries s
    INNER JOIN summary_parents sp ON s.id = sp.parent_id
    WHERE sp.summary_id = ?
    ORDER BY s.earliest_at ASC, s.id ASC
  `).all(summaryId) as SummaryRow[];

  return rows.map(rowToSummary);
}

export function getSummarySourceMessages(summaryId: string): Message[] {
  const db = getDb();
  const rows = db.prepare(`
    SELECT message_id FROM summary_messages WHERE summary_id = ?
  `).all(summaryId) as Array<{ message_id: string }>;

  const ids = rows.map(r => r.message_id);
  return getMessagesByIds(ids);
}

export function getDescendantMessages(summaryId: string): Message[] {
  const summary = getSummary(summaryId);
  if (!summary) return [];

  if (summary.kind !== 'condensed') {   // a leaf, or a not-yet-condensed note: its own source rows
    return getSummarySourceMessages(summaryId);
  }

  // For condensed: walk DAG down to leaf summaries, then collect their messages
  const children = getSummaryChildren(summaryId);
  const allMessages: Message[] = [];
  const seenIds = new Set<string>();

  for (const child of children) {
    const descendantMsgs = getDescendantMessages(child.id);
    for (const msg of descendantMsgs) {
      if (!seenIds.has(msg.id)) {
        seenIds.add(msg.id);
        allMessages.push(msg);
      }
    }
  }

  // Sort by the INSERTION key, not the clock: `created_at` is second-granular TEXT, and the undelivered-event
  // re-home pushes a row's clock forward. `rowid` on a Message is `messages.seq` (one keyspace, no ties); clock
  // order is the fallback for a row that reached here without its key.
  allMessages.sort((a, b) => (
    a.rowid != null && b.rowid != null
      ? a.rowid - b.rowid
      : a.createdAt.localeCompare(b.createdAt)
  ));
  return allMessages;
}

// ── Update Functions ──

/** Writes a summary's text; with `was`, only while the row still holds that text. False when nothing was written. */
export function updateSummaryContent(id: string, content: string, tokenCount: number, was?: string): boolean {
  const written = getDb().prepare(`
    UPDATE summaries SET content = ?, token_count = ?, kind = CASE WHEN kind IN ('uncondensed', 'kept_whole') THEN 'leaf' ELSE kind END
     WHERE id = ? AND content = COALESCE(?, content)
  `).run(content, tokenCount, id, was ?? null).changes > 0;

  if (written) logger.info('Updated summary content', { summaryId: id, tokenCount });
  return written;
}

export function deleteSummary(id: string): void {
  const db = getDb();

  const txn = db.transaction(() => {
    db.prepare('DELETE FROM summary_messages WHERE summary_id = ?').run(id);
    db.prepare('DELETE FROM summary_parents WHERE summary_id = ? OR parent_id = ?').run(id, id);
    db.prepare('DELETE FROM summaries WHERE id = ?').run(id);
  });

  txn();

  logger.info('Deleted summary', { summaryId: id });
}

export const PURGED_SUMMARY_TEXT = '[removed by the owner]';

/** The owner removes a summary for good. A real summary keeps its row and links, so its messages still count as
 *  summarised; a not-yet-condensed note held none of the words, so the row goes and its messages are owed again. */
export function purgeSummary(id: string): void {
  getDb().transaction(() => {
    getDb().prepare("DELETE FROM embeddings WHERE source_type = 'summary' AND source_id = ?").run(id);
    if (getSummary(id)?.kind === UNCONDENSED_KIND) { deleteSummary(id); return; }
    withdrawNotesAbove(id);
    updateSummaryContent(id, PURGED_SUMMARY_TEXT, estimateTokens(PURGED_SUMMARY_TEXT));
    keepAsOlderMixed(id);
  })();
}

/** The owner's own words for a note. Each note made from it says what he wrote new, last, so it wins over the old
 *  words above it; when words went without new ones in their place, those notes are withdrawn instead. */
export function editSummary(note: Summary, content: string): void {
  const before = lines(note.content);
  const after = lines(content);
  const lost = before.filter((l) => !after.includes(l));
  const added = after.filter((l) => !before.includes(l));
  const known = bareWords(note.content);
  getDb().transaction(() => {
    writeOwnersText(note, content);
    if (before.join(' ') === after.join(' ') || lost.length + added.length === 0) return;
    if (added.length < lost.length || added.some((l) => bareWords(l).every((w) => known.includes(w)))) {
      withdrawNotesAbove(note.id);
      return;
    }
    const line = `Corrected by the owner on ${renderInstant(Date.now())}; this wins over anything above that says otherwise: ${added.join(' ')}`;
    for (const above of notesAbove(note.id)) writeOwnersText(above, `${above.content}\n\n${line}`);
  })();
}

/** The lines that say something, spacing evened out. */
const lines = (text: string): string[] => text.split('\n').map((l) => l.trim().replace(/\s+/g, ' ')).filter(Boolean);
/** The words without case or punctuation: "Monday," and "Monday." are one word. */
const bareWords = (text: string): string[] => text.toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];

/** Writes a text the older-notes rebuild must not replace, and remakes its vector. */
function writeOwnersText(note: Summary, content: string): void {
  updateSummaryContent(note.id, content, estimateTokens(content));
  keepAsOlderMixed(note.id);
  refreshEmbedding('summary', note.id, note.agentId, content);
}

/** Every joined note made from this one, at any height, but those the owner removed. */
function notesAbove(id: string): Summary[] {
  return (getDb().prepare(`
    WITH RECURSIVE up(id) AS (SELECT summary_id FROM summary_parents WHERE parent_id = ?
      UNION SELECT sp.summary_id FROM summary_parents sp JOIN up ON sp.parent_id = up.id)
    SELECT s.* FROM summaries s JOIN up ON up.id = s.id WHERE s.content != ?
  `).all(id, PURGED_SUMMARY_TEXT) as SummaryRow[]).map(rowToSummary);
}

/** The joined notes made from this one go; the other notes they were made from stand in the view again. */
function withdrawNotesAbove(id: string): void {
  for (const above of notesAbove(id)) deleteSummary(above.id);
}

/** Takes a note out of the older-notes rebuild for good: it stays as written, labelled older mixed notes.
 *  A note nobody labelled yet is marked too, or the nightly labelling would queue it. */
export function keepAsOlderMixed(id: string): void {
  getDb().prepare(`
    UPDATE summaries SET rebuild_state = 'legacy_mixed'
     WHERE id = ? AND (rebuild_state = 'legacy_mixed_rebuild' OR (rebuild_state IS NULL AND subject_key IS NULL))
  `).run(id);
  getDb().prepare('DELETE FROM summary_rebuild_staged WHERE unit_id = ?').run(id);
}

// ── The notes on top ──

/** The agent's top-level notes (none is merged into a higher one), oldest first: what its view may show. */
export function getContextSummaries(agentId: string): Summary[] {
  const rows = getDb().prepare(`
    SELECT s.* FROM summaries s
    WHERE s.agent_id = ? AND s.id NOT IN (SELECT parent_id FROM summary_parents)
    ORDER BY s.earliest_at ASC, s.id ASC
  `).all(agentId) as SummaryRow[];
  return rows.map(rowToSummary);
}

/** The context summaries a turn's view shows: on one kept to a conversation, only those about it. */
export function summariesInView(agentId: string): Summary[] {
  const kept = turnContext(agentId)?.keptTo;
  const all = getContextSummaries(agentId);
  return kept == null ? all : all.filter((s) => s.subjectKey === `conv:${kept}`);
}
