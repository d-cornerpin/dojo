// Settlement authority for owner asks: ONE function (`settleAsk`) decides whether an ask is settled. An ask
// closes only against a DELIVERED delivery in its own conversation, or to another address of its contact, that
// the ask entered the model's context before, and only if the row has no unresolved delegation. With no qualifying delivery it goes `open`,
// never left `claimed`. Ambiguous evidence errs toward serving the ask again, never toward silence. A turn
// that ran a non-idempotent tool and delivered nothing still hands its ask back (`handBackAsk`), so the
// re-serve may repeat that call (the reason names the turn).
// The wrappers below carry scope only; the join and async arms are the same rule.

import { getDb } from '../db/connection.js';
import { dueAfterCut, handBackCauseOf, turnExitReason } from './exit-attribution.js';
import { createLogger } from '../logger.js';
import { TERMINAL_JOB_STATUS_SQL } from '../services/media-job-status.js';
import { turnContext } from '../agent/turn-context.js';
import { onTaskEnded } from './task-ended.js';
import { actedFor, requestsTakenUpBy, servedBy } from './task-turns.js';
import { handedInExpr, handInFieldExpr, heldByOwnerSql, sqlTime, workedNowSql } from './tracker-view.js';
import { delegatedRelayEvidence, turnEndedInModelSilence } from './delegated-relay-evidence.js';
import { markServedByRowid, recordServingTurnByRowid } from '../memory/message-store.js';
// Imported from the leaf: `NOT_A_START_ACK` reads it at module scope, and `message-store` reaches this
// file through its own graph, so importing it from there could read it before it is initialized.
import { START_ACK_ORIGIN_INTENT } from '../memory/origin-intents.js';
import { afterCommit, withUnit } from '../db/unit.js';
import { relayPiecesWhole } from '../agent/a2a-transport.js';
import { tellGaveUp } from '../agent/v2/gave-up-line.js';
import { broadcast } from '../gateway/ws.js';
import { announceAgentLiveWork, serveLater } from '../agent/v2/serve-later.js';
import { recordFloorGhost } from '../agent/v2/floor-ghost.js';
import { ownerWords, ROW_COLS } from '../tracker/owner-words.js';
import { recipientIdsMatch } from '../agent/recipient-identity.js';
import { isOwnerOn } from '../services/owner-on.js';
import {
  abandonedBySql, appendWorkEvent, jobOfPieceSql, askIdForMessage, claimAsk, claimingTurnOf, failJoinClosed, firstServedAt, isTerminal, joinState,
  resolveCommitment, SETTLED_BY_SILENCE, stampClaimingTurn, transition,
  type WorkState,
} from './store.js';

const logger = createLogger('ask-settlement');

/** Tools whose delivery is not an answer. */
export const NON_ANSWERING_DELIVERY_TOOLS = new Set(['engine-ack', 'cannot-run', 'gave-up', 'download-links', 'raise']);

/** `display_kind`s whose delivery is not a reply: a tool-call chip (`tool-turn`) and a `working-note`.
 *  Keyed on the delivery's own message row, so a send with no message id is untouched. */
export const NON_ANSWERING_DISPLAY_KINDS = ['tool-turn', 'working-note'] as const;

/** The tool the engine records when it relays a delegated answer to the owner; no model can call it.
 *  Declared above the predicates because `NOT_A_SUPERSEDED_BUBBLE` reads it at module scope.
 *  `a2a-join-failed` (a no-answer notice) and `a2a-join-late` (it has its own arm) are absent on purpose. */
export const ENGINE_JOIN_RELAY_TOOLS = new Set(['a2a-join-relay']);

/** A reply to the request `w` is on its way: a queued answering row of the turn that claimed it, in its
 *  conversation, or one that carries it as its `joinId` (a relay). A start line alone is not a reply. */
export const REPLY_IN_FLIGHT =
  `EXISTS (SELECT 1 FROM deliveries rf WHERE rf.outcome = 'pending' AND rf.payload_json IS NOT NULL
      AND json_valid(rf.payload_json) AND rf.tool NOT IN (${[...NON_ANSWERING_DELIVERY_TOOLS].map((t) => `'${t}'`).join(', ')})
      AND ((rf.agent_id = w.agent_id AND rf.turn_number = w.claimed_by_turn AND rf.conversation_id = w.conversation_id)
           OR json_extract(rf.payload_json, '$.joinId') = w.id))`;

/** A request closes only on a row of its own channel; a dashboard, voice or phone request (live) also on the
 *  dashboard copy of its reply. Over the delivery `d`. */
export const CHANNEL_MATCHES =
  `EXISTS (SELECT 1 FROM conversations cm WHERE cm.id = d.conversation_id
      AND (cm.channel IN ('dashboard', 'voice', 'phone') OR cm.channel = d.channel))`;

export function replyInFlight(askId: string): boolean {
  return getDb().prepare(`SELECT 1 FROM work w WHERE w.id = ? AND ${REPLY_IN_FLIGHT}`).get(askId) !== undefined;
}

/** Why a helper's answer went back to the agent: its first answer, one after the request failed, or a correction. */
export type PutBackKind = 'compile' | 'late' | 'update';

/** The newest time this request's delegated answer went back to the agent (a `compile_resolved` event with a kind). */
export function newestPutBack(askId: string): { id: number; kind: PutBackKind; evidence: string | null } | null {
  return (getDb().prepare(
    `SELECT id, json_extract(payload, '$.kind') AS kind, json_extract(payload, '$.evidence') AS evidence FROM work_events
      WHERE work_id = ? AND kind = 'compile_resolved' AND json_extract(payload, '$.kind') IS NOT NULL ORDER BY id DESC LIMIT 1`,
  ).get(askId) as { id: number; kind: PutBackKind; evidence: string | null } | undefined) ?? null;
}

/** The request has a put-back that turn `turn` was not shown (no `pieces_shown` of that turn names it). */
function notShownNewestPutBack(askId: string, turn: number): boolean {
  const putBack = newestPutBack(askId);
  return putBack !== null && !getDb().prepare(`SELECT 1 FROM work_events WHERE work_id = ? AND kind = 'audit' AND json_extract(payload, '$.put_back_id') = ?
      AND json_extract(payload, '$.marker') = 'pieces_shown' AND json_extract(payload, '$.turn') = ?`).get(askId, putBack.id, turn);
}

/** The steer carrying this request's pieces reached turn `turn`'s model call. */
export function recordPiecesShown(askId: string, agentId: string, turn: number, putBackId: number): void {
  appendWorkEvent(askId, 'audit', agentId, { marker: 'pieces_shown', turn, put_back_id: putBackId });
}

/** Where in the lifecycle the question is asked; it selects the no-evidence tie-break. `join` and `async`
 *  differ in evidence: the delivery must postdate `join_complete`, or be a background job's result. */
export type SettlementMoment = 'delivery' | 'finalize' | 'boot' | 'join' | 'async';

export type AskSettlementVerdict = 'closed' | 'held' | 'reopened' | 'unchanged';

export interface AskSettlementOutcome {
  workId: string;
  verdict: AskSettlementVerdict;
  deliveryId: string | null;
  detail: string;
}

export interface SettlementContext extends TurnEnd {
  agentId: string;
  turnNumber: number | null;
  at: SettlementMoment;
  /** The ask's own message row; settling stamps `messages.served_by_turn` with it as part of closing. */
  rowid?: number | null;
  actorId?: string | null;
  /** The agent NAMED this inherited ask answered (`kept` through the tracker door); the engine checks it. */
  inheritedKept?: true;
  /** JOIN MOMENT ONLY: the delivery the relay just recorded; it is still checked against the evidence. */
  deliveryId?: string | null;
  reason?: string;
  /** JOIN MOMENT ONLY: selects the delivery boundary. `compiled` and `engine-relay` (named apart for the
   *  `compile_resolved` record): children settled, delivery postdates `join_complete`. `late-answer`: the
   *  join failed closed, so the boundary is the ask's arrival; `failed -> open` guards exactly-once. */
  basis?: 'compiled' | 'engine-relay' | 'late-answer';
  /** FINALIZE ONLY: the ask's message only declined or acknowledged, so the model's silence settles it. */
  askedNothing?: boolean;
}

/** How the turn ended, beyond its exit word: the provider's reset it met, whether a cut is served again at once, paid calls before it, the task it parked its job on,
 *  whether a parked job started it, the command it left running so that its person heard a line, whether its required reply came back empty, whether silence answers it, whether a Dojo box asked. */
export interface TurnEnd {
  retryAt?: number | null; againAtOnce?: boolean; paidBeforeLimit?: boolean; parkedTask?: string | null; commandOut?: string; jobTurn?: boolean; forcedEmpty?: boolean;
  silenceAllowed?: boolean; peerBox?: boolean;
}

interface AskRow {
  id: string;
  agent_id: string;
  kind: string;
  state: WorkState;
  conversation_id: string | null;
  opened_at: number;
  root_id: string;
  remaining_children: number | null;
  compile_pending: number;
  claimed_by_turn: number | null;
  result_delivery_id: string | null;
}

function readAsk(workId: string): AskRow | undefined {
  return getDb().prepare(
    `SELECT id, agent_id, kind, state, conversation_id, opened_at, root_id,
            remaining_children, compile_pending, claimed_by_turn, result_delivery_id
       FROM work WHERE id = ?`,
  ).get(workId) as AskRow | undefined;
}

/** What turn `turn` delivered to any address of the contact who wrote in `conversationId`, as a JSON list of delivery ids: an
 *  answer there is an answer, and each stays filed where it was sent. A Teams send names a chat, so its person is that chat's.
 *  Empty for the owner, whose own rule stands. */
export function sentToSameContact(agentId: string, turn: number, conversationId: string): string {
  const asker = getDb().prepare('SELECT channel, counterparty_id AS id FROM conversations WHERE id = ?').get(conversationId) as { channel: string; id: string | null } | undefined;
  if (!asker?.id || asker.id === 'owner' || isOwnerOn(asker.channel, asker.id)) return '[]';
  const sent = getDb().prepare(
    `SELECT d.id, d.recipient_id AS recipient, c.counterparty_id AS person FROM deliveries d
       LEFT JOIN conversations c ON c.id = d.conversation_id AND c.channel = 'teams' AND d.channel = 'teams'
      WHERE d.agent_id = ? AND d.turn_number = ? AND d.outcome = 'delivered' AND d.channel <> 'a2a'`,
  ).all(agentId, turn) as Array<{ id: string; recipient: string | null; person: string | null }>;
  return JSON.stringify(sent.filter((d) => [d.recipient, d.person].some((to) => to !== null && recipientIdsMatch(asker.id, to))).map((d) => d.id));
}

/** The evidence: a delivered send in the ask's own conversation, or to another address of its contact, on the
 *  adjudicated turn, written after the ask was in that turn's view. */
function qualifyingDelivery(
  ask: AskRow, turnNumber: number | null,
): { id: string; tool: string } | null {
  if (turnNumber == null || ask.conversation_id == null) return null;
  const excluded = [...NON_ANSWERING_DELIVERY_TOOLS];
  return (getDb().prepare(
    `SELECT d.id AS id, d.tool AS tool FROM deliveries d
      WHERE d.agent_id = ? AND d.turn_number = ?
        AND ((d.conversation_id = ? AND ${CHANNEL_MATCHES}) OR d.id IN (SELECT value FROM json_each(?)))
        AND d.outcome = 'delivered'
        AND d.tool NOT IN (${excluded.map(() => '?').join(', ')})
        AND ${NOT_A_TOOL_CHIP}
        AND ${NOT_A_SUPERSEDED_BUBBLE}
        AND ${NOT_A_START_ACK}
        AND ${IN_VIEW_BEFORE_THIS_DELIVERY}
      ORDER BY d.created_at DESC, d.rowid DESC LIMIT 1`,
  ).get(ask.agent_id, turnNumber, ask.conversation_id, sentToSameContact(ask.agent_id, turnNumber, ask.conversation_id), ...excluded, ask.root_id, ask.id) as
    { id: string; tool: string } | undefined) ?? null;
}

/** The same evidence read, exported for `ask-remediation.ts` (terminal rows `settleAsk` refuses). */
export function askAnswerEvidence(
  workId: string, turnNumber: number | null,
): { id: string; tool: string } | null {
  const ask = readAsk(workId);
  if (!ask || ask.kind !== 'ask') return null;
  return qualifyingDelivery(ask, turnNumber);
}

/** SQL fragment shared by the delivery and join arms; literal so it prepares under the conformance walk. */
const NOT_A_TOOL_CHIP =
  `NOT EXISTS (SELECT 1 FROM messages m WHERE m.id = d.message_id AND m.display_kind IN (${
    NON_ANSWERING_DISPLAY_KINDS.map((k) => `'${k}'`).join(', ')}))`;

/** After the serving turn ends, the only model bubble that can be the receipt is the one the turn names its
 *  answer (`turns.answer_message_id`). Not reached: sends with no message row, the engine's join relay, and
 *  turns still running or `terminated`. */
const NOT_A_SUPERSEDED_BUBBLE =
  `NOT EXISTS (
     SELECT 1 FROM messages mb
       JOIN turns tb ON tb.agent_id = d.agent_id AND tb.turn_number = d.turn_number
      WHERE mb.id = d.message_id
        AND mb.role = 'assistant' AND mb.display_kind = 'agent-text'
        AND d.tool NOT IN (${[...ENGINE_JOIN_RELAY_TOOLS].map((t) => `'${t}'`).join(', ')})
        AND tb.ended_at IS NOT NULL AND tb.exit_reason IS NOT 'terminated'
        AND (tb.answer_message_id IS NULL OR tb.answer_message_id <> d.message_id))`;

/** A start-ack is not an answer. The engine marks it with `origin_intent` (`START_ACK_ORIGIN_INTENT`), so
 *  this holds at delivery time with no turn record. Refusing it cannot park the ask: it stays `claimed`
 *  until the real answer closes it, or the boot arms hand it back open. */
export const NOT_A_START_ACK =
  `NOT EXISTS (SELECT 1 FROM messages ma WHERE ma.id = d.message_id
                 AND ma.origin_intent = '${START_ACK_ORIGIN_INTENT}')`;

/** Every delivery tool the engine writes rather than the agent. An unscoped door crossing is written as
 *  `<channel>-door` and excluded by pattern in the read. */
export const ENGINE_SENT_TOOLS: ReadonlySet<string> = new Set([
  ...NON_ANSWERING_DELIVERY_TOOLS, ...ENGINE_JOIN_RELAY_TOOLS, 'a2a-join-failed', 'a2a-join-late',
  'alert', 'owner-card', 'owner-close', 'oobe-welcome', 'healer-approval', 'busy-ack',
]);

/** The `audit` marker the inherited-backlog park writes (`work/inherited-backlog.ts`); read here. */
export const INHERITED_BACKLOG_MARKER = 'inherited_backlog';

/** `seq` is the place in the chat of the row that shows the answer, or of its turn's; null when neither has one. */
interface AnswerRow { id: string; tool: string; turn: number | null; request: string | null; words: string | null; seq: number | null; at: string }

/** A real answer the agent delivered in `conversationId` since `notBefore` (no turn match): never an
 *  engine-sent row, a chip or a start-ack; `isFor` narrows it to one request's (`request` is the one it is labelled with). */
export function realAnswerInConversationSince(
  agentId: string, conversationId: string | null, notBefore: string, isFor: (d: AnswerRow) => boolean = () => true,
): AnswerRow | null {
  if (conversationId == null) return null;
  const excluded = [...ENGINE_SENT_TOOLS];
  const newestFirst = getDb().prepare(
    `SELECT d.id AS id, d.tool AS tool, d.turn_number AS turn, d.created_at AS at,
            COALESCE((SELECT m.root_id FROM messages m WHERE m.id = d.message_id AND m.root_kind = 'ask'), CASE WHEN d.root_kind = 'ask' THEN d.root_id END) AS request,
            COALESCE(CASE WHEN json_valid(d.payload_json) THEN json_extract(d.payload_json, '$.text') END, (SELECT m.content FROM messages m WHERE m.id = d.message_id)) AS words,
            (SELECT m.seq FROM messages m WHERE m.id = COALESCE(d.message_id, (SELECT t.answer_message_id FROM turns t WHERE t.agent_id = d.agent_id AND t.turn_number = d.turn_number))) AS seq
       FROM deliveries d
      WHERE d.agent_id = ? AND d.conversation_id = ? AND d.outcome = 'delivered'
        AND d.tool NOT IN (${excluded.map(() => '?').join(', ')})
        AND d.tool NOT LIKE '%-door' AND ${NOT_A_TOOL_CHIP} AND ${NOT_A_START_ACK} AND ${CHANNEL_MATCHES}
        AND d.created_at >= ?
      ORDER BY d.created_at DESC, d.rowid DESC`,
  ).iterate(agentId, conversationId, ...excluded, notBefore) as IterableIterator<AnswerRow>;
  for (const d of newestFirst) if (isFor(d)) return d;
  return null;
}

function inheritedParkedAt(workId: string): string | null {
  const r = getDb().prepare(
    `SELECT created_at AS at FROM work_events WHERE work_id = ? AND kind = 'audit'
       AND json_extract(payload, '$.marker') = ? ORDER BY id DESC LIMIT 1`,
  ).get(workId, INHERITED_BACKLOG_MARKER) as { at: number } | undefined;
  return r ? sqlTime(r.at) : null;
}
const JOB_HOLD_REASON = 'held: its job is still running';
const COMMAND_HOLD_REASON = 'held: a command it started still runs; its result is the answer';
/** When the request was held on its job and the task it names, or for `reason` and what that names, if that hold is its latest transition. */
export function heldSince(workId: string, reason = JOB_HOLD_REASON): { at: string; task: string | null } | null {
  const r = getDb().prepare(`SELECT created_at AS at, json_extract(payload, '$.reason') AS why, json_extract(payload, '$.evidence_ref') AS task
    FROM work_events WHERE work_id = ? AND kind = 'transition' ORDER BY id DESC LIMIT 1`)
    .get(workId) as { at: number; why: string | null; task: string | null } | undefined;
  return r?.why?.startsWith(reason) ? { at: sqlTime(r.at), task: r.task } : null;
}

/** Is task `id` still open, and is it parked (a due time set)? */
function taskNow(id: string): { open: boolean; parked: boolean } {
  const r = getDb().prepare('SELECT state, next_attempt_at AS due FROM work WHERE id = ?').get(id) as { state: WorkState; due: number | null } | undefined;
  return { open: !!r && !isTerminal(r.state), parked: r?.due != null };
}

/** The ask was in the delivery's turn's view before the delivery was written: its root was at or below the turn's
 *  pick-up, or the turn was re-prompted with it (`recordOwedInterruptSubjects`), and the delivery came after every
 *  such re-prompt (rowid high-water; a `spokenOnly` mark voids only voice bursts). Refusing one cannot park the ask:
 *  finalize hands it back open. */
const IN_VIEW_BEFORE_THIS_DELIVERY =
  `(SELECT COALESCE(SUM(d.rowid <= json_extract(oi.payload, '$.deliveryHighWater')
                        AND (json_extract(oi.payload, '$.spokenOnly') IS NULL OR d.tool = 'speech-out')), 0) = 0
           AND (COUNT(*) > 0
                OR EXISTS (SELECT 1 FROM turns tv JOIN messages mv ON mv.id = ?
                            WHERE tv.agent_id = d.agent_id AND tv.turn_number = d.turn_number AND mv.seq <= tv.pickup_seq))
      FROM work_events oi
     WHERE oi.work_id = ? AND oi.kind = 'owed_interrupt' AND json_extract(oi.payload, '$.turnNumber') = d.turn_number)`;

/** The owed-interrupt receipt, written here because `work/` is the spine's single writer and read by the
 *  narrowing above. Best-effort: an owed message with no ask row is skipped; a failure must not cost
 *  the re-prompt. */
export function recordOwedInterruptSubjects(
  agentId: string, owedMessageIds: readonly string[], turnNumber: number, spokenOnly?: true,
): void {
  if (owedMessageIds.length === 0) return;
  const db = getDb();
  const water = (db.prepare(
    'SELECT COALESCE(MAX(rowid), 0) AS water FROM deliveries WHERE agent_id = ?',
  ).get(agentId) as { water: number }).water;
  for (const messageId of owedMessageIds) {
    const workId = askIdForMessage(messageId);
    const exists = db.prepare('SELECT 1 FROM work WHERE id = ?').get(workId);
    if (!exists) continue;
    appendWorkEvent(workId, 'owed_interrupt', 'engine', { turnNumber, deliveryHighWater: water, spokenOnly });
    logger.info('owed mid-turn ask recorded on its own ledger: this turn\'s earlier deliveries are not its answer', {
      agentId, workId, turnNumber, deliveryHighWater: water,
    }, agentId);
  }
}

/** Is the receipt a bubble the finished turn does not call its answer? Same fragment as the evidence. */
function receiptIsASupersededBubble(ask: AskRow, turnNumber: number | null): boolean {
  if (turnNumber == null || ask.result_delivery_id == null) return false;
  return getDb().prepare(
    `SELECT 1 AS hit FROM deliveries d
      WHERE d.id = ? AND d.agent_id = ? AND d.turn_number = ?
        AND NOT (${NOT_A_SUPERSEDED_BUBBLE}) LIMIT 1`,
  ).get(ask.result_delivery_id, ask.agent_id, turnNumber) !== undefined;
}

// THE ONE COUNTER: the row's `audit` events with their cause (none = silence). Past its group's bound an ask is held
// `blocked`: owed and visible, out of the open queue, and the owner is told once on its own record.

export const MAX_ASK_RE_SERVES = 3;
export const MAX_ENGINE_HAND_BACKS = 5;
const WAIT_FIRST_MS = 60_000;

// 'wait': the provider's own reset, never counted; 'free': an exit that was nobody's failure (preempt, budget, a stop
// that ended nothing), re-opened at once and never counted.
export type HandBackCause = 'silence' | 'cut' | 'crash' | 'wait' | 'free';
const COUNTED_CAUSES = { silence: "'silence'", engine: "'cut', 'crash'", result: "'result'" } as const;

/** The `audit` marker the counter counts. */
export const RE_SERVE_MARKER = 'ct0_ask_re_served';

/** How many hand-backs of this group the row has already spent. A COUNT over the log. */
function reServesSpent(workId: string, group: keyof typeof COUNTED_CAUSES): number {
  try {
    return (getDb().prepare(
      `SELECT COUNT(*) AS n FROM work_events
        WHERE work_id = ? AND kind = 'audit' AND json_extract(payload, '$.marker') = ?
          AND COALESCE(json_extract(payload, '$.cause'), 'silence') IN (${COUNTED_CAUSES[group]})`,
    ).get(workId, RE_SERVE_MARKER) as { n: number } | undefined)?.n ?? 0;
  } catch (err) {
    // A counter that cannot be read counts as spent: hold the ask rather than re-serve it for ever.
    logger.warn('ask re-serve ladder: could not read its own counter; treating it as spent', {
      workId, error: err instanceof Error ? err.message : String(err),
    });
    return Number.MAX_SAFE_INTEGER;
  }
}

/** Is the turn serving this message its last try, so that one more cut stands the request down? */
export const onLastTry = (messageId: string): boolean => reServesSpent(askIdForMessage(messageId), 'engine') >= MAX_ENGINE_HAND_BACKS;

const handBackBound = (cause: HandBackCause | 'result'): number => (cause === 'silence' || cause === 'result' ? MAX_ASK_RE_SERVES : MAX_ENGINE_HAND_BACKS);

function recordReServe(workId: string, attempt: number, cause: HandBackCause | 'result', why: string): void {
  const bound = handBackBound(cause) + 1;
  appendWorkEvent(workId, 'audit', 'ask-settlement', {
    marker: RE_SERVE_MARKER, attempt, bound, cause,
    reason: `the ask was handed back to be served again (${attempt + 1} of ${bound}): ${why}`,
  });
}

function standDownReServe(
  ask: AskRow, ctx: Pick<SettlementContext, 'agentId' | 'turnNumber' | 'forcedEmpty' | 'silenceAllowed' | 'peerBox'>, actorId: string,
  spent: number, out: (v: AskSettlementVerdict, d: string, id?: string | null) => AskSettlementOutcome, cause: HandBackCause = 'silence', atBound = true,
): AskSettlementOutcome {
  // A part of it still works: the request waits on that and is not given up.
  const landed = (joinState(ask.id)?.landed ?? 0) > 0;
  const waits = !landed && waitsOnAPart(ask.id);
  const reason = waits ? JOB_HOLD_REASON : `re-serve stood down after ${spent + 1} ${spent === 0 ? 'serve' : 'serves'}: turn ${ctx.turnNumber ?? '?'} finalized `
    + 'without delivering an answer. The ask is NOT answered and is '
    + 'NOT closed: it is held OWED and stays in front of the agent, but the drain will stop '
    + 'serving the same question without an answer';
  if (ask.state === 'blocked') return out('held', 'already held: the re-serve ladder is spent');
  // The hold and its relay or card are one unit: a stop of the Dojo keeps both or neither.
  const r = withUnit(() => {
    const t = transition(ask.id, { to: 'blocked', by: 'agent', actorId, expectedState: ask.state, reason, evidenceRef: (waits && linkedTaskOf(ask.agent_id, ask.root_id)) || undefined });
    if (t.kind !== 'applied' || waits) return t;
    // A helper's answer is owed: the Dojo sends the pieces itself, once, instead of the card; to a peer box, never to a mail sender.
    if (landed && (ctx.peerBox || !ctx.silenceAllowed)) {
      const putBack = newestPutBack(ask.id);
      relayPiecesWhole(ask.id, putBack?.kind ?? 'compile', putBack?.evidence ?? null);
    } else if (!ctx.silenceAllowed) tellStoodDown(ask, ctx.turnNumber, spent + 1, atBound, cause === 'silence' && ctx.forcedEmpty ? 'asked' : cause);
    return t;
  });
  if (r.kind !== 'applied') return out('unchanged', `stand-down refused: ${r.kind}`);
  if (waits) return out('held', reason);
  // `warn`: the bound working, not a fault, but a person is unanswered; never quieter than `reServesSpent`'s fault path.
  logger.warn('ask re-serve bound reached: the agent did not answer within its serve budget, so the ask is now HELD owed and will stop being re-served', {
    agentId: ask.agent_id, workId: ask.id, serves: spent + 1, bound: handBackBound(cause) + 1,
    turnNumber: ctx.turnNumber,
  }, ask.agent_id);
  return out('held', reason);
}

/** SQL: background command `b` was started by a turn that served request `a`. */
const commandOfSql = (b: string, a: string): string => `EXISTS (SELECT 1 FROM turns t JOIN work_events e ON e.work_id = ${a}.id AND e.kind = 'claim_turn'
    AND json_extract(e.payload, '$.turn_number') = t.turn_number
  WHERE t.agent_id = ${a}.agent_id AND ${b}.agent_id = ${a}.agent_id AND ${b}.started_at >= unixepoch(t.started_at) * 1000
    AND (t.ended_at IS NULL OR ${b}.started_at < (unixepoch(t.ended_at) + 1) * 1000))`;
/** Does a command that a turn of this request started still run: `commandId`, or any? */
const commandRuns = (askId: string, commandId: string | null = null): boolean => getDb().prepare(`SELECT 1 FROM work a JOIN background_commands b
  ON b.exit_status IS NULL AND b.id = COALESCE(?, b.id) AND ${commandOfSql('b', 'a')} WHERE a.id = ?`).get(commandId, askId) !== undefined;

/** Is the request held on a command that still runs? The end of any other command is not what it waits for. */
export const waitsOnCommand = (askId: string): boolean => commandRuns(askId, heldSince(askId, COMMAND_HOLD_REASON)?.task ?? '');

/** Does a command bring this agent back by itself: a request of this conversation, for the owner any request, is held on one that
 *  still runs, or its result is here to be served? */
export const commandBringsBack = (agentId: string, conversationId: string | null, toOwner: boolean): boolean => (getDb().prepare(`SELECT id FROM work
  WHERE agent_id = ? AND kind = 'ask' AND state IN ('blocked', 'open') AND (conversation_id = ? OR ?)`).all(agentId, conversationId, Number(toOwner)) as Array<{ id: string }>)
  .some(({ id }) => waitsOnCommand(id) || heldSince(id, RESULT_REASON) !== null);

/** Is a request that stood down with no part at work answered after all, or may it still be: by its helpers, a repeating
 *  task, or a command one of its turns left running? */
function answeredOrStillComing(ask: AskRow): boolean {
  return joinOutstanding(ask)
    || realAnswerInConversationSince(ask.agent_id, ask.conversation_id, sqlTime(firstServedAt(ask.id) ?? ask.opened_at)) !== null
    || commandRuns(ask.id)
    || getDb().prepare(`SELECT 1 FROM work a JOIN work c ON ${cardOfSql('c', 'a')} AND c.repeat_interval IS NOT NULL
        AND c.state NOT IN ('done', 'failed', 'abandoned') WHERE a.id = ?`).get(ask.id) !== undefined;
}

/** The agent stopped trying a request. The person who wrote hears it on their channel when no answer can come any more; the
 *  owner is told on the request's own record: who, about what, why, how often. Each once. */
function tellStoodDown(ask: AskRow, turnNumber: number | null, tries: number, atBound: boolean, why: HandBackCause | 'asked'): void {
  const r = getDb().prepare(
    `SELECT a.name AS agent, NULLIF(w.title, w.id) AS title, json_extract(m.inbound_meta, '$.emailSubject') AS subject,
            COALESCE(c.counterparty_name, c.counterparty_id) AS who
       FROM agents a JOIN work w ON w.id = ? LEFT JOIN messages m ON m.id = w.root_id LEFT JOIN conversations c ON c.id = w.conversation_id
      WHERE a.id = ?`,
  ).get(ask.id, ask.agent_id) as { agent: string; title: string | null; subject: string | null; who: string | null } | undefined;
  const about = r?.title ?? r?.subject;
  if (!answeredOrStillComing(ask)) {
    tellGaveUp({ agentId: ask.agent_id, agentName: r?.agent ?? ask.agent_id, rootId: ask.root_id, conversationId: ask.conversation_id, turnNumber, about: about ?? null });
  }
  if (getDb().prepare(`SELECT 1 FROM work_events WHERE work_id = ? AND kind = 'floor_ghosted'
    AND json_extract(payload, '$.floor') = 'request-stood-down'`).get(ask.id)) return;
  const root = getDb().prepare(`SELECT ${ROW_COLS} FROM messages WHERE id = ?`).get(ask.root_id) as Parameters<typeof ownerWords>[0] | undefined;
  recordFloorGhost({
    agentId: ask.agent_id, turnNumber, floor: 'request-stood-down', workId: ask.id, attempts: tries,
    ownerLine: `${r?.agent ?? ask.agent_id} stopped trying to answer ${root && ownerWords(root, 0) !== null ? 'you' : r?.who ?? 'a person'}`
      + `${about ? ` about "${about}"` : ''}${atBound ? ` after ${tries} tries` : ''}: ${why === 'asked' ? 'it wrote no answer, even when asked once more'
      : why === 'silence' ? 'it wrote no answer any of those times' : 'its turn was cut short or failed each time'}. It tries again on the next message in that conversation.`,
  }, { broadcast });
}

const RESULT_REASON = 'a command or a picture it started has ended';
const JOB_ENDED_REASON = 'its job ended; the person is told where it stands';
/** Counts one more serve for something the request started that has ended; false at the bound, so an agent that starts one
 *  each turn and says nothing is not served without end. */
function spendResultServe(workId: string, why = RESULT_REASON): boolean {
  const spent = reServesSpent(workId, 'result');
  if (spent < MAX_ASK_RE_SERVES) recordReServe(workId, spent + 1, 'result', why);
  return spent < MAX_ASK_RE_SERVES;
}

/** Did `turn`, which left the request waiting on `task`, tell the person nothing and finish no task, this one included? */
function onlyOpenedItsJob(ask: AskRow, turn: number | null, task: string | null): boolean {
  if (turn === null || realAnswerInConversationSince(ask.agent_id, ask.conversation_id, sqlTime(ask.opened_at), (d) => d.turn === turn)) return false;
  if (getDb().prepare(`SELECT 1 FROM work t WHERE t.id = ? AND t.state NOT IN ('failed', 'abandoned') AND ${handInFieldExpr('t', 'outcome')} = 'finished'`).get(task)) return false;
  const finished = getDb().prepare(`SELECT 1 FROM work_events WHERE work_id = ? AND kind = 'transition'
    AND json_extract(payload, '$.to') IN ('handed_in', 'done') AND json_extract(payload, '$.turn_number') = ?`);
  return !servedBy(ask.agent_id, turn).some((s) => s.how === 'worked' && s.id !== task && finished.get(s.id, turn) !== undefined);
}

const resultsUnread = (agentId: string, turnNumber: number | null): number[] => getDb().prepare(`SELECT m.seq FROM turns t JOIN messages m ON m.agent_id = t.agent_id
  WHERE t.agent_id = ? AND t.turn_number = ? AND m.origin_intent = 'background_command_done' AND m.served_by_turn IS NULL
    AND m.seq > t.pickup_seq`).pluck().all(agentId, turnNumber) as number[];

/** THE ONE HAND-BACK of a request the turn did not answer. Counts it (unless the provider asked us to wait), stands it
 *  down at its bound or when its required reply came back empty, else re-opens it and says when it may be served again. */
export function handBackAsk(workId: string, p: TurnEnd & { agentId: string; turnNumber: number | null; cause: HandBackCause;
  actorId: string; reason: string }): AskSettlementOutcome {
  const out = (verdict: AskSettlementVerdict, detail: string): AskSettlementOutcome => ({ workId, verdict, deliveryId: null, detail });
  const ask = readAsk(workId);
  if (!ask || ask.kind !== 'ask' || isTerminal(ask.state)) return out('unchanged', 'not a live ask');
  const counted = p.cause !== 'wait' && p.cause !== 'free';
  // A command's result came while the turn ran and the agent has not read it: one more turn, not counted, with it in view.
  const unread = counted ? resultsUnread(p.agentId, p.turnNumber) : [];
  if (unread.length > 0 && spendResultServe(workId)) {
    const again = handBackAsk(workId, { ...p, cause: 'free', reason: RESULT_REASON });
    for (const seq of unread) markServedByRowid(seq, p.turnNumber!);   // that turn reads it: it needs none of its own
    return again;
  }
  const spent = counted ? reServesSpent(workId, p.cause === 'silence' ? 'silence' : 'engine') : 0;
  const bound = handBackBound(p.cause);
  if (counted && (spent >= bound || (p.cause === 'silence' && p.forcedEmpty && unread.length === 0))) return standDownReServe(ask, p, p.actorId, spent, out, p.cause, spent === bound);
  if (ask.state !== 'open') {
    const reason = counted ? `${p.reason} (serve ${spent + 2} of ${bound + 1})` : p.reason;
    const r = transition(workId, { to: 'open', by: 'agent', actorId: p.actorId, expectedState: ask.state, reason });
    if (r.kind !== 'applied') return out('unchanged', `hand-back refused: ${r.kind}`);
  }
  if (counted) recordReServe(workId, spent + 1, p.cause, p.reason);
  const backoff = Date.now() + Math.min(WAIT_FIRST_MS * 2 ** Math.max(0, spent - (p.cause === 'crash' ? 1 : 0)), 3_600_000);
  const at = p.cause === 'wait' ? (p.retryAt ?? Date.now() + WAIT_FIRST_MS)
    : p.cause === 'silence' || p.cause === 'free' ? null
    : p.againAtOnce || (p.cause === 'crash' && spent === 0) ? Date.now()
    : dueAfterCut(backoff, p.retryAt);
  if (at !== null) serveLater({ kind: 'ask', id: workId }, at, p.reason);
  if (p.cause === 'wait' && p.retryAt && p.retryAt - (firstServedAt(workId) ?? Date.now()) >= 120_000) {
    const retryAt = p.retryAt;
    afterCommit(() => void import('../agent/v2/honest-stop-notes.js')
      .then(({ tellCannotRun, providerWaitWords }) => tellCannotRun(ask.agent_id, ask.root_id, providerWaitWords(ask.agent_id, retryAt))));
  }
  return out('reopened', p.reason);
}

/** Each request of the conversation stood down with nothing outstanding is reopened for its own turn when the person
 *  wrote a message after the hold, never taken up by the new message's. An inherited ask stays parked; it closes only
 *  through its own door. */
export function liftStandDowns(agentId: string, conversationId: string | null | undefined): void {
  const held = getDb().prepare(`SELECT h.id AS id FROM work h WHERE h.agent_id = @agentId AND h.kind = 'ask' AND h.state = 'blocked' AND h.conversation_id = @conversationId
    AND (SELECT MAX(e.id) FROM work_events e WHERE e.work_id = h.id AND e.kind = 'transition')
      < (SELECT MAX(o.id) FROM work n JOIN work_events o ON o.work_id = n.id AND o.kind = 'opened' WHERE n.agent_id = @agentId AND n.kind = 'ask' AND n.conversation_id = @conversationId)`)
    .all({ agentId, conversationId: conversationId ?? null }) as Array<{ id: string }>;
  for (const { id } of held) serveHeldAgain(id, 'the person wrote again');
}

/** A command a request's turn left running in the background has ended: a request that stood down meanwhile is served again,
 *  or, when that was done too often, its person is told. */
export function liftAfterCommand(commandId: string): void {
  const held = getDb().prepare(`SELECT a.id AS id FROM background_commands b JOIN work a ON a.agent_id = b.agent_id AND a.kind = 'ask' AND a.state = 'blocked'
    WHERE b.id = ? AND ${commandOfSql('b', 'a')}`).all(commandId) as Array<{ id: string }>;
  for (const { id } of held) serveHeldAgain(id, RESULT_REASON);
}

/** The request whose turn started this command, unless it was called off: its person waits to hear how the command went. */
export const requestBehindCommand = (commandId: string): { id: string; state: string; channel: string | null; address: string | null } | undefined =>
  getDb().prepare(`SELECT a.id AS id, a.state AS state, c.channel AS channel, c.counterparty_id AS address FROM background_commands b
    JOIN work a ON a.agent_id = b.agent_id AND a.kind = 'ask' AND a.state <> 'abandoned' LEFT JOIN conversations c ON c.id = a.conversation_id
    WHERE b.id = ? AND ${commandOfSql('b', 'a')} ORDER BY a.opened_at DESC`).get(commandId) as { id: string; state: string; channel: string | null; address: string | null } | undefined;

function serveHeldAgain(id: string, reason: string): void {
  const ask = readAsk(id);
  if (!ask || joinOutstanding(ask) || replyInFlight(id) || waitsOnCommand(id) || (waitsOnAPart(id) && !heldSince(id, COMMAND_HOLD_REASON)) || takenUpByLiveTurn(ask) || inheritedParkedAt(id)) return;
  if (reason === RESULT_REASON && !spendResultServe(id)) return tellStoodDown(ask, null, 1, false, 'silence');
  if (transition(id, { to: 'open', by: 'agent', actorId: 'engine', expectedState: 'blocked', reason }).kind === 'applied') serveLater({ kind: 'ask', id }, Date.now(), reason);
}

/** Once the turn is over, its reply to this ask's conversation that ended failed on its channel, or was held with no
 *  way to send it. While the turn still runs a later answer may yet go, so a failed verdict waits for finalize. */
function undeliveredReply(ask: AskRow, turnNumber: number | null, atVerdict: boolean): { id: string; outcome: string; detail: string | null } | null {
  if (turnNumber == null || ask.conversation_id == null) return null;
  if (atVerdict && !getDb().prepare('SELECT 1 FROM turns WHERE agent_id = ? AND turn_number = ? AND ended_at IS NOT NULL')
    .get(ask.agent_id, turnNumber)) return null;
  const excluded = [...NON_ANSWERING_DELIVERY_TOOLS];
  return (getDb().prepare(
    `SELECT id, outcome, detail FROM deliveries
      WHERE agent_id = ? AND turn_number = ? AND conversation_id = ? AND tool NOT IN (${excluded.map(() => '?').join(', ')})
        AND ((outcome = 'failed' AND payload_json IS NOT NULL) OR (outcome = 'held' AND channel NOT IN ('phone', 'voice')))
      ORDER BY rowid DESC LIMIT 1`,
  ).get(ask.agent_id, turnNumber, ask.conversation_id, ...excluded) as { id: string; outcome: string; detail: string | null } | undefined) ?? null;
}

/** The request (its row, or its id) waits on delegated work. */
export function joinOutstanding(ask: AskRow | string): boolean {
  const a = typeof ask === 'string' ? readAsk(ask) : ask;
  return !!a && ((a.remaining_children ?? 0) > 0 || a.compile_pending === 1);
}

/** SQL: task `c` is one of request `a`'s cards (a task its agent opened for the request's message, any holder). */
export const cardOfSql = (c: string, a: string): string =>
  `${c}.kind = 'task' AND ${c}.root_kind <> 'a2a_thread' AND ${c}.requester_id = ${a}.agent_id AND ${c}.source_message_id = ${a}.root_id`;

/** What is left of request `askId`'s parts (its helpers' pieces, its cards, its pictures and songs): one still works,
 *  every one was ended by the owner, or neither. A card that is a piece's job is stood for by that piece.
 *  With `toWaitOn` a task the owner holds, or one that repeats and so never ends, does not count as working. */
export function requestParts(askId: string, toWaitOn = false): 'working' | 'his' | 'ended' {
  const part = `((x.parent_id = a.id AND x.root_kind = 'a2a_thread') OR (${cardOfSql('x', 'a')} AND NOT EXISTS (SELECT 1 FROM work p
    WHERE p.parent_id = a.id AND p.root_kind = 'a2a_thread' AND ${jobOfPieceSql('x', 'p')})))`;
  const media = (cond: string): string => ['generation_jobs', 'video_jobs']
    .map((t) => `EXISTS (SELECT 1 FROM ${t} g WHERE g.source_message_id = a.root_id AND ${cond})`).join(' OR ');
  const r = getDb().prepare(`SELECT EXISTS (SELECT 1 FROM work x WHERE ${part} AND x.state NOT IN ('done', 'failed', 'abandoned', 'handed_in')
          ${toWaitOn ? `AND x.repeat_interval IS NULL AND NOT ${heldByOwnerSql('x')}` : ''})
        OR ${media(`g.status NOT IN (${TERMINAL_JOB_STATUS_SQL})`)} AS working,
      NOT EXISTS (SELECT 1 FROM work x WHERE ${part} AND NOT (x.state = 'abandoned' AND ${abandonedBySql('x', 'owner')}))
        AND NOT (${media("g.status <> 'cancelled'")}) AS his
    FROM work a WHERE a.id = ?`).get(askId) as { working: number; his: number } | undefined;
  return r?.working ? 'working' : r?.his ? 'his' : 'ended';
}

const waitsOnAPart = (askId: string): boolean => requestParts(askId, true) === 'working';

/** The authority: every ask transition into `done`, and every decision not to, goes through here.
 *  Arm order: terminal; async; join; join hold; job hold; evidence; reply in flight; reply undelivered or held; then the
 *  no-evidence arms. In flight sits below evidence: an answer delivered on the request's own channel closes it
 *  even while a second reply waits. */
export function settleAsk(workId: string, ctx: SettlementContext): AskSettlementOutcome {
  const actorId = ctx.actorId ?? ctx.agentId;
  const out = (verdict: AskSettlementVerdict, detail: string, deliveryId: string | null = null):
  AskSettlementOutcome => ({ workId, verdict, deliveryId, detail });

  const ask = readAsk(workId);
  if (!ask) return out('unchanged', 'no such work row');
  if (ask.kind !== 'ask') return out('unchanged', `not an ask (kind=${ask.kind})`);

  // An inherited ask (parked `blocked` at the version boundary, its claiming turn dead) closes only when the
  // agent names it `kept` (`inheritedAskDoor`) and a real delivery exists in its conversation since then.
  const parkedAt = ask.state === 'blocked' && ctx.inheritedKept === true ? inheritedParkedAt(workId) : null;
  if (ctx.inheritedKept === true) {
    if (parkedAt === null) return out('unchanged', 'not an inherited owed ask');
    const late = realAnswerInConversationSince(ask.agent_id, ask.conversation_id, parkedAt);
    if (!late) return out('unchanged', 'inherited and owed: no real answer in its conversation since it was parked');
    const r = transition(workId, {
      to: 'done', by: 'agent', actorId, resultDeliveryId: late.id, expectedState: 'blocked',
      reason: `answered late via ${late.tool}, after it was inherited owed from an older version`,
    });
    return r.kind === 'applied' ? out('closed', `answered late via ${late.tool}`, late.id) : out('unchanged', `close refused: ${r.kind}`);
  }

  // Ordering arm: a turn that answered and THEN delegated. At finalize (and at boot, for a process killed
  // before it) a `done` row with an unresolved join is handed back: `done -> open` by the engine pointing at
  // the receipt it undoes, then the ordinary hold. The `done` event stays in the history.
  if (ask.state === 'done' && (ctx.at === 'finalize' || ctx.at === 'boot') && joinOutstanding(ask)) {
    // `evidenceRef` names the undone delivery for the audit; `clearResultDelivery` drops the column, which
    // is current state: a handed-back row is settled on nothing.
    const undo = transition(workId, {
      to: 'open', by: 'engine', actorId: 'ask-settlement', expectedState: 'done',
      evidenceRef: ask.result_delivery_id ?? undefined,
      clearResultDelivery: true,
      reason: 'handed back: this turn closed the ask and THEN delegated the work under it: '
        + 'the delivery it closed on answered nothing, and the delegated pieces are still out',
    });
    if (undo.kind === 'applied') {
      logger.warn('ask handed back at the turn boundary: it was closed and then delegated under', {
        agentId: ask.agent_id, workId, remaining: ask.remaining_children,
        compilePending: ask.compile_pending, turnNumber: ctx.turnNumber,
      }, ask.agent_id);
      const held = settleAsk(workId, ctx);
      return held.verdict === 'unchanged'
        ? out('reopened', 'handed back after a close-then-delegate turn')
        : held;
    }
  }

  // A turn that parked its job, or left its command running so that the person heard a line, did not answer the request it
  // closed on the way: the ask goes back owed and is held on it. No rung is spent: the engine, not the model, chose that.
  const commandOut = ctx.at === 'finalize' && ctx.commandOut !== undefined && commandRuns(workId, ctx.commandOut);
  if (ask.state === 'done' && (commandOut || (ctx.at === 'finalize' && ctx.parkedTask && linkedTaskOf(ask.agent_id, ask.root_id)))) {
    const reason = `handed back: turn ${ctx.turnNumber ?? '?'} ${commandOut ? 'left the command' : 'parked the job'} this request waits on, `
      + 'so what it delivered on the way is not the answer; the ask stays owed and closes when the result is delivered';
    const undo = transition(workId, {
      to: 'open', by: 'engine', actorId: 'ask-settlement', expectedState: 'done',
      evidenceRef: ask.result_delivery_id ?? undefined, clearResultDelivery: true, reason,
    });
    if (undo.kind === 'applied') {
      logger.info('ask handed back: closed by a turn whose job or command goes on', { agentId: ask.agent_id, workId, turnNumber: ctx.turnNumber }, ask.agent_id);
      return settleAsk(workId, ctx);
    }
  }

  // Receipt-truth arm: a row closed mid-turn on a bubble the finished turn does not call its answer is
  // re-adjudicated once: the receipt moves to the real answer, or the ask goes back owed with the cause.
  if (ask.state === 'done' && (ctx.at === 'finalize' || ctx.at === 'boot')
      && receiptIsASupersededBubble(ask, ctx.turnNumber)) {
    const answer = qualifyingDelivery(ask, ctx.turnNumber);
    if (answer) {
      getDb().prepare('UPDATE work SET result_delivery_id = ?, updated_at = ? WHERE id = ?')
        .run(answer.id, Date.now(), workId);
      appendWorkEvent(workId, 'audit', actorId, {
        marker: 'ct0_receipt_repointed',
        from_delivery_id: ask.result_delivery_id, to_delivery_id: answer.id, tool: answer.tool,
        turn_number: ctx.turnNumber,
        reason: 'the ask was closed mid-turn on the model\'s opening start-ack. The same turn '
          + 'went on to deliver a real answer, and the receipt now points at that instead: '
          + 'a start-ack is not an answer, and the ticket must name what answered.',
      });
      logger.info('ask receipt re-pointed: it named the start-ack, not the answer', {
        agentId: ask.agent_id, workId, from: ask.result_delivery_id, to: answer.id,
        turnNumber: ctx.turnNumber,
      }, ask.agent_id);
      return out('unchanged', `receipt re-pointed to the answer this turn delivered (${answer.tool})`, answer.id);
    }
    const undo = transition(workId, {
      to: 'open', by: 'engine', actorId: 'ask-settlement', expectedState: 'done',
      evidenceRef: ask.result_delivery_id ?? undefined,
      clearResultDelivery: true,
      reason: 'handed back: this ask was closed on the model\'s opening start-ack and the turn '
        + 'then finished without delivering an answer: nobody was answered, so the person is '
        + 'still waiting and the ask is owed again rather than left looking finished',
    });
    if (undo.kind === 'applied') {
      const handed = handBackAsk(workId, {
        agentId: ask.agent_id, turnNumber: ctx.turnNumber, cause: handBackCauseOf(turnExitReason(ask.agent_id, ctx.turnNumber), ctx),
        retryAt: ctx.retryAt, againAtOnce: ctx.againAtOnce, actorId, reason: 'the turn acked and then finished without answering',
      });
      if (handed.verdict === 'held') return handed;
      logger.warn('ask handed back at the turn boundary: it was closed on a start-ack that nothing followed', {
        agentId: ask.agent_id, workId, receipt: ask.result_delivery_id, turnNumber: ctx.turnNumber,
      }, ask.agent_id);
      const after = settleAsk(workId, ctx);
      return after.verdict === 'unchanged'
        ? out('reopened', 'handed back after a turn that acked and never answered')
        : after;
    }
  }

  if (isTerminal(ask.state)) return out('unchanged', `already ${ask.state}`);

  // Async arm: a background job's result reached the owner after the turn that started it.
  if (ctx.at === 'async') return settleOnAsyncResult(ask, ctx, actorId, out);

  // Join arm, above the hold arm: `compile_pending` is still 1 here (`transition()` clears it on a terminal
  // move), so a hold tested first would hold the very row whose answer just landed.
  if (ctx.at === 'join') return settleOnJoin(ask, ctx, actorId, out);

  // Hold: delegated work is outstanding, so the ask stays owed (`blocked`) until the compiled answer lands.
  if (joinOutstanding(ask)) {
    if (ask.state === 'blocked') return out('held', 'already held on the delegation');
    const reason = 'held: delegated work is still outstanding '
      + `(${ask.remaining_children ?? 0} child(ren) remaining`
      + `${ask.compile_pending === 1 ? ', compile pending' : ''}): `
      + 'an ask is not answered because a turn spoke about starting it';
    const r = transition(workId, {
      to: 'blocked', by: 'agent', actorId, expectedState: ask.state, reason,
    });
    if (r.kind !== 'applied') return out('unchanged', `hold refused: ${r.kind}`);
    logger.info('ask held: delegated work outstanding', {
      agentId: ask.agent_id, workId, remaining: ask.remaining_children, compilePending: ask.compile_pending,
    }, ask.agent_id);
    return out('held', reason);
  }

  const holdOn = (why: string, evidenceRef?: string): AskSettlementOutcome => {
    if (ask.state === 'blocked') return out('held', `already ${why}`);
    const h = transition(workId, { to: 'blocked', by: 'agent', actorId, expectedState: ask.state, reason: why, evidenceRef });
    return h.kind === 'applied' ? out('held', why) : out('unchanged', `hold refused: ${h.kind}`);
  };
  if (commandOut) return holdOn(COMMAND_HOLD_REASON, ctx.commandOut);

  const onJob = jobHold(ask, ctx, actorId, out);
  if (onJob) return onJob;

  // A turn that was not shown this request's newest put-back never answered it: its reply is not the answer.
  if (ctx.turnNumber != null && notShownNewestPutBack(workId, ctx.turnNumber)) {
    if (ctx.at !== 'finalize') return out('unchanged', 'this turn was not shown the delegated answer');
    const r = handBackAsk(workId, {
      agentId: ask.agent_id, turnNumber: ctx.turnNumber, cause: 'free', actorId,
      reason: 'its delegated answer came back while another turn was running',
    });
    serveLater({ kind: 'ask', id: workId }, Date.now(), 'its delegated answer is back');
    return r;
  }

  // Nor did one that was already running when the result of its command came: the request's own turn reads that.
  const result = ask.state === 'open' ? heldSince(workId, RESULT_REASON) : null;
  if (result && getDb().prepare('SELECT 1 FROM turns WHERE agent_id = ? AND turn_number = ? AND started_at <= ?').get(ask.agent_id, ctx.turnNumber ?? null, result.at)) {
    return out('unchanged', 'the result it waited for came while this turn ran');
  }

  const evidence = qualifyingDelivery(ask, ctx.turnNumber)
    ?? (ctx.at === 'finalize' ? delegatedRelayEvidence(ask, ctx.turnNumber, [...ENGINE_JOIN_RELAY_TOOLS]) : null);
  if (evidence) {
    const r = transition(workId, {
      to: 'done', by: 'agent', actorId, resultDeliveryId: evidence.id,
      expectedState: ask.state, reason: `delivered via ${evidence.tool}`,
    });
    if (r.kind !== 'applied') return out('unchanged', `close refused: ${r.kind}`, evidence.id);
    if (ctx.rowid != null && ctx.turnNumber != null) {
      recordServingTurnByRowid({ agentId: ask.agent_id, rowid: ctx.rowid, servedByTurn: ctx.turnNumber });
    }
    return out('closed', `delivered via ${evidence.tool}`, evidence.id);
  }

  // The reply is queued and the sender will try: the ask stays with its turn, neither owed nor served again. So does
  // an open one the turn read beside it in the same conversation: it is claimed too, and that reply's verdict is its own.
  if (ctx.at === 'finalize' && ask.state === 'open' && ctx.turnNumber != null && ask.conversation_id != null
      && asksAnsweredBy(ask.agent_id, ctx.turnNumber, ask.conversation_id).some(replyInFlight)
      && claimAsk(workId, ask.agent_id).kind === 'applied') {
    stampClaimingTurn(workId, ctx.turnNumber);
    if (ctx.rowid != null) recordServingTurnByRowid({ agentId: ask.agent_id, rowid: ctx.rowid, servedByTurn: ctx.turnNumber });
    return out('held', 'the reply is on its way');
  }
  if (ask.state === 'claimed' && replyInFlight(workId)) return out('held', 'the reply is on its way');
  const undelivered = ask.state === 'claimed' ? undeliveredReply(ask, ctx.turnNumber, ctx.at === 'delivery') : null;
  if (undelivered) {
    const why = `the reply could not be sent (${undelivered.outcome}): ${undelivered.detail ?? 'no reason recorded'}`;
    const r = transition(workId, { to: 'failed', by: 'engine', actorId: 'ask-settlement', expectedState: ask.state, evidenceRef: undelivered.id, reason: why });
    return r.kind === 'applied' ? out('closed', why) : out('unchanged', `fail refused: ${r.kind}`);
  }

  // No turn-bound evidence, but its background jobs' results already reached the owner and nothing is owed.
  if (ctx.at === 'finalize') {
    const late = settleOnAsyncResult(ask, { ...ctx, deliveryId: null }, actorId, out);
    if (late.verdict === 'closed') return late;
  }

  // No evidence. Mid-turn this means nothing yet: re-opening a live claim would race the turn.
  if (ctx.at === 'delivery') return out('unchanged', 'no qualifying delivery yet; the turn is still live');
  // At boot the crash arm (`reconcileOrphanedClaims`) owns the no-evidence case.
  if (ctx.at === 'boot') return out('unchanged', 'no qualifying delivery; the crash arm decides');
  // A request whose background jobs are still out is held, not re-served (a re-serve lets a model start
  // the same work twice). No rung is spent.
  if (mediaJobs(ask.root_id).out > 0) return holdOn('held: the background jobs this request started are still out; their result is the answer');
  if (ask.state === 'open') return out('unchanged', 'already open and waiting');
  if ((ctx.askedNothing === true || ctx.silenceAllowed === true) && turnEndedInModelSilence(ask.agent_id, ctx.turnNumber)) {
    // A helper's answer owed to another Dojo box's request is still sent (the answer only): it wins over the silence.
    if (ctx.peerBox && (joinState(workId)?.landed ?? 0) > 0) return standDownReServe(ask, ctx, actorId, reServesSpent(workId, 'silence'), out);
    const why = ctx.silenceAllowed ? 'settled: the agent chose not to answer, and silence is an allowed answer here (another Dojo box, mail, or a line already given that says it all)'
      : 'settled: the message asked for nothing (it only declined or acknowledged) and the agent stayed silent';
    const r = transition(workId, { to: 'abandoned', by: 'agent', actorId, expectedState: ask.state, reason: why, note: SETTLED_BY_SILENCE });
    return r.kind === 'applied' ? out('closed', why) : out('unchanged', `settle refused: ${r.kind}`);
  }
  // Who ended the turn decides which count moves and when it is served again (the exit table).
  const exit = turnExitReason(ask.agent_id, ctx.turnNumber);
  const cause = handBackCauseOf(exit, ctx);
  const reason = cause === 'silence'
    ? `re-opened: turn ${ctx.turnNumber ?? '?'} finalized with no delivery that answers this ask, `
      + 'so the person is still waiting and the ask is visible again rather than parked'
    : `re-opened: the engine ended the turn (${ctx.turnNumber ?? '?'}, ${exit}) before it delivered an answer, `
      + 'so the person is still waiting';
  const handed = handBackAsk(workId, { ...ctx, agentId: ask.agent_id, cause, actorId, reason });
  logger.info('ask handed back: its turn finalized without delivering an answer', {
    agentId: ask.agent_id, workId, turnNumber: ctx.turnNumber, from: ask.state, cause, verdict: handed.verdict,
  }, ask.agent_id);
  return handed;
}

// Join arm: the delegated job's own settlement, on the same rule. All children must have settled, the
// delivery must land after the row's `join_complete` event, and it must be an answer at all. The delegating
// turn's own status line is never the compiled report.

/** When the join's countdown reached zero, from the row's own event; `null` when it never did. */
function joinCompletedAt(workId: string): number | null {
  const r = getDb().prepare(
    `SELECT MAX(created_at) AS at FROM work_events WHERE work_id = ? AND kind = 'join_complete'`,
  ).get(workId) as { at: number | null } | undefined;
  return r?.at ?? null;
}

/** The compiled answer's receipt, or null. A named delivery is checked by the same predicate. The dashboard copy
 *  of a delegated request's answer, or of a background job's result, still counts here, whatever the channel. */
function compiledDelivery(
  ask: AskRow, completedAtMs: number, named: string | null | undefined, afterTurn: number | null,
): { id: string; tool: string } | null {
  if (!named) return null;
  const db = getDb();
  const excluded = [...NON_ANSWERING_DELIVERY_TOOLS];
  const relayTools = [...ENGINE_JOIN_RELAY_TOOLS];
  const floorSec = Math.floor(completedAtMs / 1000);
  // The delegating turn's own bubbles are not the compiled answer: a later turn, no turn, or the engine's
  // relay of THIS join qualifies. Keyed to the relay's `joinId`, not the tool alone, or one join's relay
  // would settle another ask in the same conversation.
  const relaySql = relayTools.map((_, i) => `@r${i}`).join(', ');
  const laterTurn = afterTurn == null ? ''
    : `AND (d.turn_number IS NULL OR d.turn_number > @afterTurn
            OR (d.tool IN (${relaySql}) AND json_extract(d.payload_json, '$.joinId') = @joinId))`;
  const bind: Record<string, unknown> = { agentId: ask.agent_id, floorSec, joinId: ask.id, named };
  excluded.forEach((t, i) => { bind[`x${i}`] = t; });
  relayTools.forEach((t, i) => { bind[`r${i}`] = t; });
  if (afterTurn != null) bind.afterTurn = afterTurn;
  const excludedSql = excluded.map((_, i) => `@x${i}`).join(', ');
  return (db.prepare(
    `SELECT d.id AS id, d.tool AS tool FROM deliveries d
      WHERE d.id = @named AND d.agent_id = @agentId AND d.outcome = 'delivered'
        AND d.tool NOT IN (${excludedSql})
        AND ${NOT_A_TOOL_CHIP}
        AND ${NOT_A_SUPERSEDED_BUBBLE}
        AND unixepoch(d.created_at) >= @floorSec
        ${laterTurn}`,
  ).get(bind) as { id: string; tool: string } | undefined) ?? null;
}

/** Has the engine already relayed this join's answer, or queued the relay? A relay of this join after its
 *  `join_complete` means the ladder's last rung must not relay again, even if the settlement after the
 *  first relay was refused. Reads the delivery ledger, never a flag. */
export function priorEngineJoinRelay(workId: string): { id: string; tool: string } | null {
  const ask = readAsk(workId);
  if (!ask) return null;
  const completedAt = joinCompletedAt(workId);
  if (completedAt == null) return null;
  const tools = [...ENGINE_JOIN_RELAY_TOOLS];
  const bind: Record<string, unknown> = {
    agentId: ask.agent_id,
    floorSec: Math.floor(completedAt / 1000),
    joinId: workId,
  };
  tools.forEach((t, i) => { bind[`t${i}`] = t; });
  return (getDb().prepare(
    `SELECT d.id AS id, d.tool AS tool FROM deliveries d
      WHERE d.agent_id = @agentId AND d.outcome IN ('delivered', 'pending')
        AND d.tool IN (${tools.map((_, i) => `@t${i}`).join(', ')})
        AND json_extract(d.payload_json, '$.joinId') = @joinId
        AND unixepoch(d.created_at) >= @floorSec
      ORDER BY d.created_at ASC, d.rowid ASC LIMIT 1`,
  ).get(bind) as { id: string; tool: string } | undefined) ?? null;
}

function settleOnJoin(
  ask: AskRow,
  ctx: SettlementContext,
  actorId: string,
  out: (v: AskSettlementVerdict, detail: string, deliveryId?: string | null) => AskSettlementOutcome,
): AskSettlementOutcome {
  const basis = ctx.basis ?? 'compiled';
  // One completed-countdown rule, asked as "is this the late-answer arm?": testing each other basis
  // separately would route a new basis down the late-answer arm, which is a different rule.
  const lateAnswer = basis === 'late-answer';
  let boundaryMs: number;
  if (!lateAnswer) {
    if ((ask.remaining_children ?? -1) !== 0) {
      return out('unchanged',
        `the children have not all settled (${ask.remaining_children ?? 'no join'} outstanding)`);
    }
    const completedAt = joinCompletedAt(ask.id);
    if (completedAt == null) return out('unchanged', 'the join never recorded a completion');
    boundaryMs = completedAt;
  } else {
    boundaryMs = ask.opened_at;
  }
  // The delegating turn's own status line never counts; the late-answer arm arrived out of band, so has no such turn.
  const evidence = compiledDelivery(
    ask, boundaryMs, ctx.deliveryId, lateAnswer ? null : claimingTurnOf(ask.id),
  );
  if (!evidence) {
    return out('unchanged', lateAnswer
      ? 'the late answer produced no delivery that can be pointed at'
      : 'the compiled answer has not landed for the owner yet');
  }
  const reason = ctx.reason ?? 'the compiled answer reached the owner';
  const r = transition(ask.id, {
    to: 'done', by: 'engine', actorId, reason,
    evidenceRef: evidence.id, resultDeliveryId: evidence.id,
  });
  if (r.kind !== 'applied') return out('unchanged', `join close refused: ${r.kind}`, evidence.id);
  // `compile_resolved` is the history of the resolution; `transition()`'s terminal arm clears the flag.
  appendWorkEvent(ask.id, 'compile_resolved', actorId, {
    reason, basis, delivery_id: evidence.id, tool: evidence.tool, boundary_at: boundaryMs,
  });
  logger.info('join settled: the compiled answer reached the owner', {
    agentId: ask.agent_id, workId: ask.id, deliveryId: evidence.id, tool: evidence.tool,
  }, ask.agent_id);
  return out('closed', reason, evidence.id);
}

// Async arm: a background job's result (image, music, speech, video) is posted by the worker after the turn
// that started it, with no turn. The ask settles on a DELIVERED result once nothing is owed: no job out, no
// delegated work, no open linked tracker task, no turn serving it; whichever ends last
// re-asks. A request whose every part the owner cancelled, with nothing delivered, ends as his (`requestParts`).

function mediaJobs(askRootId: string): { all: number; out: number } {
  const db = getDb();
  const t = { all: 0, out: 0 };
  for (const table of ['generation_jobs', 'video_jobs']) {
    const r = db.prepare(
      `SELECT COUNT(*) AS n, SUM(status NOT IN (${TERMINAL_JOB_STATUS_SQL})) AS o FROM ${table} WHERE source_message_id = ?`,
    ).get(askRootId) as { n: number; o: number | null };
    t.all += r.n; t.out += r.o ?? 0;
  }
  return t;
}

/** Job hold: while the request's task (linked, or parked by this turn for it) runs, a progress text does not close it:
 *  held at send time while its turn is live; at the end (and at boot) held when parked, or by a job turn not ended on its
 *  answer. At boot a dead turn that carried the job (its job mark) parks the job again, so it resumes from its row. */
function jobHold(ask: AskRow, ctx: SettlementContext, actorId: string, out: (v: AskSettlementVerdict, d: string) => AskSettlementOutcome): AskSettlementOutcome | null {
  if (ctx.at !== 'delivery' && ctx.at !== 'finalize' && ctx.at !== 'boot') return null;
  const parked = ctx.parkedTask && ask.claimed_by_turn === ctx.turnNumber && taskNow(ctx.parkedTask).open ? ctx.parkedTask : null;
  const task = linkedTaskOf(ask.agent_id, ask.root_id) ?? parked;
  if (!task) return null;
  if (ctx.at === 'delivery') return takenUpByLiveTurn(ask) ? out('held', 'its job is still running') : null;
  const carried = ctx.at === 'boot' && ctx.turnNumber !== null && !taskNow(task).parked && taskNow(task).open
    && servedBy(ask.agent_id, ctx.turnNumber).some((s) => s.id === task && s.how === 'job');
  if (carried) serveLater({ kind: 'task', id: task }, Date.now(), 'its job turn died with the process; the job resumes from its row');
  if (carried && !qualifyingDelivery(ask, ctx.turnNumber)) return null;   // nothing was said: the person is served, the job in view
  const jobTurnEnded = ctx.jobTurn === true
    && (handBackCauseOf(turnExitReason(ask.agent_id, ctx.turnNumber), ctx) !== 'silence' || !qualifyingDelivery(ask, ctx.turnNumber));
  if (!taskNow(task).parked && !jobTurnEnded) return null;
  if (ask.state === 'blocked') return out('held', 'already held on its job');
  const r = transition(ask.id, { to: 'blocked', by: 'agent', actorId, expectedState: ask.state, reason: JOB_HOLD_REASON, evidenceRef: task });
  return r.kind === 'applied' ? out('held', 'held on its job') : out('unchanged', `job hold refused: ${r.kind}`);
}

/** A tracker task `t` linked to the request of ask `a` by its message, not ended and not handed in. */
export const LINKED_OPEN_TASK = (a: string): string =>
  `t.kind = 'task' AND t.agent_id = ${a}.agent_id AND t.source_message_id = ${a}.root_id`
  + ` AND t.state NOT IN ('done', 'failed', 'abandoned') AND ${handedInExpr('t')} = 0`;

/** The open task linked to `agentId`'s request `messageId`, one worked now first, or null; with `ownerHeldEnds` a task
 *  the owner holds counts as ended, with `workedNow` only a task worked now counts. */
export function linkedTaskOf(agentId: string, messageId: string | null, opts: { ownerHeldEnds?: true; workedNow?: true } = {}): string | null {
  if (!messageId) return null;
  const only = (opts.ownerHeldEnds ? ` AND NOT ${heldByOwnerSql('t')}` : '') + (opts.workedNow ? ' AND worked_now' : '');
  return (getDb().prepare(`SELECT t.id AS id, (${workedNowSql('t')}) AS worked_now FROM (SELECT ? AS agent_id, ? AS root_id) a
    JOIN work t WHERE ${LINKED_OPEN_TASK('a')}${only} ORDER BY worked_now DESC LIMIT 1`)
    .get(Date.now(), agentId, messageId) as { id: string } | undefined)?.id ?? null;
}

/** Did the turn running now (other than `ignoreTurn`) take this request up? */
export function takenUpByLiveTurn(ask: Pick<AskRow, 'id' | 'agent_id'>, ignoreTurn: number | null = null): boolean {
  const live = turnContext(ask.agent_id)?.turnNumber;
  return live !== undefined && live !== ignoreTurn && requestsTakenUpBy(ask.agent_id, live).includes(ask.id);
}

function stillOwed(ask: AskRow, ignoreTurn: number | null): string | null {
  if (linkedTaskOf(ask.agent_id, ask.root_id)) return 'a tracker task linked to this request is still open (its holder has not handed it in)';
  return takenUpByLiveTurn(ask, ignoreTurn) ? 'a turn serving this request is running' : null;
}

function settleOnAsyncResult(
  ask: AskRow, ctx: SettlementContext, actorId: string,
  out: (v: AskSettlementVerdict, detail: string, deliveryId?: string | null) => AskSettlementOutcome,
): AskSettlementOutcome {
  if (joinOutstanding(ask)) return out('unchanged', 'delegated work is still outstanding');
  const jobs = mediaJobs(ask.root_id);
  // Release: a request held on its job, once it waits on no part of it any more, closes
  // on a real answer to it since the hold (labelled with it, or of a turn that worked its job; what the held turn itself
  // said was progress), else goes back owed so the agent tells the person where it stands.
  const heldAt = ask.state === 'blocked' && !waitsOnAPart(ask.id) ? heldSince(ask.id) : null;
  if (heldAt) {
    const heldTurn = claimingTurnOf(ask.id);
    const late = realAnswerInConversationSince(ask.agent_id, ask.conversation_id, heldAt.at, (d) => (d.turn === null || d.turn !== heldTurn)
      && (d.request === ask.root_id || (d.turn !== null && heldAt.task !== null
        && servedBy(ask.agent_id, d.turn, [heldAt.task]).some((s) => s.id === heldAt.task && actedFor(s)))));
    // The owner called off every part of it: so is the request.
    const calledOff = !late && requestParts(ask.id) === 'his';
    if (!late && !calledOff && onlyOpenedItsJob(ask, heldTurn, heldAt.task) && !spendResultServe(ask.id, JOB_ENDED_REASON)) {
      tellStoodDown(ask, null, MAX_ASK_RE_SERVES + 1, true, 'silence');
      return out('held', 'its jobs ended and nothing was said: the re-serve ladder is spent');
    }
    const r = late
      ? transition(ask.id, { to: 'done', by: 'agent', actorId, resultDeliveryId: late.id, expectedState: 'blocked', reason: `its job ended; answered via ${late.tool}` })
      : calledOff ? transition(ask.id, { to: 'abandoned', by: 'owner', actorId: 'owner', expectedState: 'blocked', reason: 'the owner called off the job this request waited on' })
      : transition(ask.id, { to: 'open', by: 'agent', actorId: 'engine', expectedState: 'blocked', reason: JOB_ENDED_REASON });
    if (r.kind !== 'applied') return out('unchanged', `release refused: ${r.kind}`);
    return late ? out('closed', `its job ended; answered via ${late.tool}`, late.id) : calledOff ? out('closed', 'called off by the owner') : out('reopened', 'its job ended');
  }
  if (jobs.all === 0) return out('unchanged', 'no background job was started for this request');
  if (jobs.out > 0) return out('unchanged', `${jobs.out} background job(s) for this request are still out`);
  // The result the owner was given: the one named, else the latest bubble labelled with this request.
  const named = ctx.deliveryId ?? (getDb().prepare(
    `SELECT d.id AS id FROM deliveries d JOIN messages m ON m.id = d.message_id
      WHERE d.agent_id = ? AND d.outcome = 'delivered' AND m.root_kind = 'ask' AND m.root_id = ? AND m.subject_kind = 'delivered'
      ORDER BY d.created_at DESC, d.rowid DESC LIMIT 1`,
  ).get(ask.agent_id, ask.root_id) as { id: string } | undefined)?.id ?? null;
  if (!named) {
    if (requestParts(ask.id) !== 'his') {
      if (ask.state === 'blocked') serveHeldAgain(ask.id, RESULT_REASON);   // it failed: the person is told by the request's own turn
      return out('unchanged', 'no result has reached the owner');
    }
    const r = transition(ask.id, {
      to: 'abandoned', by: 'owner', actorId: 'owner', expectedState: ask.state,
      reason: 'the owner cancelled the background work this request waited on, and nothing was delivered',
    });
    return r.kind === 'applied' ? out('closed', 'cancelled by the owner') : out('unchanged', `cancel close refused: ${r.kind}`);
  }
  const owed = stillOwed(ask, ctx.turnNumber);
  if (owed) return out('unchanged', owed);
  const evidence = compiledDelivery(ask, ask.opened_at, named, null);
  if (!evidence) return out('unchanged', 'the result has no delivery that can be pointed at');
  const reason = ctx.reason ?? 'the background work it waited on finished and its result reached the owner';
  const r = transition(ask.id, {
    to: 'done', by: 'engine', actorId, reason, evidenceRef: evidence.id, resultDeliveryId: evidence.id,
  });
  if (r.kind !== 'applied') return out('unchanged', `async close refused: ${r.kind}`, evidence.id);
  logger.info('ask settled: the background work it waited on reached the owner', {
    agentId: ask.agent_id, workId: ask.id, deliveryId: evidence.id, tool: evidence.tool,
  }, ask.agent_id);
  return out('closed', reason, evidence.id);
}

function reaskAsync(agentId: string, askMessageId: string | null | undefined, deliveryId: string | null): AskSettlementOutcome | null {
  if (!askMessageId) return null;
  try {
    return settleAsk(askIdForMessage(askMessageId), { agentId, turnNumber: null, at: 'async', deliveryId, actorId: 'async-result' });
  } catch (err) {
    logger.warn('async: could not re-ask the settlement of a request (nothing it delivered is affected)', {
      agentId, askMessageId, error: err instanceof Error ? err.message : String(err),
    }, agentId);
    return null;
  }
}

export function settleAskOnAsyncResult(
  p: { agentId: string; askMessageId: string | null | undefined; resultMessageId: string },
): AskSettlementOutcome | null {
  const delivery = getDb().prepare(
    `SELECT id FROM deliveries WHERE agent_id = ? AND message_id = ? AND outcome = 'delivered' ORDER BY created_at DESC, rowid DESC LIMIT 1`,
  ).get(p.agentId, p.resultMessageId) as { id: string } | undefined;
  return delivery ? reaskAsync(p.agentId, p.askMessageId, delivery.id) : null;
}

/** A job ended without a bubble (cancelled by a stop or the owner): re-ask the request it belonged to. */
export function settleAskOnJobEnded(agentId: string, jobId: string): AskSettlementOutcome | null {
  const db = getDb();
  for (const table of ['generation_jobs', 'video_jobs']) {
    const r = db.prepare(`SELECT source_message_id AS m FROM ${table} WHERE id = ?`).get(jobId) as { m: string | null } | undefined;
    if (r) return reaskAsync(agentId, r.m, null);
  }
  return null;
}

export function settleAskOnTaskEnded(agentId: string, askMessageId: string | null | undefined, threadId: string | null = null): void {
  announceAgentLiveWork(agentId);   // an ended task is no longer a parked job Stop would end
  reaskAsync(agentId, askMessageId, null);
  if (threadId) void import('../agent/a2a-transport.js').then((m) => m.judgeKeptRequests(agentId, threadId));
}
onTaskEnded(settleAskOnTaskEnded);

/** The join relay: scope only. */
export function settleAskOnJoin(
  parentWorkId: string,
  p: {
    agentId?: string; deliveryId: string; reason: string; actorId?: string | null;
    basis?: 'compiled' | 'engine-relay' | 'late-answer';
  },
): AskSettlementOutcome {
  // `agentId` is scope the join arm does not need; it is optional and the actor defaults to the relay.
  return settleAsk(parentWorkId, {
    agentId: p.agentId ?? 'a2a-join', turnNumber: null, at: 'join',
    deliveryId: p.deliveryId, reason: p.reason, basis: p.basis,
    actorId: p.actorId ?? 'a2a-join',
  });
}

export interface DeliveryCloseInput {
  agentId: string;
  turnNumber: number | null;
  deliveryId: string;
  conversationId: string | null;
  tool: string;
  outcome: string;
  /** A relay's request: its verdict settles that request, not the asks of a turn. */
  joinId?: string | null;
}

/** A quick ask is done when something was delivered for it, at send time (closing at finalize would make
 *  every quick answer wait for the turn boundary). The arguments narrow scope; `settleAsk` re-reads. */
export function settleAsksForDelivery(p: DeliveryCloseInput): number {
  if (p.joinId) {
    if (p.outcome === 'delivered') onRelayDelivered(p.joinId, p);
    else if (p.outcome === 'failed') onRelayEnded(p.joinId, p);
    return 0;
  }
  // A reply that failed for good settles its asks too: they end failed rather than wait for ever.
  if (p.outcome !== 'delivered' && p.outcome !== 'failed') return 0;
  if (p.turnNumber == null || p.conversationId == null) return 0;
  if (NON_ANSWERING_DELIVERY_TOOLS.has(p.tool)) return 0;
  closeKeptPromises(p.deliveryId);
  let closed = 0;
  for (const id of asksAnsweredBy(p.agentId, p.turnNumber, p.conversationId)) {
    const s = settleAsk(id, { agentId: p.agentId, turnNumber: p.turnNumber, at: 'delivery' });
    if (s.verdict === 'closed') closed++;
  }
  return closed;
}

/** The agent marked its promise kept before turn `turn`'s message left; that message's delivery closes it. */
export function markKeptOnDelivery(workId: string, agentId: string, turn: number, note: string | null): void {
  appendWorkEvent(workId, 'audit', agentId, { marker: 'kept_on_delivery', turn, note });
}

/** A delivered answer closes the promises marked kept in its turn, those owed to its conversation or to none named. */
export function closeKeptPromises(deliveryId: string): void {
  const kept = getDb().prepare(
    `SELECT w.id AS id, w.agent_id AS agentId, json_extract(e.payload, '$.note') AS note
       FROM deliveries d
       JOIN work w ON w.agent_id = d.agent_id AND w.kind = 'commitment' AND w.closed_at IS NULL
        AND (w.conversation_id IS NULL OR w.conversation_id = d.conversation_id)
       JOIN work_events e ON e.work_id = w.id AND e.kind = 'audit'
        AND json_extract(e.payload, '$.marker') = 'kept_on_delivery' AND json_extract(e.payload, '$.turn') = d.turn_number
      WHERE d.id = ? AND d.outcome = 'delivered' AND ${NOT_A_TOOL_CHIP} AND ${NOT_A_START_ACK} AND ${CHANNEL_MATCHES}`,
  ).all(deliveryId) as Array<{ id: string; agentId: string; note: string | null }>;
  for (const k of kept) resolveCommitment(k.id, { agentId: k.agentId, resultDeliveryId: deliveryId, note: k.note });
}

/** A relay went: its request settles on it. */
function onRelayDelivered(joinId: string, p: DeliveryCloseInput): void {
  settleAskOnJoin(joinId, {
    agentId: p.agentId, deliveryId: p.deliveryId, reason: 'the engine relayed the delegated answer',
    basis: p.tool === 'a2a-join-late' ? 'late-answer' : 'engine-relay',
  });
}

/** A relay that never went ends its request failed, with the row's reason; a failure notice ends nothing. */
function onRelayEnded(joinId: string, p: DeliveryCloseInput): void {
  const ask = readAsk(joinId);
  if (!ask || isTerminal(ask.state) || p.tool === 'a2a-join-failed') return;
  const why = (getDb().prepare('SELECT detail FROM deliveries WHERE id = ?').get(p.deliveryId) as { detail: string | null }).detail;
  failJoinClosed(joinId, { reason: `the helper's answer could not be sent${why ? ` (${why})` : ''}; it is in the chat`, expectedState: ask.state });
}

/** The requests this turn claimed that it still owes an answer: nothing delegated, linked, out as a job or queued. */
export function owedAtTurnEnd(agentId: string, turnNumber: number): string[] {
  const rows = getDb().prepare(
    `SELECT w.id AS id, w.root_id AS root_id FROM work w
      WHERE w.agent_id = ? AND w.kind = 'ask' AND w.state = 'claimed' AND w.claimed_by_turn = ?
        AND COALESCE(w.remaining_children, 0) = 0 AND w.compile_pending = 0 AND NOT ${REPLY_IN_FLIGHT}
        AND NOT EXISTS (SELECT 1 FROM work t WHERE ${LINKED_OPEN_TASK('w')})`,
  ).all(agentId, turnNumber) as Array<{ id: string; root_id: string }>;
  return rows.filter((r) => mediaJobs(r.root_id).out === 0 && !notShownNewestPutBack(r.id, turnNumber)).map((r) => r.id);
}

/** The requests a turn's reply in a conversation answers: the asks that turn holds claimed there. */
export function asksAnsweredBy(agentId: string, turnNumber: number, conversationId: string): string[] {
  return (getDb().prepare(
    `SELECT id FROM work
      WHERE agent_id = ? AND kind = 'ask' AND state = 'claimed'
        AND claimed_by_turn = ? AND conversation_id = ?`,
  ).all(agentId, turnNumber, conversationId) as Array<{ id: string }>).map((r) => r.id);
}


/** An ask in the assembled-context set and the message row to stamp when it settles, from
 *  `assembledContextAsks` (`agent/v2/counterparty.ts`), which only reads. */
export interface AssembledAsk { workId: string; rowid: number }

export interface FinalizeSettlementInput extends TurnEnd {
  agentId: string;
  turnNumber: number;
  /** Every ask that entered this turn's context; rows stored after the turn's pick-up are absent. */
  assembled?: AssembledAsk[];
  /** The trigger ask whose message asked for nothing (`inboundAsksNothing`). */
  askedNothing?: string | null;
}

export interface FinalizeSettlementResult { closed: number; held: number; reopened: number }

/** The turn is over: every ask it claimed (`root`, `claimed`), closed or assembled gets its verdict; none stays
 *  `claimed` by a finalized turn unless its reply is on its way. */
export function settleAsksAtTurnFinalize(p: FinalizeSettlementInput): FinalizeSettlementResult {
  const result: FinalizeSettlementResult = { closed: 0, held: 0, reopened: 0 };
  const owned: Array<{ workId: string; rowid?: number }> = servedBy(p.agentId, p.turnNumber)
    .filter((s) => s.kind === 'ask' && ['root', 'claimed', 'closed'].includes(s.how)).map((s) => ({ workId: s.id }));
  const seen = new Set<string>();
  const tally = (v: AskSettlementVerdict): void => {
    if (v === 'closed') result.closed++;
    else if (v === 'held') result.held++;
    else if (v === 'reopened') result.reopened++;
  };
  for (const a of [...owned, ...(p.assembled ?? [])]) {
    if (seen.has(a.workId)) continue;
    seen.add(a.workId);
    tally(settleAsk(a.workId, { ...p, at: 'finalize', rowid: a.rowid, askedNothing: a.workId === p.askedNothing }).verdict);
  }
  if (result.closed > 0 || result.held > 0 || result.reopened > 0) {
    logger.info('turn finalize: owner asks adjudicated', {
      agentId: p.agentId, turnNumber: p.turnNumber, ...result, considered: seen.size,
    }, p.agentId);
  }
  return result;
}
