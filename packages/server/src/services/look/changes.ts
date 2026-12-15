// What reached the main agent since the last look, without starting a turn for any of it. Three kinds of row
// count as a change: a person's message that opened no request of its own, a helper's final words that started
// no turn, and a memory made since, each replacement beside the words it replaced. A message the owner said
// never to raise is left out and counted. Everything else is examined once and passed, because a row the
// engine already answered is not news. Each source gets one statement and one window: at most `WINDOW_ROWS`
// rows are read there and at most `MAX_CHANGES` are handed on, so the cursor can always catch up.

import { FINAL_REPLY_SQL, fenceExternal } from '@dojo/shared';
import { getDb } from '../../db/connection.js';
import { getPrimaryAgentId } from '../../config/platform.js';
import { personWords } from '../../tracker/owner-words.js';
import { neverCovering } from '../raise/raises.js';
import { renderInstant } from '../../memory/message-stamp.js';
import type { Cursors } from './state.js';

export interface Change { label: string; ref: string; at: number; line: string; query: string }

const MAX_CHANGES = 25;
const WINDOW_ROWS = 500;

interface ChangeRow {
  seq: number; id: string; content: string; channel: string | null; inbound_meta: string | null;
  sender_id: string | null; sent_at: number; source_agent_id: string | null;
}

/** What the statement hands back: the changes in the window, each carrying the window's end. The driver row the
 *  join keeps when no row of the window is a change has no `seq` of its own, and is dropped before anything reads it. */
type ReadRow = Omit<ChangeRow, 'seq'> & { seq: number | null; window_last: number };

/** The window: the next `WINDOW_ROWS` rows past the cursor, then the changes in them, oldest first.
 *  A person's row counts only when nothing answered it; a helper's row only when no turn served it. The changes
 *  are joined to their own window's end, so the end is reported even when no row in it is a change. */
const CHANGES_SQL = `
  WITH w AS (
    SELECT seq, id, content, channel, inbound_meta, sender_id, sent_at, source_agent_id,
           role, lane, a2a_intent, served_by_turn
    FROM messages WHERE agent_id = @agent AND seq > @fromSeq ORDER BY seq LIMIT ${WINDOW_ROWS}
  )
  SELECT w.seq, w.id, w.content, w.channel, w.inbound_meta, w.sender_id, w.sent_at, w.source_agent_id,
         ends.window_last
  FROM (SELECT COALESCE(MAX(seq), @fromSeq) AS window_last FROM w) ends
  LEFT JOIN w ON (w.role = 'user' AND w.channel IS NOT NULL AND w.source_agent_id IS NULL AND w.lane <> 'events'
                  AND NOT EXISTS (SELECT 1 FROM work k WHERE k.root_kind = 'ask' AND k.root_id = w.id)
                  AND NOT EXISTS (SELECT 1 FROM turns t WHERE t.root_id = w.id OR t.source_message_id = w.id))
       OR (w.role = 'user' AND w.source_agent_id IS NOT NULL AND w.a2a_intent IN (${FINAL_REPLY_SQL})
           AND w.served_by_turn IS NULL)
  ORDER BY w.seq
  LIMIT @limit`;

/** The changes in the window and the cursor the next look starts from: the last change returned when the window
 *  filled, otherwise the window's own end, so a cut between two calls drops nothing. */
function messageChanges(fromSeq: number, limit: number): { rows: ChangeRow[]; lastSeq: number } {
  const read = getDb().prepare(CHANGES_SQL)
    .all({ agent: getPrimaryAgentId(), fromSeq, limit }) as ReadRow[];
  const rows = read.filter((r): r is ReadRow & { seq: number } => r.seq !== null);
  return { rows, lastSeq: rows.length === limit ? rows[rows.length - 1].seq : read[0].window_last };
}

interface MemoryRow { id: string; type: string; content: string; created_at: string; at_ms: number }

/** What the memory statement hands back: the memories past the pair-cursor that live or were replaced, each
 *  carrying the window's end. The driver row the join keeps when no row of the window qualifies has no `id`. */
type MemoryReadRow = Omit<MemoryRow, 'id'> & { id: string | null; window_at: string | null; window_id: string | null };

/** The window: the next `WINDOW_ROWS` memories past the pair (time, id), by creation order alone, then the ones
 *  that live and the ones replaced later, oldest first. A memory hidden for another reason is examined once and
 *  passed, never shown. The window's end is joined in, so it is reported even when no row in it qualifies. */
const MEMORIES_SQL = `
  WITH w AS (
    SELECT id, type, content, is_obsolete, superseded_by, created_at
    FROM vault_entries
    WHERE agent_id = @agent AND created_at >= @vaultAt AND (created_at > @vaultAt OR (created_at = @vaultAt AND id > @vaultId))
    ORDER BY created_at, id LIMIT ${WINDOW_ROWS}
  )
  SELECT w.id, w.type, w.content, w.created_at, unixepoch(w.created_at) * 1000 AS at_ms, ends.window_at, ends.window_id
  FROM (SELECT (SELECT created_at FROM w ORDER BY created_at DESC, id DESC LIMIT 1) AS window_at,
               (SELECT id FROM w ORDER BY created_at DESC, id DESC LIMIT 1) AS window_id) ends
  LEFT JOIN w ON (w.is_obsolete = 0 OR w.superseded_by IS NOT NULL)
  ORDER BY w.created_at, w.id
  LIMIT @free`;

/** The memories past the pair-cursor, in creation order, each carrying the words it replaced, and the cursor
 *  the next look starts from: the last row returned when `free` came back, otherwise the window's own end; an
 *  empty window leaves the cursor where it stands. The old words come from ONE lookup of all returned ids. */
function memoryChanges(free: number, cursors: Cursors): { rows: Array<MemoryRow & { old: string | null }>; vaultAt: string; vaultId: string } {
  if (free === 0) return { rows: [], vaultAt: cursors.vaultAt, vaultId: cursors.vaultId };
  const read = getDb().prepare(MEMORIES_SQL)
    .all({ agent: getPrimaryAgentId(), vaultAt: cursors.vaultAt, vaultId: cursors.vaultId, free }) as MemoryReadRow[];
  const rows = read.filter((r): r is MemoryReadRow & { id: string } => r.id !== null);
  const oldWords = new Map<string, string>();
  if (rows.length > 0) {
    const ids = rows.map((r) => r.id);
    const found = getDb().prepare(
      `SELECT superseded_by, content FROM vault_entries WHERE superseded_by IN (${ids.map(() => '?').join(',')})`,
    ).all(...ids) as Array<{ superseded_by: string; content: string }>;
    for (const r of found) if (!oldWords.has(r.superseded_by)) oldWords.set(r.superseded_by, r.content);
  }
  const last = rows.length === free ? rows[rows.length - 1] : null;
  return {
    rows: rows.map((r) => ({ ...r, old: oldWords.get(r.id) ?? null })),
    vaultAt: last === null ? (read[0].window_at ?? cursors.vaultAt) : last.created_at,
    vaultId: last === null ? (read[0].window_id ?? cursors.vaultId) : last.id,
  };
}

/** Messages first, then the memories in what the 25 leave free, each change in the order it arrived.
 *  `leftOut` counts the messages the owner had said never to raise: their rows are behind the cursor already,
 *  so the next look never examines them again. Labels go on last, so what is shown is numbered without a gap. */
export async function changesSince(cursors: Cursors): Promise<{ changes: Change[]; cursors: Cursors; leftOut: number }> {
  const { rows, lastSeq } = messageChanges(cursors.msgSeq, MAX_CHANGES);
  const pending = rows.map((row) => {
    const person = row.source_agent_id === null;
    const from = row.sender_id ?? '';
    const query = person ? personWords(row) : row.content;
    const line = person
      ? `${renderInstant(row.sent_at)} by ${row.channel} from ${from}, started no turn:\n${fenceExternal(row.channel === 'email' ? 'email' : 'text message', from, query)}`
      : `${renderInstant(row.sent_at)} a helper's result, started no turn: ${row.content.slice(0, 300)}`;
    return { person, change: { label: '', ref: `msg:${row.id}`, at: row.sent_at, line, query } };
  });
  const memories = memoryChanges(MAX_CHANGES - pending.length, cursors);
  const primary = getPrimaryAgentId();
  const changes: Change[] = [];
  let leftOut = 0;
  for (const p of pending) {
    if (p.person && (await neverCovering(primary, [p.change.ref], null))) leftOut += 1;
    else changes.push(p.change);
  }
  changes.push(...memories.rows.map((row) => ({
    label: '', ref: `vault:${row.id}`, at: row.at_ms, query: row.content,
    line: row.old === null
      ? `${renderInstant(row.created_at)} new memory [${row.type}]: ${row.content.slice(0, 300)}`
      : `${renderInstant(row.created_at)} a memory was replaced: ${row.old.slice(0, 200)}; now: ${row.content.slice(0, 200)}`,
  })));
  changes.forEach((c, i) => { c.label = `c${i + 1}`; c.line = `[${c.label}] ${c.line}`; });
  return {
    changes,
    cursors: { ...cursors, msgSeq: lastSeq, vaultAt: memories.vaultAt, vaultId: memories.vaultId },
    leftOut,
  };
}
