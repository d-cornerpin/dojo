// Model-facing readers of `messages`: one tail query over every lane the agent owns, in insertion order.
// Order by `seq`, not `created_at` (`message-store.rehomeUndeliveredCreatedAt` moves a row's clock forward).
// Anything shown to a person reads the fail-closed `chat_messages` view instead.

import { getDb } from '../db/connection.js';
import { estimateTokensFromChars } from './budget.js';
import type { Message } from '@dojo/shared';
import { deriveOrigin, legacyOriginInputs } from '@dojo/shared';
import { RAISE_TO_OWNER_INTENT } from './origin-intents.js';
import { sessionBoundaryText } from './session-boundary.js';
import { turnContext } from '../agent/turn-context.js';
import { turnBoundary } from '../agent/turn-state.js';

// A look's page and working rows are not part of the conversation.
export const IN_MAIN_VIEW = "(origin_intent IS NULL OR origin_intent NOT IN ('look', 'look_work'))";

// Time columns are epoch-ms INTEGER and SQLite orders INTEGER before TEXT, so a comparison in the old
// TEXT shape silently returns the wrong rows. WRITE with `NOW_MS`, never `datetime('now')`. READ into a
// string with `createdAtText` (the wire type and cached prompt stamp need TEXT). Convert the TEXT side.

/** Epoch-ms for "now", second-granular: the same expression as the `created_at` column DEFAULT. */
export const NOW_MS = "(CAST(strftime('%s','now') AS INTEGER) * 1000)";

/** Project an epoch-ms time column back to the canonical TEXT shape; `col`/`alias` are SQL identifiers
 *  the CALLER supplies from its own literal, never user input. */
export function createdAtText(col = 'created_at', alias = 'created_at'): string {
  return `datetime(${col}/1000,'unixepoch') AS ${alias}`;
}


/** Every loader projects exactly this list, so `rowToMessage` never asks whether a column was selected. */
const SELECT_COLS = `seq, id, agent_id, role, content, token_count, model_id, cost,
  latency_ms, ${createdAtText()}, turn_number, reasoning_content, reasoning_aged_out, lane, channel, source_agent_id,
  a2a_thread_id, a2a_intent, a2a_requires_response, inbound_meta, origin_intent, conversation_id`;

export interface MessageRow {
  seq: number;
  id: string;
  agent_id: string;
  role: string;
  content: string;
  token_count: number | null;
  model_id: string | null;
  cost: number | null;
  latency_ms: number | null;
  created_at: string;
  turn_number: number | null;
  reasoning_content: string | null;
  reasoning_aged_out: number | null;
  lane: string;
  channel: string | null;
  source_agent_id: string | null;
  a2a_thread_id: string | null;
  a2a_intent: string | null;
  a2a_requires_response: number | null;
  inbound_meta: string | null;
  origin_intent: string | null;
  /** `conversations.id`; NULL means not stamped yet, never no conversation. */
  conversation_id: string | null;
}

export function rowToMessage(row: MessageRow): Message {
  // Origin is projected from the stamped `lane` and `channel`, never re-parsed.
  const legacy = legacyOriginInputs(row.lane, row.channel);
  return {
    id: row.id,
    agentId: row.agent_id,
    role: row.role as Message['role'],
    content: row.content,
    tokenCount: row.token_count,
    modelId: row.model_id,
    cost: row.cost,
    latencyMs: row.latency_ms,
    createdAt: row.created_at,
    // The insertion key (`messages.seq`): the vault high-water and compaction's archive filter compare it.
    rowid: row.seq,
    turnNumber: row.turn_number,
    reasoningContent: row.reasoning_content,
    reasoningAgedOut: row.reasoning_aged_out === 1,
    source: legacy.source,
    sourceAgentId: row.source_agent_id,
    a2aThreadId: row.a2a_thread_id,
    a2aIntent: row.a2a_intent,
    a2aRequiresResponse: row.a2a_requires_response,
    inboundMeta: row.inbound_meta,
    conversationId: row.conversation_id,
    origin: deriveOrigin({
      role: row.role as Message['role'],
      content: row.content,
      ...legacy,
      sourceAgentId: row.source_agent_id,
      a2aThreadId: row.a2a_thread_id,
      a2aIntent: row.a2a_intent,
      a2aRequiresResponse: row.a2a_requires_response,
      inboundMeta: row.inbound_meta,
      originIntent: row.origin_intent,
    }),
  };
}


/** The newest `count` rows for an agent, oldest-first, above the session boundary; `pickupSeq` drops user
 *  rows that arrived after the turn picked up. `@boundary` is TEXT and converted at the comparison:
 *  unwrapped, `<integer> >= '<datetime>'` is false for every row and the tail comes back empty. */
export function getRecentMessages(agentId: string, count: number, pickupSeq?: number): Message[] {
  const db = getDb();
  const sessionBoundary = sessionBoundaryText(agentId);
  const params: Record<string, unknown> = { agentId, count };
  const clauses = ['agent_id = @agentId', IN_MAIN_VIEW];
  if (sessionBoundary) { clauses.push('created_at >= (unixepoch(@boundary) * 1000)'); params.boundary = sessionBoundary; }
  if (pickupSeq != null) { clauses.push(NOT_PICKED_UP); Object.assign(params, pickupOf(agentId), { pickupSeq }); }

  const rows = db.prepare(`
    SELECT * FROM (
      SELECT ${SELECT_COLS} FROM messages
       WHERE ${clauses.join(' AND ')}
       ORDER BY seq DESC LIMIT @count
    ) ORDER BY seq ASC
  `).all(params) as MessageRow[];
  return rows.map(rowToMessage);
}

// Written after the turn picked up, a user row is not shown this turn, nor a note raised to the owner, by this turn or an
// earlier try at the same request: read back as the latest reply it turns the next words to the owner. No boundary hides nothing.
const AWAITING_PICKUP = `((role = 'user' AND seq > @pickupSeq) OR (origin_intent IS '${RAISE_TO_OWNER_INTENT}' AND (seq > @pickupSeq
  OR EXISTS (SELECT 1 FROM turns t WHERE t.root_id = @ask AND t.agent_id = messages.agent_id AND t.turn_number = messages.turn_number))))`;
const NOT_PICKED_UP = `NOT (${AWAITING_PICKUP})`;
const pickupOf = (agentId: string): { pickupSeq: number; ask: string | null } => {
  const root = turnContext(agentId)?.root;
  return { pickupSeq: turnBoundary.get(agentId) ?? Number.MAX_SAFE_INTEGER, ask: root?.kind === 'ask' ? root.id : null };
};
const idSet = (rows: unknown): Set<string> => new Set((rows as { id: string }[]).map((row) => row.id));

/** The engine's notes that are a service agent's own work order, the Healer's report and the Dreamer's batch: shown in
 *  that agent's chat, and read whole on its later turns too. */
export const WORK_ORDER_INTENTS: ReadonlySet<string | null> = new Set(['healing_cycle', 'dream_cycle']);

/** The rows the assembler shows only as an EVENTS-lane gist: engine notices and unauthorised person inbound. */
export function shownOnlyAsGist(m: Message): boolean {
  return m.role === 'user' && m.origin?.authorized === false && !(m.origin.kind === 'engine' && WORK_ORDER_INTENTS.has(m.origin.intent));
}

/** Which rows a view shows: on one kept to a conversation, that conversation's, this turn's own and the message
 *  that started the turn. */
export function inKeptView(agentId: string): (row: Pick<Message, 'id' | 'conversationId' | 'turnNumber'>) => boolean {
  const live = turnContext(agentId);
  const kept = live?.keptTo ?? null;
  if (!live || kept === null) return () => true;
  const started = [live.triggerMessageId, live.root?.sourceMessageId];
  return (row) => row.conversationId === kept || started.includes(row.id)
    || (live.turnNumber !== undefined && row.turnNumber === live.turnNumber);
}

// The one answer to "which rows are in view", for recall and for history search. `dropGist` leaves the gist-only
// rows out, so a search hit on one prints its snippet instead of claiming the agent saw the whole text.
export function idsInView(agentId: string, fromSeq = turnContext(agentId)?.viewFromSeq, dropGist = false): Set<string> {
  if (fromSeq === undefined) return new Set();
  const rows = getDb().prepare(`SELECT ${dropGist ? SELECT_COLS : 'id, conversation_id, turn_number'} FROM messages WHERE agent_id = @agentId AND seq >= @fromSeq AND ${NOT_PICKED_UP} AND ${IN_MAIN_VIEW}`)
    .all({ agentId, fromSeq, ...pickupOf(agentId) }) as MessageRow[];
  const shows = inKeptView(agentId);
  const inView = rows.filter((row) => shows({ id: row.id, conversationId: row.conversation_id, turnNumber: row.turn_number }));
  return idSet(dropGist ? inView.filter((row) => !shownOnlyAsGist(rowToMessage(row))) : inView);
}

/** Rows hidden since this turn picked up: not in view yet, and not for recall to show early. */
export const idsAwaitingPickup = (agentId: string): Set<string> => idSet(getDb()
  .prepare(`SELECT id FROM messages WHERE agent_id = @agentId AND ${AWAITING_PICKUP}`).all({ agentId, ...pickupOf(agentId) }));

/** The newest message row of `agentId`, or of every agent when none is named (null: no row yet). */
export const newestMessageSeq = (agentId?: string): number | null => ((agentId
  ? getDb().prepare('SELECT MAX(seq) AS s FROM messages WHERE agent_id = ?').get(agentId)
  : getDb().prepare('SELECT MAX(seq) AS s FROM messages').get()) as { s: number | null }).s;

/** A conversation row: inbound from agents or a person, or an own row of a conversation turn (partial index 218). */
const CONVERSATION_ROW = "((role = 'user' AND lane IN ('a2a', 'owner')) OR subject_kind IN ('conv', 'a2a_thread'))";

const DAY_MS = 24 * 60 * 60 * 1000;

/** The view of an agent whose memory is its board (`memory/pm-view.ts`), oldest-first above the session boundary:
 *  its conversation, front moving in whole blocks (`block` to `2 * block - 1` rows), and the present turn. The
 *  conversation is read from the start of the day a week ago (or its last `block` rows if the week holds fewer), so
 *  the read stays level and its front moves once a day. Given `conversationId`, the tail stays inside that one
 *  conversation: a call's view reads just its call. */
export function boardAgentRows(
  agentId: string, block: number, turnNumber: number | null, triggerId: string | null, conversationId?: string | null,
): { tail: Message[]; present: Message[] } {
  const db = getDb();
  const since = (Math.floor(Date.now() / DAY_MS) - 7) * DAY_MS;
  const params = { agentId, turn: turnNumber, trigger: triggerId, conv: conversationId ?? null, boundary: sessionBoundaryText(agentId), since, block, ...pickupOf(agentId) };
  const where = `agent_id = @agentId AND ${CONVERSATION_ROW} AND ${NOT_PICKED_UP} AND (@conv IS NULL OR conversation_id = @conv)
    AND seq >= MIN(COALESCE((SELECT MIN(seq) FROM messages WHERE agent_id = @agentId AND created_at >= @since), 9e18),
      COALESCE((SELECT seq FROM messages WHERE agent_id = @agentId AND ${CONVERSATION_ROW} ORDER BY seq DESC LIMIT 1 OFFSET @block - 1), 0))
    AND (@boundary IS NULL OR created_at >= (unixepoch(@boundary) * 1000))
    AND (@turn IS NULL OR turn_number IS NOT @turn)`;
  const n = (db.prepare(`SELECT COUNT(*) AS n FROM messages WHERE ${where}`).get(params) as { n: number }).n;
  const skip = Math.max(0, Math.floor((n - block) / block) * block);
  const tail = db.prepare(`
    SELECT ${SELECT_COLS} FROM messages
     WHERE ${where}
     ORDER BY seq LIMIT -1 OFFSET @skip
  `).all({ ...params, skip }) as MessageRow[];
  const present = db.prepare(`
    SELECT ${SELECT_COLS} FROM messages WHERE agent_id = @agentId AND turn_number = @turn AND ${NOT_PICKED_UP}
    UNION
    SELECT ${SELECT_COLS} FROM messages WHERE id = @trigger AND agent_id = @agentId
     ORDER BY seq
  `).all(params) as MessageRow[];
  const shown = new Set(tail.map((r) => r.id));
  return { tail: tail.map(rowToMessage), present: present.filter((r) => !shown.has(r.id)).map(rowToMessage) };
}

export interface SeqRange { fromSeq?: number; throughSeq?: number }

/** This session's rows in no summary of the agent's, oldest first, older than its newest `floorRows` rows (the window
 *  `getRecentMessages` reads, so the tail-to-summary handoff drops and duplicates nothing) and within `range`. The
 *  session's first seq bounds the walk, so the (agent_id, seq) index never reaches rows before it. */
function unsummarised(agentId: string, floorRows: number, range: SeqRange, cols: string): unknown[] {
  const session = 'agent_id = @agentId AND (@boundary IS NULL OR created_at >= (unixepoch(@boundary) * 1000))';
  return getDb().prepare(`
    SELECT ${cols} FROM messages m
     WHERE ${session}
       AND ${IN_MAIN_VIEW}
       AND seq < (SELECT MIN(seq) FROM (SELECT seq FROM messages WHERE ${session} ORDER BY seq DESC LIMIT @floorRows))
       AND seq >= MAX(COALESCE(@from, 0), COALESCE((SELECT MIN(seq) FROM messages
             WHERE agent_id = @agentId AND created_at >= (unixepoch(@boundary) * 1000)), 0))
       AND seq <= COALESCE(@through, 9223372036854775807)
       AND NOT EXISTS (SELECT 1 FROM summary_messages sm JOIN summaries s ON s.id = sm.summary_id
                        WHERE sm.message_id = m.id AND s.agent_id = @agentId)
     ORDER BY seq ASC
  `).all({ agentId, floorRows, boundary: sessionBoundaryText(agentId), from: range.fromSeq ?? null, through: range.throughSeq ?? null });
}

export function getUnsummarisedRows(agentId: string, floorRows: number, range: SeqRange = {}): Message[] {
  return (unsummarised(agentId, floorRows, range, SELECT_COLS) as MessageRow[]).map(rowToMessage);
}

/** The same rows by count and token cost only: a row's text is read only when it has no stored count. */
export function unsummarisedCost(agentId: string, floorRows: number, range: SeqRange): { rows: number; tokens: number } {
  const rows = unsummarised(agentId, floorRows, range, 'token_count, CASE WHEN token_count IS NULL THEN length(content) END AS chars') as
    Array<{ token_count: number | null; chars: number | null }>;
  return { rows: rows.length, tokens: rows.reduce((t, r) => t + (r.token_count ?? estimateTokensFromChars(r.chars ?? 0)), 0) };
}

// The fresh-tail row floor is `getFreshTailCount` (`memory/budget.ts`); `tail-horizon.ts` `rowsLeavingView`
// says which rows above it are owed a summary.

/** Ids to rows in seq order, as the model saw them (how `dag.getSummarySourceMessages` rebuilds a chunk). */
export function getMessagesByIds(ids: string[]): Message[] {
  if (ids.length === 0) return [];
  const db = getDb();
  const placeholders = ids.map(() => '?').join(',');
  const rows = db.prepare(
    `SELECT ${SELECT_COLS} FROM messages WHERE id IN (${placeholders}) ORDER BY seq ASC`,
  ).all(...ids) as MessageRow[];
  return rows.map(rowToMessage);
}


