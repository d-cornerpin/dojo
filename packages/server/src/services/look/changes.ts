// What reached the main agent since the last look, without starting a turn for any of it. Two kinds of row
// count as a change: a person's message that opened no request of its own, and a helper's final words that
// started no turn. Everything else is examined once and passed, because a row the engine already answered is
// not news. One statement, one window: at most `WINDOW_ROWS` rows are read and at most `MAX_CHANGES` are
// handed on, so the cursor can always catch up.

import { FINAL_REPLY_SQL, fenceExternal } from '@dojo/shared';
import { getDb } from '../../db/connection.js';
import { getPrimaryAgentId } from '../../config/platform.js';
import { personWords } from '../../tracker/owner-words.js';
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

/** One change per row of the window, in the order they arrived. `leftOut` counts the changes the limit held
 *  back: none, because the cursor moves to where the reading stopped and the rest is next look's. */
export async function changesSince(cursors: Cursors): Promise<{ changes: Change[]; cursors: Cursors; leftOut: number }> {
  const { rows, lastSeq } = messageChanges(cursors.msgSeq, MAX_CHANGES);
  const changes: Change[] = rows.map((row) => {
    const from = row.sender_id ?? '';
    const query = row.source_agent_id === null ? personWords(row) : row.content;
    const line = row.source_agent_id === null
      ? `${renderInstant(row.sent_at)} by ${row.channel} from ${from}, started no turn:\n${fenceExternal(row.channel === 'email' ? 'email' : 'text message', from, query)}`
      : `${renderInstant(row.sent_at)} a helper's result, started no turn: ${row.content.slice(0, 300)}`;
    return { label: '', ref: `msg:${row.id}`, at: row.sent_at, line, query };
  });
  changes.forEach((c, i) => { c.label = `c${i + 1}`; c.line = `[${c.label}] ${c.line}`; });
  return { changes, cursors: { ...cursors, msgSeq: lastSeq }, leftOut: 0 };
}
