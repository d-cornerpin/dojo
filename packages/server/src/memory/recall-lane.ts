// The recall lane: per-message semantic recall plus the answered conclusions it carries. It rides the volatile
// tail (MessageSlot.RecalledMemory) because its content is re-derived from the live ask every turn; the
// assembler reads it and the loop appends the rendered block. Both halves of a pair are bound to agent_id.

import { getDb } from '../db/connection.js';
import { createLogger } from '../logger.js';
import { getMessagesByIds, getRecentMessages, idsAwaitingPickup, idsInView, IN_MAIN_VIEW } from './store.js';
import {
  LANE_TRUNCATION_MARKER, laneLimit, renderTokens,
  type Lane, type LaneRender,
} from './lanes.js';
import {
  answeredPairsForMessages, recentlyAnsweredAsks, RECENTLY_ANSWERED_LIMIT, type AnsweredPair,
} from '../agent/v2/answered-edge.js';
import { recordedInstant } from './message-stamp.js';
import { PRE_RESET_PAIR_TAG, sessionBoundaryMs } from './session-boundary.js';
import { recalledRowLabel } from './party-label.js';
import { ftsSafeQuery } from './fts-query.js';
import {
  obligationVerdict, liveCommitments, hasCommitmentHistory, openBoardCounts,
  type LiveCommitment, type BoardCounts,
} from '../work/obligation-memory.js';
import { UNFILED_ARCHIVE_LABEL, unfiledArchiveWorstCaseLines } from '../vault/retrieval.js';
import { formatCitationSuffix } from '../vault/store.js';
import { cosineSimilarity } from '../vault/bounded-reads.js';
import { embeddingModelKey } from './embedding-model.js';
import { formatSourceNote } from '../vault/entry-source.js';
import { parseDivider, NEW_SESSION_DIVIDER_LABEL, type InboundMeta } from '@dojo/shared';
// What a person wrote, whose words they are, and the columns that question reads.
import { ownerWords, personWords, ROW_COLS } from '../tracker/owner-words.js';
import { fenceExternal, fenceRanges, type ExternalKind } from '../tools/external-content.js';
import { fencedMailText, fencedOwnerMail, KIND_OF, stableFenceCode } from '../tools/inbound-fences.js';
import { turnBoundary } from '../agent/turn-state.js';
import { turnContext } from '../agent/turn-context.js';
import { currentAddress } from '../agent/v2/turn-address.js';
import { answeredMessageId, servedIds } from './served-ask.js';
import { agentMessagesFloor } from './search-bounds.js';
import { anchoredWords } from '../services/channel-safe-senders.js';

const logger = createLogger('recall-lane');

export const RECALL_LANE_ID = 'lane.relevant-memory';

const pairCap = () => laneLimit(RECALL_LANE_ID, 'rows', 'recallPairs');
const msgRowCap = () => laneLimit(RECALL_LANE_ID, 'rows', 'minTailForRecall');
const vaultRowCap = () => laneLimit(RECALL_LANE_ID, 'rows', 'minTailForVault');
const snapshotRowCap = () => laneLimit(RECALL_LANE_ID, 'rows', 'snapshotCommitments');
const snapshotTitleChars = () => laneLimit(RECALL_LANE_ID, 'chars', 'snapshotTitle');
const askChars = () => laneLimit(RECALL_LANE_ID, 'chars', 'hitPreview');
const answerChars = () => laneLimit(RECALL_LANE_ID, 'chars', 'answerPreview');
const vaultChars = () => laneLimit(RECALL_LANE_ID, 'chars', 'vaultPreview');
const siblingRowCap = () => laneLimit(RECALL_LANE_ID, 'rows', 'matterSiblings');
const siblingChars = () => laneLimit(RECALL_LANE_ID, 'chars', 'siblingPreview');
const quotedFloor = () => laneLimit(RECALL_LANE_ID, 'chars', 'quotedFloor');


export function isSyntheticRow(content: string): boolean {
  return content.startsWith('[SOURCE:') || content.startsWith('[A2A:')
    || content.startsWith('[Engine') || content.startsWith('[ENGINE')
    || content.startsWith('[System') || content.startsWith('[DOJO:')
    || parseDivider(content)?.label.startsWith(NEW_SESSION_DIVIDER_LABEL) === true;
}

// Strip every leading [..] envelope head so the query is the content: "[SOURCE: ..] [Scheduled Task, Run #3] go" -> "go".
function stripRecallEnvelope(content: string): string {
  return content.replace(/^(\[[^\]]*\]\s*)+/, '');
}

/** The subject of a row the engine started a turn with: it leads with the task, and the book-keeping paragraphs behind
 *  it are dropped. */
export const engineRunSubject = (content: string): string => oneLine(stripRecallEnvelope(content).split(/\n\s*\n/)[0]);

// Memoised on turnBoundary: mid-turn tool iterations push the human row out of the window, so recomputing
// would pick a different row each iteration and churn the prompt. No boundary outside a turn, so no memo.
const perTurnRecallQuery = new Map<string, { boundary: number; query: string }>();

export function buildPerTurnRecallQuery(agentId: string): string {
  const boundary = turnBoundary.get(agentId);
  if (boundary != null) {
    const memo = perTurnRecallQuery.get(agentId);
    if (memo && memo.boundary === boundary) return memo.query;
  }
  const query = deriveRecallQuery(agentId);
  if (boundary != null) perTurnRecallQuery.set(agentId, { boundary, query });
  return query;
}

// ONE per-turn recall query for summary-relevance and this lane: on a turn the engine started, the row that
// started it, else the newest human user rows, else the newest substantive row with its envelope stripped.
function deriveRecallQuery(agentId: string): string {
  // The engine's own row is the subject of an engine turn.
  const trigger = currentAddress(agentId)?.kind === 'engine' ? turnContext(agentId)?.triggerMessageId : undefined;
  let run = '';
  try {
    const content = trigger ? getMessagesByIds([trigger])[0]?.content : undefined;
    if (typeof content === 'string') run = engineRunSubject(content);
  } catch { /* an unreadable trigger row costs nothing: the owner's words answer instead */ }
  if (run.length > 10) return run.slice(0, laneLimit(RECALL_LANE_ID, 'chars', 'recallTail'));
  // The rows the turn answers are its subject: on a contact's turn that row is the ask the turn is rooted in, on a
  // notice turn the notice row the turn record names, on the owner's own turn every row of his the turn serves. A
  // contact's or notice's row speaks alone; on his own turn the served words the window below cannot read join it,
  // so a short follow-up is searched with the ask before it.
  const address = currentAddress(agentId);
  const rootedInAsk = turnContext(agentId)?.root?.kind === 'ask';
  const own = address?.kind === 'person' && address.isOwner === true;
  let served: Array<{ id: string; words: string }> = [];
  if (address && (own || (address.kind === 'person' && rootedInAsk) || address.kind === 'notification')) {
    try {
      // His own turn reads every row of his it serves; the other turns answer one row.
      const ids = own ? servedIds(agentId) : [answeredMessageId(agentId)].filter((id): id is string => !!id);
      if (ids.length > 0) {
        const rows = getDb().prepare(
          `SELECT id, content, channel, inbound_meta, sender_id FROM messages
            WHERE agent_id = ? AND id IN (${ids.map(() => '?').join(',')}) ORDER BY seq`,
        ).all(agentId, ...ids) as Array<{
          id: string; content: string; channel: string | null; inbound_meta: string | null; sender_id: string | null;
        }>;
        // The anchor is the sender's project: it carries the person's own turn, but on the owner's turn it would
        // read his ask through a served contact's saved description, so there the rows answer by their plain words.
        const words = rows.map((row) => oneLine(own ? personWords(row) : anchoredWords(row)));
        const spoken = words.join('\n');
        // Another person's row is read from its front and speaks alone; his own newest rows come from the window
        // below, so his turn hands on only what that rule cannot read.
        const head = laneLimit(RECALL_LANE_ID, 'chars', 'recallHead');
        if (spoken.length > 10) {
          if (!own) return spoken.slice(0, head);
          served = rows.map((row, i) => ({ id: row.id, words: words[i] }));
        }
      }
    } catch { /* an unreadable served row costs nothing: the recent rows answer as before */ }
  }
  let recent: ReturnType<typeof getRecentMessages> = [];
  try {
    recent = getRecentMessages(agentId, laneLimit(RECALL_LANE_ID, 'rows', 'recallWindow'));
  } catch { /* an unreadable window costs nothing: the served words can still answer */ }
  const windowRows = recent.filter((m) => m.role === 'user' && typeof m.content === 'string' && !isSyntheticRow(m.content));
  // A served row the window does not carry (a channel row, or one fallen out of it) rides on after the window rows.
  const inWindow = new Set(windowRows.map((m) => m.id));
  const humanUser = [
    ...windowRows.map((m) => m.content as string),
    ...served.filter((row) => !inWindow.has(row.id)).map((row) => row.words),
  ];
  const q = humanUser.join('\n').slice(-laneLimit(RECALL_LANE_ID, 'chars', 'recallHead'));
  if (q.trim().length > 10) return q;
  for (let i = recent.length - 1; i >= 0; i--) {
    const c = recent[i]?.content;
    if (typeof c !== 'string') continue;
    const stripped = oneLine(stripRecallEnvelope(c));
    if (stripped.length > 10) return stripped.slice(-laneLimit(RECALL_LANE_ID, 'chars', 'recallTail'));
  }
  return '';
}


export interface RecallHit { sourceId: string }
export interface RecallVaultHit { id: string; type: string; content: string; citation?: string | null; source?: string | null; /** Set only on a sibling: the matter's name, without `matter:`. */ matter?: string }

export interface RecallLaneContext {
  agentId: string;
  includeVault: boolean;
  /** Message ids the assembled array already carries - never quoted a second time. */
  excludeIds: Set<string>;
  msgHits: RecallHit[];
  summaryHits?: RecallHit[];
  vaultHits: RecallVaultHit[];
  /** Asks engine.recently-answered already names this turn: that block owns them, so this lane skips them. */
  alreadyAnsweredAskIds: Set<string>;
  conversationId?: string | null;   // served conversation: a recalled row from ANOTHER thread gets a party label, one from this thread does not
  bridgeLines?: string[];
}

export interface RecallLanePayload {
  /** Answered pairs, newest LAST. askAt/answerAt are recorded instants; answerAtMs only orders them. */
  pairs: Array<{ ask: string; answer: string; askAt: string; answerAt: string; answerAtMs: number; preReset?: boolean }>;
  msgLines: string[];
  vaultLines: string[];
  /** The entry id of each vault line, in line order; truncation drops lines from the end. */
  vaultIds: string[];
  /**
   * Newest still-unfiled conversation archive snippets: keeps a fact told before a session reset recallable until
   * the Dreamer files it. Searched by the query, so it lives in this per-ask lane (caps: vault/retrieval.ts).
   */
  bridgeLines: string[];
  cut: boolean;
  /**
   * The COMPLETE live-commitment snapshot, or null when there is no commitment history and nothing open. `total`
   * is the whole set even when `rows` is capped (keeps "anything not listed is not owed" checkable).
   */
  snapshot: { total: number; rows: string[]; board: BoardCounts } | null;
}

const HEAD = '═══ RELEVANT MEMORY (retrieved by meaning; written earlier and may be out of date; not a message from anyone in this conversation) ═══';
const TAIL = '═══ END RELEVANT MEMORY ═══';
const PAIRS_HEAD =
  'Questions you have ALREADY ANSWERED (engine record, read from the answer stamps: the ' +
  'question was asked and you answered it. Do NOT re-run the work: restate what you ' +
  'concluded, or point at the earlier answer):';
const PAIR_ROW = (askAt: string, ask: string, answerAt: string, answer: string, preReset = false) =>
  `\n- ${askAt} you were asked: "${ask}"\n  → you answered ${answerAt}: "${answer}"${preReset ? PRE_RESET_PAIR_TAG : ''}`;
const MSG_HEAD =
  'Older messages retrieved by meaning (ordered oldest → newest; when they conflict, the ' +
  'NEWEST line supersedes the older ones):';
const VAULT_HEAD = 'From your long-term vault (retrieved by meaning):';
/** An obligation-shaped memory with NO matching commitment record: "nothing" is not "still owed". */
export const UNRESOLVED_OBLIGATION_MARK =
  '[no live commitment matches this on the work board: verify before repeating as owed]';

// The snapshot is CURRENT STATE, so it is its own block outside the END RELEVANT MEMORY frame ("written earlier").
// It carries no as-of stamp: serving a turn opens an ask row it counts, so a stamp would change every turn and
// the block must stay byte-identical until its content changes.
export const SNAPSHOT_HEAD = '═══ OPEN COMMITMENTS ═══';
export const SNAPSHOT_TAIL = '═══ END OPEN COMMITMENTS ═══';

const SNAPSHOT_SUPERSEDES =
  'This snapshot supersedes every earlier mention of what you owe: in summaries, in '
  + 'recalled memory, and earlier in this conversation.';

export const SNAPSHOT_EMPTY_BODY =
  `${SNAPSHOT_SUPERSEDES} The work board holds NO open commitments for you: every commitment `
  + 'it ever recorded is closed. Nothing is owed. If an earlier line still reads as parked, '
  + 'pending, outstanding or waiting on someone, that line is history and no longer applies: '
  + 'do not report it as current.';

const snapshotOpenBody = (total: number): string =>
  `${SNAPSHOT_SUPERSEDES} The work board holds ${total} open commitment${total === 1 ? '' : 's'} `
  + 'for you, listed below, and that is the whole of what is owed. Anything not listed here is '
  + 'not owed: do not report it as outstanding, parked, pending or waiting.';

const snapshotPartialBody = (total: number, shown: number): string =>
  `${SNAPSHOT_SUPERSEDES} The work board holds ${total} open commitment${total === 1 ? '' : 's'} `
  + 'for you, and not every title is shown here: do not tell anyone a promise was never made or is not '
  + `owed because you do not see it below.${shown > 0 ? ' work_update(action="list") shows every title.' : ''}`;

// States the REST of the board as four counts, never rows (O(1) bytes, so no cap needed).
// work_update(action="list") lists tracker items and commitment titles, not asks, and the sentence says so.
export const snapshotBoardLine = (b: BoardCounts): string =>
  `Beyond commitments, your work board holds ${b.asks} open ask${b.asks === 1 ? '' : 's'} `
  + `(${b.asksBlocked} blocked) and ${b.tracker} open tracker `
  + `item${b.tracker === 1 ? '' : 's'} (tasks and projects) of which `
  + `${b.trackerBlocked} ${b.trackerBlocked === 1 ? 'is' : 'are'} blocked. Those two counts are `
  + 'complete: they are the whole board, not a sample, so do not state a different number for '
  + 'what you have open. For the rows themselves call work_update(action="list"), which lists '
  + 'the tracker items and every commitment title, not the asks.';

function renderSnapshot(s: { total: number; rows: string[]; board: BoardCounts }): string {
  const complete = s.rows.length === s.total;
  const head = SNAPSHOT_HEAD;
  const board = snapshotBoardLine(s.board);
  if (s.total === 0) return `${head}\n${SNAPSHOT_EMPTY_BODY}\n${board}\n${SNAPSHOT_TAIL}`;
  const body = complete ? snapshotOpenBody(s.total) : snapshotPartialBody(s.total, s.rows.length);
  if (s.rows.length === 0) return `${head}\n${body}\n${board}\n${SNAPSHOT_TAIL}`;
  const shown = s.rows.map((r, i) => `${i + 1}. ${r}`);
  const hidden = s.total - s.rows.length;
  const tail = hidden > 0
    ? `\n… and ${hidden} more open commitment${hidden === 1 ? '' : 's'} not listed `
      + `(the ${s.rows.length} newest are shown; the count above is the whole set)`
    : '';
  return `${head}\n${body}\n${board}\n${shown.join('\n')}${tail}\n${SNAPSHOT_TAIL}`;
}

export function renderRecalledBlock(p: RecallLanePayload): string | null {
  const parts: string[] = [];
  if (p.pairs.length > 0) {
    parts.push(PAIRS_HEAD + p.pairs.map((x) => PAIR_ROW(x.askAt, x.ask, x.answerAt, x.answer, x.preReset)).join(''));
  }
  if (p.msgLines.length > 0) parts.push(`${MSG_HEAD}\n${p.msgLines.join('\n')}`);
  if (p.vaultLines.length > 0) parts.push(`${VAULT_HEAD}\n${p.vaultLines.join('\n')}`);
  if (p.bridgeLines.length > 0) parts.push(`${UNFILED_ARCHIVE_LABEL}\n${p.bridgeLines.join('\n')}`);
  return parts.length > 0
    ? `${HEAD}\n${parts.join('\n\n')}${p.cut ? LANE_TRUNCATION_MARKER : ''}\n${TAIL}`
    : null;
}

export function renderCommitmentsBlock(p: RecallLanePayload): string | null {
  return p.snapshot ? renderSnapshot(p.snapshot) : null;
}

// Two messages, snapshot first: the retrieved half changes with every ask but the snapshot only with the board,
// and a prefix cache breaks at the first differing token. Both share one reserve (recallLaneWorstCaseTokens);
// distinct lane tags (engine.open-commitments, msg.relevant-memory) let the receipt judge them separately.
function toLaneRender(p: RecallLanePayload): LaneRender<RecallLanePayload> | null {
  const commitments = renderCommitmentsBlock(p);
  const recalled = renderRecalledBlock(p);
  const messages = [commitments, recalled]
    .filter((c): c is string => c !== null)
    .map((content) => ({ role: 'user' as const, content }));
  if (messages.length === 0) return null;
  return { messages, tokens: renderTokens(messages), payload: p };
}

const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim();

/** The one answer to "what text of a recalled row is shown": the owner's words bare, every other
 *  person's words inside the fence their door would put them in, platform rows as they stand.
 *  Null shows nothing. Whose words these are answers to the one owner test, `ownerWords`. */
function recalledText(row: RecallRow): string | null {
  const channel = row.channel ?? '';
  const kind: ExternalKind | undefined = KIND_OF[channel];
  if (row.role !== 'user' || row.source_agent_id !== null || kind === undefined) {
    return isSyntheticRow(row.content) ? null : row.content;
  }
  const words = personWords(row);
  if (words === '') return null;
  let meta: Partial<InboundMeta> | null = null;
  try { meta = row.inbound_meta ? JSON.parse(row.inbound_meta) as Partial<InboundMeta> : null; } catch { meta = null; }
  // `0`: a recalled row counts at any age, so only the stored author can make it the owner's.
  const owner = ownerWords({ ...row, channel }, 0);
  const code = stableFenceCode(row.id, 'recall');
  if (channel === 'email') {
    // A recalled mail keeps its door's shape: the subject fenced, only the owner's own words bare.
    const account = meta?.emailAccount || 'a mailbox';
    return owner === null ? fencedMailText(account, oneLine(words).slice(0, askChars()), code)
      : fencedOwnerMail(account, meta?.emailSubject ?? '', oneLine(owner).slice(0, askChars()), code);
  }
  if (owner !== null) return words;
  // The cut lands inside the words, never inside the fence: the head and end lines stay whole.
  const body = oneLine(words).slice(0, askChars());
  const from = typeof meta?.sender === 'string' ? meta.sender : '';
  return fenceExternal(kind, from, body, meta?.authorized === false ? { code } : { addressedToAgent: true, code });
}

/** The preview of one recalled text. A fence keeps its three lines: one line and a cut would
 *  end the text inside the fence, where its END line can no longer close it. */
const previewRecalled = (text: string): string =>
  fenceRanges(text).length > 0 ? text : oneLine(text).slice(0, askChars());

/** The preview of a note, which can hold an outside text whole: cut to the preview's length before its first fence,
 *  or inside that fence, whose head and END line stay. */
const previewNote = (text: string): string => {
  const [fence] = fenceRanges(text);
  const before = oneLine(text.slice(0, fence?.headStart)).slice(0, askChars());
  if (!fence || before.length === askChars()) return before;
  return `${before}\n${text.slice(fence.headStart, Math.min(fence.bodyEnd, fence.bodyStart + askChars()))}${text.slice(fence.bodyEnd, fence.endEnd)}`;
};

interface RecallRow {
  id: string; role: string; content: string; created_at: string; agent_id: string;
  conversation_id: string | null; channel: string | null;
  lane: string; source_agent_id: string | null; a2a_thread_id: string | null; a2a_intent: string | null;
  a2a_requires_response: number | null; inbound_meta: string | null; origin_intent: string | null; sender_id: string | null;
}

/** Build the lane from hits already retrieved. Selection is similarity-ranked; raw lines are shown in
 *  chronological order so a stale statement of a since-corrected fact is never shown first. */
export function renderRecallLane(ctx: RecallLaneContext): LaneRender<RecallLanePayload> | null {
  const db = getDb();
  // A view kept to one conversation is brought no line of another.
  const kept = turnContext(ctx.agentId)?.keptTo ?? null;
  const elsewhere = (conversationId: string | null): boolean => kept !== null && conversationId !== kept;
  const ids = ctx.msgHits.map((h) => h.sourceId).filter((id) => !ctx.excludeIds.has(id));
  const pairs = ids.length > 0 ? answeredPairsForMessages(ctx.agentId, ids) : new Map<string, AnsweredPair>();
  const boundaryMs = sessionBoundaryMs(ctx.agentId);  // read once here, so the renderer stays a pure function of the payload
  // One row read whole, the same statement for a hit and for a pair's ask half.
  const recallRow = db.prepare(
    `SELECT id, agent_id, role, conversation_id, ${ROW_COLS},
            datetime(created_at/1000,'unixepoch') AS created_at
       FROM messages WHERE id = ? AND ${IN_MAIN_VIEW}`,
  );

  const seenPairs = new Set<string>();
  const pairRows: RecallLanePayload['pairs'] = [];
  const msgCandidates: Array<{ at: string; line: string }> = [];

  for (const id of ids) {
    const pair = pairs.get(id);
    if (pair) {
      if (seenPairs.has(pair.answerId)) continue;
      if (ctx.alreadyAnsweredAskIds.has(pair.askId)) continue;
      if (ctx.excludeIds.has(pair.askId) || ctx.excludeIds.has(pair.answerId)) continue;
      const askRow = recallRow.get(pair.askId) as RecallRow | undefined;
      if (!askRow || elsewhere(askRow.conversation_id)) continue;
      const ask = recalledText(askRow);
      if (ask === null) continue;
      seenPairs.add(pair.answerId);
      if (pairRows.length >= pairCap()) continue;
      pairRows.push({
        ask: previewRecalled(ask),
        answer: oneLine(pair.answerContent).slice(0, answerChars()),
        askAt: recordedInstant(pair.askAt),
        answerAt: recordedInstant(pair.answerAt),
        answerAtMs: pair.answerAt,
        ...(boundaryMs !== null && pair.askAt < boundaryMs ? { preReset: true } : {}),  // the ASK's instant decides: it is what the imperative is about
      });
      continue;
    }
    if (msgCandidates.length >= msgRowCap()) continue;
    const row = recallRow.get(id) as RecallRow | undefined;
    if (!row || typeof row.content !== 'string') continue;
    if (row.agent_id !== ctx.agentId || elsewhere(row.conversation_id)) continue;
    if (row.content.trim().startsWith('[') && row.content.includes('"type"')) continue; // tool JSON rows
    const text = recalledText(row);
    if (text === null) continue;
    const party = recalledRowLabel(row.conversation_id, ctx.conversationId);  // rule and suppression argument in `party-label.ts`
    msgCandidates.push({
      at: row.created_at,
      line: `- ${recordedInstant(row.created_at)}${party ? ` (${party})` : ''} ${row.role}: ${previewRecalled(text)}`,
    });
  }
  // Recalled summaries share the message lines' cap, so the lane's worst case is unchanged. A summary is dated by
  // the newest message it covers, in the messages' `at` form, so the order holds whenever it was written.
  for (const h of ctx.summaryHits ?? []) {
    if (msgCandidates.length >= msgRowCap()) break;
    const s = db.prepare('SELECT content, subject_key, COALESCE(datetime(latest_at), created_at) AS at FROM summaries WHERE id = ? AND agent_id = ?')
      .get(h.sourceId, ctx.agentId) as { content: string; subject_key: string | null; at: string } | undefined;
    if (s && !elsewhere(s.subject_key?.startsWith('conv:') ? s.subject_key.slice(5) : null)) msgCandidates.push({ at: s.at, line: `- ${recordedInstant(s.at)} summary: ${previewNote(s.content)}` });
  }
  msgCandidates.sort((a, b) => a.at.localeCompare(b.at));

  // The snapshot is built first: whether it renders decides whether per-hit obligation serving runs (two answers
  // to "what do I owe" would be a parallel memory). The gate is the whole board, not only commitment history;
  // `board` is read once for both the decision and the render.
  const board = openBoardCounts(ctx.agentId);
  const publishesSnapshot = hasCommitmentHistory(ctx.agentId) || board.asks > 0 || board.tracker > 0;
  const snapshot = publishesSnapshot
    ? (() => {
        const rows: LiveCommitment[] = liveCommitments(ctx.agentId);
        return {
          total: rows.length,
          rows: kept !== null ? [] : rows.slice(0, snapshotRowCap()).map((r) =>
            `[${r.id}] ${oneLine(r.title || '(no description)').slice(0, snapshotTitleChars())} `
            + `(${r.state}, opened ${recordedInstant(r.openedAt)})`),
          // Read with the same predicate as the commitment set (closed_at IS NULL), so the block cannot state two boards.
          board,
        };
      })()
    : null;

  const vault: Array<{ id: string; line: string }> = [];
  const siblings: string[] = [];
  if (ctx.includeVault) {
    for (const e of ctx.vaultHits) {
      // A sibling has its own cap and never counts against the ordinary lines'.
      if (e.matter === undefined ? vault.length >= vaultRowCap() : siblings.length >= siblingRowCap()) continue;
      // A recalled promise is resolved against the work board before it is served as owed; a dead one would be wrong.
      const verdict = obligationVerdict(e.content);
      if (verdict.kind === 'closed') continue;  // the spine says it is not owed: it is not memory, it is noise
      // While the snapshot lists every commitment, obligation-shaped hits are its material; a turn kept to one
      // conversation is shown none from elsewhere. Otherwise each hit renders as itself.
      if (snapshot !== null && (kept !== null || snapshot.rows.length === snapshot.total) && verdict.kind !== 'not-an-obligation') continue;
      // The citation and the source's words lead and share the preview's room, so the lane's worst case is unchanged.
      const source = formatCitationSuffix(e.citation).trim().replace(/^(\[source: .{80}).+\]$/, '$1…]');
      const note = formatSourceNote(e.source ?? '').replace(/^, /, '');
      const line = e.matter === undefined
        ? `- [vault:${e.type}] ${oneLine(`${source} ${note ? `[${note}] ` : ''}${e.content}`).slice(0, vaultChars())}`
        : `- (same matter: ${e.matter}) ${note ? `[${note}] ` : ''}${oneLine(e.content)}`.slice(0, siblingChars());
      const full = verdict.kind === 'unresolvable' ? `${line} ${UNRESOLVED_OBLIGATION_MARK}` : line;
      if (e.matter === undefined) vault.push({ id: e.id, line: full });
      else siblings.push(full);
    }
    // Sorted on the line: the same set renders in the same bytes whatever the ranking, with no implied chronology.
    vault.sort((a, b) => (a.line < b.line ? -1 : a.line > b.line ? 1 : 0));
    siblings.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  }

  // Oldest first by answer time, ties on the answer text: a pure function of the set, not of the ranking.
  pairRows.sort((a, b) => a.answerAtMs - b.answerAtMs || a.answer.localeCompare(b.answer));
  const render = toLaneRender({
    pairs: pairRows,
    msgLines: msgCandidates.map((c) => c.line),
    // Siblings go last: truncation drops from the end, so a squeeze drops them before an ordinary line.
    vaultLines: [...vault.map((v) => v.line), ...siblings],
    vaultIds: vault.map((v) => v.id),
    bridgeLines: kept === null ? ctx.bridgeLines ?? [] : [],
    cut: false,
    snapshot,
  });
  if (!render) return null;
  const max = recallLaneWorstCaseTokens();
  return render.tokens > max ? truncateRecallLane(render, max) : render;
}

/**
 * Shrink to fit in a declared order: bridge, vault, raw recalled lines, older conclusions, quote lengths, then
 * snapshot rows. The lane is never emptied while it holds a row, because a lane that can only be taken whole
 * gets dropped whole (`lanes.ts`, the truncate contract).
 */
export const truncateRecallLane: Lane<RecallLaneContext, RecallLanePayload>['truncate'] = (
  render, maxTokens,
) => {
  const p = render.payload;
  if (!p || render.tokens <= maxTokens) return render;
  const attempt = (next: RecallLanePayload): LaneRender<RecallLanePayload> | null => {
    const r = toLaneRender(next);
    return r && r.tokens <= maxTokens ? r : null;
  };
  const state: RecallLanePayload = { ...p, cut: true };

  // The unfiled-archive bridge goes first: it is raw un-distilled conversation, the least curated material in the lane.
  while (state.bridgeLines.length > 0) {
    state.bridgeLines = state.bridgeLines.slice(0, -1);
    const r = attempt(state);
    if (r) return r;
  }

  while (state.vaultLines.length > 0) {
    state.vaultLines = state.vaultLines.slice(0, -1);
    const r = attempt(state);
    if (r) return r;
  }
  while (state.msgLines.length > 0) {
    state.msgLines = state.msgLines.slice(1);
    const r = attempt(state);
    if (r) return r;
  }
  while (state.pairs.length > 1) {
    // Drop the OLDEST conclusion first; the newest is the one a follow-up is binding to.
    state.pairs = state.pairs.slice(1);
    const r = attempt(state);
    if (r) return r;
  }
  if (state.pairs.length === 1) {
    const floor = quotedFloor();
    const only = state.pairs[0];
    for (const len of [answerChars(), 160, 120, 80, floor]) {
      state.pairs = [{
        ...only,
        ask: only.ask.slice(0, Math.max(floor, len)),
        answer: only.answer.slice(0, Math.max(floor, len)),
      }];
      const r = attempt(state);
      if (r) return r;
    }
  }
  // The snapshot goes last, rows before its sentence: it is the current truth about what is owed, so it gives way
  // only when nothing else is left. The elision line keeps the count true; the preamble is never dropped.
  while (state.snapshot !== null && state.snapshot.rows.length > 0) {
    state.snapshot = { ...state.snapshot, rows: state.snapshot.rows.slice(0, -1) };
    const r = attempt(state);
    if (r) return r;
  }
  // Nothing left to give: return the smaller of the shrunk render and the one handed in, since below a certain size
  // the frames plus the truncation marker cost more than the quotes they replace. The reserve is derived to make
  // this unreachable in production; reaching it means a caller passed a maxTokens the lane never agreed to.
  const shrunk = toLaneRender(state);
  return shrunk && shrunk.tokens < render.tokens ? shrunk : render;
};

/** The worst case the renderer can produce under its own declared caps, derived by calling it. Lazy and
 *  memoised: laneLimit throws on an undeclared key, so a load-time constant would be a startup crash. */
let worstCase: number | null = null;
export function recallLaneWorstCaseTokens(): number {
  if (worstCase !== null) return worstCase;
  // The widest stamp recordedInstant returns: its en-US format is fixed-width (every short month is 3 chars),
  // so any instant gives this width and the derivation stays a pure function.
  const longest = recordedInstant('2026-09-30T23:41:59Z');  // the one formatter, fixed width
  const render = toLaneRender({
    pairs: Array.from({ length: pairCap() }, (_unused, i) => ({
      ask: 'x'.repeat(askChars()),
      answer: 'x'.repeat(answerChars()),
      askAt: longest,
      answerAt: longest,
      answerAtMs: i,
    })),
    msgLines: Array.from({ length: msgRowCap() }, () =>
      `- ${longest} assistant: ${'x'.repeat(askChars())}`),
    vaultLines: [
      ...Array.from({ length: vaultRowCap() }, () =>
        `- [vault:preference] ${'x'.repeat(vaultChars())}`),
      // A sibling line is cut to its own preview width, so its widest form is exactly that many characters.
      ...Array.from({ length: siblingRowCap() }, () =>
        `- (same matter: ${'x'.repeat(vaultChars())}) ${'x'.repeat(vaultChars())}`.slice(0, siblingChars())),
    ],
    vaultIds: [],
    bridgeLines: unfiledArchiveWorstCaseLines(),
    // The truncation marker is inside the worst case, so a truncated render never exceeds the reserve.
    cut: true,
    snapshot: {
      // Above the cap so the elision line is inside the worst case too.
      total: snapshotRowCap() + 1,
      rows: Array.from({ length: snapshotRowCap() }, () =>
        `[cmt:000000000000] ${'x'.repeat(snapshotTitleChars())} (abandoned, opened ${longest})`),
      // The board line renders no rows, so its size is its four numbers: five digits is the widest count a
      // board could plausibly reach, and every plural branch is taken.
      board: { asks: 99_999, asksBlocked: 99_999, tracker: 99_999, trackerBlocked: 99_999 },
    },
  });
  worstCase = render?.tokens ?? 0;
  return worstCase;
}

const RELEVANT_MEMORY_CACHE_MS = 60_000;

/** The lane's two halves, returned separately so the loop injects commitments ahead of the per-ask half.
 *  One retrieval, one render, two messages. */
export interface RecallLaneBlocks {
  commitments: string | null;
  recall: string | null;
  /** The vault entries the recall half rendered: the turn records them as used. */
  vaultIds: string[];
}

const EMPTY_BLOCKS: RecallLaneBlocks = { commitments: null, recall: null, vaultIds: [] };

// Derived-data cache only (loss = recompute), keyed by agent, vault flag, conversation and sharing scope and
// validated by query text, so N tool iterations of one turn run the vector search (and one query embed) at most once.
// It holds the search's answer, never the render: the snapshot and the lines are read from the database each call.
type RecallAnswer = Awaited<ReturnType<typeof retrieveByMeaning>>[number];
const NOTHING_FOUND: RecallAnswer = { msgHits: [], summaryHits: [], vaultHits: [], bridgeLines: [] };
const recallCache = new Map<string, { at: number; queryText: string; answer: RecallAnswer }>();

// Warn at most once per outage window when the query embed is unavailable and we degrade to FTS.
let lastEmbedDegradeWarnAt = 0;

function ftsMessageHits(query: string, agentId: string, limit: number): RecallHit[] {
  try {
    const db = getDb();
    const safe = ftsSafeQuery(query, laneLimit(RECALL_LANE_ID, 'chars', 'queryWords'));
    if (!safe) return [];
    // Only the agent's newest rows are ranked (a floor of 0 reads them all); the match stays the outer loop.
    const rows = db.prepare(
      `SELECT m.id FROM messages_fts fts CROSS JOIN messages m ON m.rowid = fts.rowid
        WHERE messages_fts MATCH ? AND m.agent_id = ? AND fts.rowid > ? ORDER BY rank LIMIT ?`,
    ).all(safe, agentId, agentMessagesFloor(db, agentId), limit) as Array<{ id: string }>;
    return rows.map((r) => ({ sourceId: r.id }));
  } catch {
    return [];
  }
}

/** Each query's older messages, summaries, vault entries and unfiled-archive lines, from ONE walk of the stored
 *  vectors. A query with no embedding falls back to the word search for messages and the listing for the vault.
 *  On a turn serving a Project Only person only what also relates to their project is kept, with no fallbacks. */
export async function retrieveByMeaning(
  agentId: string,
  queries: Array<{ text: string; embedding: Float32Array | null }>,
  opts: {
    kinds: Array<'message' | 'summary'>; includeVault: boolean; includeArchives: boolean; excludeIds: Set<string>;
    perQuery: { message: number; summary: number; vault: number };
  },
): Promise<Array<{ msgHits: RecallHit[]; summaryHits: RecallHit[]; vaultHits: RecallVaultHit[]; bridgeLines: string[] }>> {
  const line = laneLimit(RECALL_LANE_ID, 'retrieval', 'messageMinSimilarity');
  const sharing = (await import('../services/channel-safe-senders.js')).turnSharing(agentId);
  const scoped = sharing?.sharing_level === 'project_only';
  let mustRelateTo: { vector: Float32Array; line: number } | undefined;
  if (scoped && sharing.description) {
    try {
      const { generateEmbedding } = await import('./embeddings.js');
      mustRelateTo = { vector: await generateEmbedding(sharing.description, { agentId }), line: laneLimit(RECALL_LANE_ID, 'retrieval', 'projectMinSimilarity') };
    } catch { /* nothing can be shown to relate to the project, so nothing is put forward */ }
  }
  if (scoped && !mustRelateTo) return queries.map(() => NOTHING_FOUND);
  const { vectorSearchMany } = await import('./vector-search.js');
  const embedded = queries.flatMap((q) => (q.embedding ? [q.embedding] : []));
  const answers = embedded.length > 0
    ? await vectorSearchMany(embedded, agentId, {
        kinds: opts.kinds,
        limit: { message: opts.perQuery.message, summary: opts.perQuery.summary },
        minSimilarity: line,
        mustRelateTo,
      })
    : [];
  // All vault lookups are scoped to THIS agent's vault; personalOnly keeps squad-namespaced entries out of recall.
  const vault = opts.includeVault ? await import('../vault/store.js') : null;
  const pinnedIds = opts.includeVault
    ? new Set((await import('../vault/retrieval.js')).pinnedContextSection(agentId).entryIds)
    : new Set<string>();
  let next = 0;
  const results = [];
  for (const q of queries) {
    if (scoped && !q.embedding) { results.push(NOTHING_FOUND); continue; }
    const answer = q.embedding ? answers[next++] ?? {} : null;
    const msgHits: RecallHit[] = answer
      ? (answer.message ?? []).filter((h) => !opts.excludeIds.has(h.sourceId))
      : ftsMessageHits(q.text, agentId, laneLimit(RECALL_LANE_ID, 'retrieval', 'ftsLimit'));
    const vaultHits: RecallVaultHit[] = [];
    if (vault) {
      const hits = q.embedding
        ? await vault.semanticSearch(q.text, {
            limit: opts.perQuery.vault,
            minSimilarity: laneLimit(RECALL_LANE_ID, 'retrieval', 'vaultMinSimilarity'),
            queryEmbedding: q.embedding, agentId, personalOnly: true, mustRelateTo,
          })
        // Embed-outage fallback, run every turn of an outage: listEntriesBounded is listEntries off-thread.
        : await vault.listEntriesBounded({
            search: q.text, limit: laneLimit(RECALL_LANE_ID, 'retrieval', 'vaultEntryLimit'), agentId, includeOwnerScope: true,
          });
      for (const e of hits) {
        // Skipped only when the pinned block rendered it: a pin past the block's cap is still recallable.
        if (!pinnedIds.has(e.id)) vaultHits.push({ id: e.id, type: e.type, content: e.content, citation: e.citation, source: e.source });
      }
      // What else belongs with a hit is its matter: the other memories carrying the same tag, at most three
      // matters and four memories per matter. On a scoped turn a sibling must relate to the project too.
      const matters = [...new Set(hits.flatMap((e) => e.tags.filter((t) => t.startsWith('matter:'))))].slice(0, 3);
      for (const tag of matters) {
        const kin = await vault.listEntriesBounded({
          tag, agentId, includeOwnerScope: true, limit: 4 + hits.filter((e) => e.tags.includes(tag)).length,
        });
        const kept = kin.filter((e) => !pinnedIds.has(e.id) && !vaultHits.some((h) => h.id === e.id))
          .filter((e) => !mustRelateTo || (e.embedding !== null && e.embeddingModel === embeddingModelKey() && cosineSimilarity(
            mustRelateTo.vector,
            new Float32Array(e.embedding.buffer, e.embedding.byteOffset, e.embedding.length / 4),
          ) >= mustRelateTo.line))
          .slice(0, 4);
        for (const e of kept) {
          vaultHits.push({ id: e.id, type: e.type, content: e.content, citation: e.citation, source: e.source, matter: tag.slice('matter:'.length) });
        }
      }
    }
    // The unfiled-archive bridge searches by the query, so it lives in this per-ask lane, not the cacheable vault prefix.
    let bridgeLines: string[] = [];
    if (opts.includeArchives && !scoped) {
      try {
        const { unfiledArchiveBridgeLines } = await import('../vault/retrieval.js');
        bridgeLines = unfiledArchiveBridgeLines(agentId, q.text);
      } catch { /* best effort: a failed bridge costs the bridge, never the lane */ }
    }
    results.push({ msgHits, summaryHits: answer?.summary ?? [], vaultHits, bridgeLines });
  }
  return results;
}

/** The hits as the vault holds them now: the cached search may be older than a correction or a deletion. */
function asStored(hits: RecallVaultHit[]): RecallVaultHit[] {
  const row = getDb().prepare('SELECT type, content, citation, source FROM vault_entries WHERE id = ? AND is_obsolete = 0');
  return hits.flatMap((hit) => {
    const now = row.get(hit.id) as Pick<RecallVaultHit, 'type' | 'content' | 'citation' | 'source'> | undefined;
    return now ? [{ ...hit, ...now }] : [];
  });
}

export async function buildRecallLaneMessage(
  agentId: string,
  includeVault: boolean,
  conversationId: string | null,
  viewFromSeq?: number,
): Promise<RecallLaneBlocks> {
  const queryText = buildPerTurnRecallQuery(agentId);
  // Ten characters or fewer is nothing to search by. The commitments snapshot is read from the board all the same.
  const searchable = queryText.trim().length > 10;
  const { turnSharing } = await import('../services/channel-safe-senders.js');
  const sharing = turnSharing(agentId);
  const projectOnly = sharing?.sharing_level === 'project_only';
  const scope = projectOnly ? `po:${sharing.description ?? ''}` : '-';
  const cacheKey = `${agentId}::${includeVault ? 'v' : 'm'}::${conversationId ?? '-'}::${scope}`;
  const cached = recallCache.get(cacheKey);
  const fresh = cached && cached.queryText === queryText && Date.now() - cached.at < RELEVANT_MEMORY_CACHE_MS;

  let queryEmbedding: Float32Array | null = null;
  if (searchable && !fresh) try {
    const { generateEmbedding } = await import('./embeddings.js');
    queryEmbedding = await generateEmbedding(queryText, { agentId });
  } catch (err) {
    if (Date.now() - lastEmbedDegradeWarnAt > 300_000) {
      lastEmbedDegradeWarnAt = Date.now();
      logger.warn('per-turn recall: query embed unavailable, degrading to FTS', {
        error: err instanceof Error ? err.message : String(err),
      }, agentId);
    }
  }

  let blocks: RecallLaneBlocks = EMPTY_BLOCKS;
  try {
    // The view already shows these rows, and the next message is not for recall to show early.
    const excludeIds = new Set([...idsInView(agentId, viewFromSeq), ...idsAwaitingPickup(agentId)]);

    const alreadyAnsweredAskIds = new Set(
      conversationId
        ? recentlyAnsweredAsks(agentId, conversationId, RECENTLY_ANSWERED_LIMIT).map((a) => a.askId)
        : [],
    );

    const answer = !searchable ? NOTHING_FOUND : fresh ? cached.answer : (await retrieveByMeaning(
      agentId, [{ text: queryText, embedding: queryEmbedding }], {
        kinds: projectOnly ? ['message'] : ['message', 'summary'], includeVault, includeArchives: includeVault, excludeIds,
        perQuery: {
          message: laneLimit(RECALL_LANE_ID, 'retrieval', 'messageLimit'),
          summary: laneLimit(RECALL_LANE_ID, 'retrieval', 'summaryLimit'),
          vault: laneLimit(RECALL_LANE_ID, 'retrieval', 'vaultLimit'),
        },
      }))[0];
    if (searchable && !fresh) {
      for (const [key, held] of recallCache) if (Date.now() - held.at >= RELEVANT_MEMORY_CACHE_MS) recallCache.delete(key);
      recallCache.set(cacheKey, { at: Date.now(), queryText, answer });
    }
    const { msgHits, summaryHits, bridgeLines } = answer;
    const vaultHits = asStored(answer.vaultHits);

    const render = renderRecallLane({
      agentId, includeVault, excludeIds, msgHits, summaryHits, vaultHits, alreadyAnsweredAskIds, bridgeLines, conversationId,
    });
    // Read off the payload the fitted render carries, not off messages[0]: after truncate the array may hold one
    // message or two, depending on which half survived.
    const p = render?.payload;
    blocks = p
      ? { commitments: renderCommitmentsBlock(p), recall: renderRecalledBlock(p), vaultIds: p.vaultIds.slice(0, p.vaultLines.length) }
      : EMPTY_BLOCKS;
  } catch (err) {
    logger.debug('recall lane retrieval failed', {
      error: err instanceof Error ? err.message : String(err),
    }, agentId);
  }

  return blocks;
}
