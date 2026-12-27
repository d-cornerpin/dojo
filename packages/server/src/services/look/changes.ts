// What reached the main agent since the last look, without starting a turn for any of it. The rows that count
// as a change: a person's message that opened no request of its own, a helper's final words that started no
// turn, a memory made since (each replacement beside the words it replaced), a piece of work closed, and a
// contact touched. A message the owner said never to raise is left out and counted. Everything else is
// examined once and passed, because a row the engine already answered is not news. Each source gets one
// statement and one window: at most `WINDOW_ROWS` rows are read there and at most `MAX_CHANGES` are handed on,
// so the cursor can always catch up, and what the last look's own turn did is no change. Beside the rows, the
// owner's stored calendar read is compared with the read the last look saw, so a plan that came or went is a
// change too.

import { FINAL_REPLY_SQL, fenceExternal } from '@dojo/shared';
import { getDb } from '../../db/connection.js';
import { getOwnerName, getPrimaryAgentId } from '../../config/platform.js';
import { personWords } from '../../tracker/owner-words.js';
import { OWNER_TASK } from '../../work/store.js';
import { ENGINE_ID } from '../../work/done/record.js';
import { neverCovering } from '../raise/raises.js';
import { eventStart, sendReachedOwner, storedSnapshot } from '../owner-now.js';
import { renderInstant } from '../../memory/message-stamp.js';
import type { Cursors } from './state.js';

export interface Change { label: string; ref: string; line: string; query: string }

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
 *  A person's row counts only when nothing answered it; a helper's row only when no turn served it and no request
 *  of this agent took it as a piece's answer. The changes are joined to their own window's end, so the end is
 *  reported even when no row in it is a change. */
const CHANGES_SQL = `
  WITH w AS (
    SELECT seq, id, content, channel, inbound_meta, sender_id, sent_at, source_agent_id,
           role, lane, a2a_intent, served_by_turn, a2a_thread_id, a2a_requires_response
    FROM messages WHERE agent_id = @agent AND seq > @fromSeq ORDER BY seq LIMIT ${WINDOW_ROWS}
  )
  SELECT w.seq, w.id, w.content, w.channel, w.inbound_meta, w.sender_id, w.sent_at, w.source_agent_id,
         ends.window_last
  FROM (SELECT COALESCE(MAX(seq), @fromSeq) AS window_last FROM w) ends
  LEFT JOIN w ON (w.role = 'user' AND w.channel IS NOT NULL AND w.source_agent_id IS NULL AND w.lane <> 'events'
                  AND NOT EXISTS (SELECT 1 FROM work k WHERE k.root_kind = 'ask' AND k.root_id = w.id)
                  AND NOT EXISTS (SELECT 1 FROM turns t WHERE t.root_id = w.id OR t.source_message_id = w.id))
       OR (w.role = 'user' AND w.source_agent_id IS NOT NULL AND w.a2a_intent IN (${FINAL_REPLY_SQL})
           AND w.served_by_turn IS NULL
           AND NOT (w.a2a_requires_response IS 0 AND EXISTS (SELECT 1 FROM work p JOIN work j ON j.id = p.parent_id
                     WHERE p.root_kind = 'a2a_thread' AND p.root_id = w.a2a_thread_id AND p.agent_id = @agent
                       AND j.remaining_children IS NOT NULL)))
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

/** When the last finished look's own turn ran, as the statements below take it. */
const lookTimes = ({ lookTurn }: Cursors): { lookFrom: string; lookTo: string } => ({ lookFrom: lookTurn?.from ?? '', lookTo: lookTurn?.to ?? '' });

interface MemoryRow { id: string; type: string; content: string; created_at: string }

/** What the memory statement hands back: the memories past the pair-cursor that live or were replaced, each
 *  carrying the window's end. The driver row the join keeps when no row of the window qualifies has no `id`. */
type MemoryReadRow = Omit<MemoryRow, 'id'> & { id: string | null; superseded_by: string | null; window_at: string | null; window_id: string | null };

/** The window: the next `WINDOW_ROWS` memories past the pair (time, id), by creation order alone, then the ones
 *  that live and the ones replaced later, oldest first. A memory hidden for another reason, or saved while the
 *  last look's own turn ran (the nightly keeper's apart), is examined once and passed, never shown. The window's
 *  end is joined in, so it is reported even when no row in it qualifies. */
const MEMORIES_SQL = `
  WITH w AS (
    SELECT id, type, content, is_obsolete, superseded_by, source, created_at
    FROM vault_entries
    WHERE agent_id = @agent AND created_at >= @vaultAt AND (created_at > @vaultAt OR (created_at = @vaultAt AND id > @vaultId))
    ORDER BY created_at, id LIMIT ${WINDOW_ROWS}
  )
  SELECT w.id, w.type, w.content, w.superseded_by, w.created_at, ends.window_at, ends.window_id
  FROM (SELECT (SELECT created_at FROM w ORDER BY created_at DESC, id DESC LIMIT 1) AS window_at,
               (SELECT id FROM w ORDER BY created_at DESC, id DESC LIMIT 1) AS window_id) ends
  LEFT JOIN w ON (w.is_obsolete = 0 OR w.superseded_by IS NOT NULL)
       AND (w.source IS 'dreamer' OR w.created_at NOT BETWEEN @lookFrom AND @lookTo)
  ORDER BY w.created_at, w.id
  LIMIT @free`;

/** The memories past the pair-cursor, in creation order, each carrying the words it replaced, and the cursor
 *  the next look starts from: the last row returned when `free` came back, otherwise the window's own end; an
 *  empty window leaves the cursor where it stands. The old words come from ONE lookup of all returned ids. */
function memoryChanges(free: number, cursors: Cursors): { rows: Array<MemoryRow & { old: string | null }>; vaultAt: string; vaultId: string } {
  if (free === 0) return { rows: [], vaultAt: cursors.vaultAt, vaultId: cursors.vaultId };
  const read = getDb().prepare(MEMORIES_SQL)
    .all({ agent: getPrimaryAgentId(), vaultAt: cursors.vaultAt, vaultId: cursors.vaultId, free, ...lookTimes(cursors) }) as MemoryReadRow[];
  const rows = read.filter((r): r is MemoryReadRow & { id: string } => r.id !== null);
  const ids = new Set(rows.map((r) => r.id));
  const oldWords = new Map<string, string>();
  if (rows.length > 0) {
    const found = getDb().prepare(
      `SELECT superseded_by, content FROM vault_entries WHERE superseded_by IN (${[...ids].map(() => '?').join(',')})`,
    ).all(...ids) as Array<{ superseded_by: string; content: string }>;
    for (const r of found) if (!oldWords.has(r.superseded_by)) oldWords.set(r.superseded_by, r.content);
  }
  const last = rows.length === free ? rows[rows.length - 1] : null;
  return {
    rows: rows.filter((r) => !ids.has(r.superseded_by ?? '')).map((r) => ({ ...r, old: oldWords.get(r.id) ?? null })),
    vaultAt: last === null ? (read[0].window_at ?? cursors.vaultAt) : last.created_at,
    vaultId: last === null ? (read[0].window_id ?? cursors.vaultId) : last.id,
  };
}

/** A stored event as the reaper writes it: `key` is the title's stored form, a `|`, then the instant it starts. */
interface CalItem { key: string; title: string; startISO: string }

/** The owner's calendar read from its stored row alone. No row, a row that is no snapshot, a read too old to be
 *  about now, nothing connected, or an account that could not be read this pass: null, because an incomplete
 *  read must never be taken for a cancelled event. `until` is how far ahead the read reaches. */
function storedCalendar(now: number): { items: CalItem[]; until?: number; calendars?: string } | null {
  const snap = storedSnapshot(now);
  if (snap === null || snap.connected !== true || snap.failed === true || !Array.isArray(snap.items)) return null;
  const items = snap.items.flatMap((it) => (
    typeof it.key === 'string' && typeof it.title === 'string' && typeof it.startISO === 'string'
      ? [{ key: it.key, title: it.title, startISO: it.startISO }]
      : []
  ));
  return { items, until: snap.until, calendars: snap.calendars };
}

/** The start written behind a key's last `|`, and that start as a line shows it. */
const keyISO = (key: string): string => key.slice(key.lastIndexOf('|') + 1);
const keyStart = (key: string): number => eventStart(keyISO(key));
const shownStart = (iso: string): string | null => (iso.length === 10 ? `${iso}, all day` : renderInstant(iso));

/** What the read holds that the recorded keys do not, then what the recorded keys hold that the read no longer
 *  does while the event is still ahead, as many as are free; the first read, and the first of another set of
 *  calendars, records the calendar, showing nothing.
 *  The keys handed on keep what the read still holds and everything else still ahead, give up what was shown as
 *  gone and take what was shown as new, so a change that found no room waits for the next look instead of being
 *  lost. An unrecorded event starting at or past the reach the keys were last compared with was out of sight of
 *  the last look, not added: its key is recorded without a line. */
function calendarChanges(free: number, cursors: Cursors): { changes: Change[]; moved: Partial<Cursors> } {
  const now = Date.now();
  const read = free === 0 ? null : storedCalendar(now);
  if (read === null) return { changes: [], moved: {} };
  const { items, until, calendars } = read;
  const { calendarKeys, calendarUntil } = cursors;
  if (calendarKeys === null || cursors.calendarSet !== calendars) {
    return { changes: [], moved: { calendarKeys: items.map((it) => it.key), calendarUntil: until, calendarSet: calendars } };
  }
  const inRead = new Set(items.map((it) => it.key));
  const seen = new Set(calendarKeys);
  const unseen = items.filter((it) => !seen.has(it.key));
  const isNew = (it: CalItem): boolean => calendarUntil === undefined || eventStart(it.startISO) < calendarUntil;
  const joined = unseen.filter(isNew).slice(0, free);
  const beyond = unseen.filter((it) => !isNew(it));
  const gone = calendarKeys.filter((k) => !inRead.has(k) && keyStart(k) > now).slice(0, free - joined.length);
  const shownGone = new Set(gone);
  return {
    changes: [
      ...joined.map((it) => ({
        label: '', ref: `cal:${it.key}`, query: it.title,
        line: `${shownStart(it.startISO)}, new on the calendar: ${it.title}`,
      })),
      ...gone.map((key) => {
        const title = key.slice(0, key.lastIndexOf('|'));
        return {
          label: '', ref: `cal:${key}`, query: title,
          line: `gone from the calendar at that time, cancelled or moved (a new time far ahead does not show yet): ${title} (was ${shownStart(keyISO(key))})`,
        };
      }),
    ],
    moved: {
      calendarKeys: [...calendarKeys.filter((k) => inRead.has(k) || (keyStart(k) > now && !shownGone.has(k))), ...[...joined, ...beyond].map((it) => it.key)],
      calendarUntil: until,
    },
  };
}

interface WorkRow {
  id: string; kind: string; state: string; title: string | null; closed_at: number;
  result_channel: string | null; result_recipient: string | null;
}

/** What the work statement hands back: the closures of the window that are shown, each carrying the window's
 *  end. The driver row the join keeps when no row of the window is shown has no `id`. */
type WorkReadRow = Omit<WorkRow, 'id'> & { id: string | null; window_at: number | null; window_id: string | null };

/** The window: the main agent's next `WINDOW_ROWS` closed rows past the pair (closed_at, id), where the leading
 *  `>=` is what gives the closed_at index its starting point; then the task and project rows among them, in
 *  that order, each joined to the delivery it closed on; a question to the owner is no work closed, and what the
 *  agent, or the engine on its doing, closed in the last look's turn is not shown. The window's end is joined in, so it is reported even
 *  when no row of the window is shown. */
const WORK_SQL = `
  WITH w AS (
    SELECT id, kind, root_kind, state, title, closed_at, result_delivery_id
    FROM work
    WHERE agent_id = @agent AND closed_at >= @workClosedAt
          AND (closed_at > @workClosedAt OR (closed_at = @workClosedAt AND id > @workId))
    ORDER BY closed_at, id LIMIT ${WINDOW_ROWS}
  )
  SELECT w.id, w.kind, w.state, w.title, w.closed_at, d.channel AS result_channel, d.recipient_id AS result_recipient,
         ends.window_at, ends.window_id
  FROM (SELECT (SELECT closed_at FROM w ORDER BY closed_at DESC, id DESC LIMIT 1) AS window_at,
               (SELECT id FROM w ORDER BY closed_at DESC, id DESC LIMIT 1) AS window_id) ends
  LEFT JOIN w ON w.kind IN ('task', 'project') AND w.root_kind <> '${OWNER_TASK}'
       AND NOT (datetime(w.closed_at / 1000, 'unixepoch') BETWEEN @lookFrom AND @lookTo AND EXISTS (SELECT 1 FROM work_events e
                 WHERE e.work_id = w.id AND e.kind = 'transition' AND e.created_at = w.closed_at AND e.actor IN (@agent, @engine)))
  LEFT JOIN deliveries d ON d.id = w.result_delivery_id
  ORDER BY w.closed_at, w.id
  LIMIT @free`;

/** The closures past the pair-cursor, oldest first, and the cursor the next look starts from: the pair of the
 *  last shown row when `free` came back, otherwise the window's own end; an empty window leaves it standing. */
function workChanges(free: number, cursors: Cursors): { rows: WorkRow[]; workClosedAt: number; workId: string } {
  if (free === 0) return { rows: [], workClosedAt: cursors.workClosedAt, workId: cursors.workId };
  const read = getDb().prepare(WORK_SQL)
    .all({ agent: getPrimaryAgentId(), workClosedAt: cursors.workClosedAt, workId: cursors.workId, free, engine: ENGINE_ID, ...lookTimes(cursors) }) as WorkReadRow[];
  const rows = read.filter((r): r is WorkReadRow & { id: string } => r.id !== null);
  const last = rows.length === free ? rows[rows.length - 1] : null;
  return {
    rows,
    workClosedAt: last === null ? (read[0].window_at ?? cursors.workClosedAt) : last.closed_at,
    workId: last === null ? (read[0].window_id ?? cursors.workId) : last.id,
  };
}

interface ContactRow {
  id: string; display_name: string; company: string | null; role: string | null;
  created_at: string; updated_at: string;
}

/** The statement for the contacts touched since the pair (updated_at, id), oldest touch first; the leading `>=`
 *  lets the updated_at index start at the cursor. A touch the creation stamp agrees with made the contact; `own` is
 *  the agent's own touch in the last look's turn. */
const CONTACTS_SQL = `
  SELECT id, display_name, company, role, created_at, updated_at,
         (last_updated_by_agent_id IS @agent AND datetime(updated_at) BETWEEN @lookFrom AND @lookTo) AS own
  FROM contacts
  WHERE updated_at >= @contactAt AND (updated_at > @contactAt OR (updated_at = @contactAt AND id > @contactId))
  ORDER BY updated_at, id
  LIMIT @free`;

/** The touched contacts, the look's own touches left out, and the cursor the next look starts from: the pair of
 *  the last row read, unchanged when none. */
function contactChanges(free: number, cursors: Cursors): { rows: ContactRow[]; contactAt: string; contactId: string } {
  if (free === 0) return { rows: [], contactAt: cursors.contactAt, contactId: cursors.contactId };
  const rows = getDb().prepare(CONTACTS_SQL)
    .all({ agent: getPrimaryAgentId(), contactAt: cursors.contactAt, contactId: cursors.contactId, free, ...lookTimes(cursors) }) as Array<ContactRow & { own: number }>;
  const last = rows[rows.length - 1];
  return { rows: rows.filter((r) => r.own === 0), contactAt: last?.updated_at ?? cursors.contactAt, contactId: last?.id ?? cursors.contactId };
}

/** Messages first, then the memories, the calendar, the closed work and the touched contacts in what the 25
 *  leave free, each change in the order it arrived.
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
    return { person, change: { label: '', ref: `msg:${row.id}`, line, query } };
  });
  const memories = memoryChanges(MAX_CHANGES - pending.length, cursors);
  const afterMemories = MAX_CHANGES - pending.length - memories.rows.length;
  const calendar = calendarChanges(afterMemories, cursors);
  const afterCalendar = afterMemories - calendar.changes.length;
  const work = workChanges(afterCalendar, cursors);
  const contacts = contactChanges(afterCalendar - work.rows.length, cursors);
  const primary = getPrimaryAgentId();
  const changes: Change[] = [];
  let leftOut = 0;
  for (const p of pending) {
    if (p.person && (await neverCovering(primary, [p.change.ref], null))) leftOut += 1;
    else changes.push(p.change);
  }
  changes.push(...memories.rows.map((row) => ({
    label: '', ref: `vault:${row.id}`, query: row.content,
    line: row.old === null
      ? `${renderInstant(row.created_at)} new memory [${row.type}]: ${row.content.slice(0, 300)}`
      : `${renderInstant(row.created_at)} a memory was replaced: ${row.old.slice(0, 200)}; now: ${row.content.slice(0, 200)}`,
  })));
  changes.push(...calendar.changes);
  const toHim = sendReachedOwner();
  changes.push(...work.rows.map((row) => ({
    label: '', ref: `work:${row.id}`, query: row.title ?? '',
    line: `${renderInstant(row.closed_at)} ${row.kind} ${row.state}: ${row.title}`
      + (row.result_channel !== null && toHim(row.result_channel, row.result_recipient)
        ? ` (already reported to ${getOwnerName()})` : ''),
  })));
  changes.push(...contacts.rows.map((row) => {
    const whom = `${row.display_name}${row.company === null ? '' : `, ${row.company}`}${row.role === null ? '' : `, ${row.role}`}`;
    return {
      label: '', ref: `contact:${row.id}`, query: whom,
      line: `${renderInstant(row.updated_at)} contact ${row.created_at === row.updated_at ? 'new' : 'changed'}: ${whom}`,
    };
  }));
  changes.forEach((c, i) => { c.label = `c${i + 1}`; c.line = `[${c.label}] ${c.line}`; });
  return {
    changes,
    cursors: {
      ...cursors, ...calendar.moved, msgSeq: lastSeq, vaultAt: memories.vaultAt, vaultId: memories.vaultId,
      workClosedAt: work.workClosedAt, workId: work.workId, contactAt: contacts.contactAt, contactId: contacts.contactId,
    },
    leftOut,
  };
}
