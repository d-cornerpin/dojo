// Activity: what the agents brought the owner, asked of the stored messages. One rule (`found`) decides for the
// list, the counts, the search, the welcome and the marks; `messages.seen_at` is the only thing kept for it.
import fs from 'node:fs';
import path from 'node:path';
import type { ActivityFile, ActivityFilter, ActivityItem, ActivityPage, ActivitySummary, InboundMeta } from '@dojo/shared';
import { getDb } from '../db/connection.js';
import { getPrimaryAgentId, getSystemServiceAgentIds } from '../config/platform.js';
import { getConfigValue, setConfigValue } from '../config/config-value.js';
import { RAISE_TO_OWNER_INTENT, START_ACK_ORIGIN_INTENT } from '../memory/origin-intents.js';
import { bubble, PERSON_INBOUND, ROW_COLS, ownerWords } from '../tracker/owner-words.js';
import { agentUploadDir } from '../gateway/upload-store.js';
import { sharedFileIdOf } from '../agent/tools/util.js';
import { broadcast } from '../gateway/ws.js';
import { isScreenShareEnabled } from '../screen-share/manager.js';
import { OWNER_ID } from '../work/done/record.js';
import { answeredAt, doneAt, waitsOnOwner, type OwnerTask } from '../work/owner-task.js';
import { OWNER_TASK } from '../work/store.js';

const PAGE = 30;
const GREETED = 'activity_greeted';

/** The parked jobs that went on in a turn of their own, by the record each such turn makes on its task when it starts. */
const JOB_TURNS = `(SELECT json_extract(j.payload, '$.agent_id') AS agent_id, json_extract(j.payload, '$.turn_number') AS turn_number, j.work_id
  FROM work w JOIN work_events j ON j.work_id = w.id AND j.kind = 'claim_turn' AND json_extract(j.payload, '$.how') = 'job' WHERE w.kind = 'task')`;
/** A turn started for a task, by a board wake or as its parked job, that the owner had made, moved or decided before
 *  that turn (turn times are whole seconds). A task the turn only touched does not count. */
const HIS_TASK = `(EXISTS (SELECT 1 FROM work_events v WHERE v.work_id = CASE WHEN e.origin_intent IS 'tracker' THEN e.task_id ELSE j.work_id END
  AND v.actor = @owner AND v.created_at < (unixepoch(t.started_at) + 1) * 1000))`;
/** A turn that answers the owner's own message, or goes on with it, or works a task of his. */
const HIS_TURN = `(t.kind IS 'user' OR t.subject_kind IS 'continuation' OR ${HIS_TASK})`;
/** The turn's last word: its recorded answer, else the last thing it said before it ended. */
const LAST_WORD = `m.id = COALESCE(t.answer_message_id, CASE WHEN t.ended_at IS NOT NULL THEN (SELECT l.id FROM messages l
  WHERE l.agent_id = t.agent_id AND l.turn_number = t.turn_number AND ${bubble('l')} ORDER BY l.seq DESC LIMIT 1) END)`;

/** CROSS JOIN: the messages are read first, by their own small index, never agent by agent. */
const FROM = `messages m CROSS JOIN agents a ON a.id = m.agent_id
  LEFT JOIN conversations c ON c.id = m.conversation_id
  LEFT JOIN turns t ON t.agent_id = m.agent_id AND t.turn_number = m.turn_number
  LEFT JOIN messages e ON t.subject_kind = 'engine_event' AND e.id = t.subject_id
  LEFT JOIN ${JOB_TURNS} j ON t.kind IS NULL AND t.root_kind IS NOT 'occurrence' AND j.agent_id = t.agent_id AND j.turn_number = t.turn_number`;

/** Said on the owner's dashboard; words that went to another channel reached him, or a contact, there. */
const SAID = `(c.channel IS NULL OR c.channel IN ('dashboard', 'voice'))`;

/** Brought to the owner unasked: finished media, a raise, or the last word of work he did not start. A helper's counts
 *  only for a scheduled run, a promise or a background command: the rest it reports to the agent that gave the work. */
const BROUGHT = `(m.origin_intent IS NOT 'look_work' AND m.origin_intent IS NOT '${START_ACK_ORIGIN_INTENT}' AND m.agent_id NOT IN (SELECT value FROM json_each(@system))
  AND (m.subject_kind IS 'delivered' OR m.origin_intent IS '${RAISE_TO_OWNER_INTENT}' OR (NOT ${HIS_TURN} AND ${LAST_WORD}
    AND (m.agent_id = @main OR t.root_kind IS 'occurrence' OR e.origin_intent IN ('promise_due', 'background_command_done')))))`;

/** The turn's answer: the recorded one, or, when the turn died with its process before it
 *  recorded one, the message that closed the request. */
const ANSWER = `(m.id = t.answer_message_id OR (t.answer_message_id IS NULL AND t.exit_reason = 'terminated'
  AND EXISTS (SELECT 1 FROM deliveries d JOIN work w ON w.result_delivery_id = d.id AND w.kind = 'ask'
    WHERE d.agent_id = m.agent_id AND d.turn_number = m.turn_number AND d.message_id = m.id)))`;

/** An answer to the owner in the dashboard that was not before him when it came. */
const MISSED = `(${HIS_TURN} AND ${ANSWER} AND (m.seen_at IS NULL OR m.seen_at > m.created_at))`;

/** In Activity for its own sake, not only for a question it asked him. */
const OWN = `(${SAID} AND (${BROUGHT} OR ${MISSED}))`;
/** What an agent waits on him for (`work/owner-task.ts`), whatever channel it was asked on. */
const ASKS_HIM = 'm.id IN (SELECT value FROM json_each(@asked))';
/** Not seen yet; a message that is here only for its question is not new once that is dealt with. */
const NEW = `(m.seen_at IS NULL AND (${ASKS_HIM} OR ${OWN}))`;
/** Still open: not seen yet, or waiting on him. */
const OPEN = `(${NEW} OR ${ASKS_HIM})`;

type Asked = Parameters<typeof ownerWords>[0];
interface Row {
  id: string; seq: number; agentId: string; agentName: string; status: string; text: string; at: number; seenAt: number | null;
  attachments: string | null; turnNumber: number | null; own: number; his: number; missed: number; askedBy: string | null; asks?: OwnerTask[];
}

/** Said to a contact, not to the owner: what it answers is a trusted sender's message that is not his own. */
function forAContact(r: Row): boolean {
  const asked = r.askedBy === null ? undefined
    : getDb().prepare(`SELECT ${ROW_COLS} FROM messages WHERE id = ? AND ${PERSON_INBOUND}`).get(r.askedBy) as Asked | undefined;
  if (!asked) return false;
  const meta = JSON.parse(asked.inbound_meta ?? '{}') as Partial<InboundMeta>;
  return meta.authorized !== false && ownerWords(asked, 0) === null;
}

/** THE RULE: the messages of Activity, newest first, narrowed by `where` on the message row `m`. */
function* found(where = '1', params: Record<string, unknown> = {}): Generator<Row> {
  const asks = new Map<string, OwnerTask[]>();
  for (const q of waitsOnOwner()) asks.set(q.messageId, [...(asks.get(q.messageId) ?? []), q]);
  const asked = `m.id IN (SELECT root_id FROM work WHERE root_kind = '${OWNER_TASK}')`;   // once, ended or not
  const rows = getDb().prepare(`
    SELECT m.id, m.seq, m.agent_id AS agentId, a.name AS agentName, a.status, m.content AS text, m.created_at AS at,
           m.seen_at AS seenAt, m.attachments, CASE WHEN ${LAST_WORD} OR m.origin_intent IS '${RAISE_TO_OWNER_INTENT}' THEN m.turn_number END AS turnNumber, ${OWN} AS own, (${asked} OR m.origin_intent IS '${RAISE_TO_OWNER_INTENT}') AS his, ${MISSED} AS missed,
           COALESCE(t.source_message_id, CASE WHEN m.root_kind = 'ask' THEN m.root_id END) AS askedBy
      FROM ${FROM}
     WHERE ${bubble('m')} AND (${OWN} OR ${asked}) AND ${where} ORDER BY m.seq DESC`).iterate({ main: getPrimaryAgentId(), asked: JSON.stringify([...asks.keys()]), owner: OWNER_ID, system: JSON.stringify(getSystemServiceAgentIds()), ...params }) as IterableIterator<Row>;
  for (const row of rows) {
    row.asks = asks.get(row.id);
    if (row.his || !forAContact(row)) yield row;
  }
}

/** The files of a message and, for a raise or a turn's last word, of its turn, each once. The same path is the same file; so are
 *  an upload copy and an original of one name and size. `folders` keeps each agent's upload folder for a list of rows. */
function filesOf(r: Row, folders = new Map<string, string>()): ActivityFile[] {
  const made = r.turnNumber === null ? [] : getDb().prepare(`SELECT json_set(payload_json, '$.path', path) FROM turn_artifacts
    WHERE agent_id = ? AND turn_number = ? AND kind <> 'screen' AND json_valid(payload_json) AND (kind <> 'link' OR json_extract(payload_json, '$.url') IS NOT NULL)
    ORDER BY rowid`).pluck().all(r.agentId, r.turnNumber) as string[];
  const files: ActivityFile[] = [];
  const seen: Array<{ path: string; name: string; size?: number }> = [];
  if (!folders.has(r.agentId)) folders.set(r.agentId, agentUploadDir(r.agentId) ?? '');
  const uploads = folders.get(r.agentId)!;
  const copied = (p: string): boolean => path.dirname(p) === uploads;
  for (const f of [...JSON.parse(r.attachments ?? '[]'), ...made.map((p) => JSON.parse(p))] as Array<{ fileId?: string; filename?: string; path: string; url?: string; size?: number; screenShare?: boolean }>) {
    if (f.screenShare) continue;
    const id = f.url ? sharedFileIdOf(f.url) : f.fileId;
    const shared = getDb().prepare('SELECT file_path AS path, filename AS name FROM shared_files WHERE id = ?').get(id ?? '') as { path: string; name: string } | undefined;
    const name = shared?.name ?? f.filename ?? path.basename(f.path);
    // Without a shared id the upload door opens it, from the agent's own folder.
    const at = shared?.path ?? (f.url ? f.path : path.join(uploads, path.basename(f.path)));
    const url = shared ? `/api/upload/download/${id}` : f.url ?? `/api/upload/file/${encodeURIComponent(r.agentId)}/${encodeURIComponent(path.basename(f.path))}`;
    const size = f.size ?? fs.statSync(f.path, { throwIfNoEntry: false })?.size;
    if (seen.some((s) => s.path === f.path || (s.name === name && s.size === size && copied(s.path) !== copied(f.path)))) continue;
    seen.push({ path: f.path, name, size });
    files.push({ name, url, path: at, missing: !fs.existsSync(at) });
  }
  return files;
}

/** The first message of the owner linked to each message said since `oldest`. */
function repliesSince(oldest: number): Map<string, number> {
  const rows = getDb().prepare(`SELECT json_extract(inbound_meta, '$.replyTo.id') AS id, MIN(created_at) AS at FROM messages
    WHERE seq > ? AND role = 'user' AND inbound_meta LIKE '%"replyTo"%' GROUP BY 1`).all(oldest) as Array<{ id: string; at: number }>;
  return new Map(rows.map((r) => [r.id, r.at]));
}

function toItems(rows: Array<{ row: Row; files: ActivityFile[] }>): ActivityItem[] {
  if (rows.length === 0) return [];
  const replied = repliesSince(rows[rows.length - 1].row.seq);
  return rows.map(({ row: r, files }) => ({
    id: r.id, seq: r.seq, agentId: r.agentId, agentName: r.agentName, agentEnded: r.status === 'terminated',
    text: r.text, at: r.at, seen: r.seenAt !== null || !(r.own || r.asks), files,
    // Words that name no message are the reply only where the question alone brought it here.
    repliedAt: replied.get(r.id) ?? (r.own ? null : answeredAt(r.id)), doneAt: doneAt(r.id),
    ...(r.asks && { asks: { questions: r.asks.map((q) => q.question), channel: r.asks[0].channel } }),
    ...r.asks?.filter((q) => q.hand === 'browser').map((q) => ({ browser: { id: q.id, reason: q.question } }))[0],
    ...(r.asks?.some((q) => q.hand === 'mac') && { mac: { live: isScreenShareEnabled() } }),
  }));
}

const count = (where?: string): number => { let n = 0; for (const _ of found(where)) n++; return n; };

/** One page; what waits on the owner always comes whole. */
export function listActivity(p: { filter: ActivityFilter; q: string; before: number | null }): ActivityPage {
  const size = p.filter === 'yours' ? Infinity : PAGE;
  const words = p.q.toLowerCase().split(/\s+/).filter(Boolean);
  const kept: Array<{ row: Row; files: ActivityFile[] }> = [];
  const folders = new Map<string, string>();
  const where = `(@before IS NULL OR m.seq < @before)${p.filter === 'open' ? ` AND ${OPEN}` : p.filter === 'yours' ? ` AND ${ASKS_HIM}` : ''}`;
  for (const row of found(where, { before: p.before })) {
    const files = filesOf(row, folders);
    if (p.filter === 'files' && files.length === 0) continue;
    const said = [row.text, row.agentName, ...files.map((f) => f.name)].join('\n').toLowerCase();
    if (!words.every((w) => said.includes(w))) continue;
    kept.push({ row, files });
    if (kept.length > size) break;
  }
  const items = toItems(kept.slice(0, size));
  return { items, next: kept.length > size ? items[size - 1].seq : null, total: count(), open: count(OPEN) };
}

export function activityItem(id: string): ActivityItem | null {
  return toItems([...found('m.id = @id', { id })].map((row) => ({ row, files: filesOf(row) })))[0] ?? null;
}

export function activitySummary(): ActivitySummary {
  const unread = [...found(NEW)];
  const greeted = Number(getConfigValue(GREETED) ?? 0);
  const welcome = toItems(unread.filter((r) => r.seq > greeted).slice(0, 3).map((row) => ({ row, files: filesOf(row) })));
  return { unread: unread.length, welcome, through: welcome[0]?.seq ?? null };
}

/** Every open dashboard asks again; the frame says nothing itself. */
export const activityChanged = (): void => broadcast({ type: 'activity:changed' });

/** Did this turn leave something in Activity? */
export const turnIsActivity = (agentId: string, turnNumber: number): boolean =>
  [...found('m.agent_id = @agentId AND m.turn_number = @turnNumber', { agentId, turnNumber })].length > 0;

function mark(ids: string[], at: string): void {
  const { changes } = getDb().prepare(`UPDATE messages SET seen_at = ${at} WHERE seen_at IS NULL AND role = 'assistant' AND lane = 'owner'
    AND id IN (SELECT value FROM json_each(?))`).run(JSON.stringify(ids));
  if (changes > 0) activityChanged();
}

/** The owner opened these, or marked them: always later than their own time, so an answer he opened stays in Activity. */
export const markOpened = (ids: string[]): void => mark(ids, `MAX(created_at + 1, ${Date.now()})`);

export const markAllSeen = (through: number): void =>
  markOpened([...found(`${NEW} AND m.seq <= @through`, { through })].map((r) => r.id));

/** These were before the owner. One that did not come in while the page was open counts only as an ordinary answer
 *  that is still the newest message of its chat: what an agent brought unasked stays new until he opens it. */
export function markBeforeHim(ids: string[], live: boolean): void {
  const newest = `m.seq = (SELECT n.seq FROM messages n WHERE n.agent_id = m.agent_id AND n.lane = 'owner' AND n.retired_at IS NULL
    AND n.display_tier = 'user-visible' AND n.display_kind IN ('agent-text', 'fallback', 'user-text') ORDER BY n.seq DESC LIMIT 1)`;
  mark(live ? ids : [...found(`m.id IN (SELECT value FROM json_each(@ids)) AND ${newest}`, { ids: JSON.stringify(ids) })]
    .filter((r) => r.missed).map((r) => r.id), 'created_at');
}

/** The welcome has covered everything up to `through`; the mark only rises, and never past what exists. */
export function markGreeted(through: number): void {
  const newest = getDb().prepare('SELECT COALESCE(MAX(seq), 0) FROM messages').pluck().get() as number;
  const next = Math.min(through, newest);
  if (next > Number(getConfigValue(GREETED) ?? 0)) setConfigValue(GREETED, String(next));
}
