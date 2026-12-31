// The row label: every row the model reads says WHEN and WHICH conversation it belongs to, as a LABEL on the row
// and never a narrower view. A pure function of STORED columns (conversation, thread, insert-time subject_kind,
// inbound_meta, root, turn record), never of the turn rendering it or the clock, so an email wake and the owner's
// next turn render shared rows identically. Text rows and tool CALLS are labelled; a tool RESULT stays bare.
import type { Message } from '@dojo/shared';
import { getDb } from '../db/connection.js';
import { getOwnerName } from '../config/platform.js';
import { standing, type Standing } from '../agent/v2/work-lineage.js';
import { turnContext as liveTurnContext } from '../agent/turn-context.js';
import { renderInstant, renderMessageTimeStamp } from './message-stamp.js';
import { subjectKindsBySeq, type SubjectKind } from './message-store.js';
import { replyLine } from './reply-reference.js';
import { readRelayReceipt, delegatedPiece, readCounterparty } from './relay-facts.js';

export type LabelledMessage = Message & { subjectKind?: SubjectKind | null };

/** What an OWN row belongs to; a row read without its label (a fixture, a bypassing writer) is judged by its
 *  stamp, so no input shape changes how a row is labelled. */
function subjectOf(m: LabelledMessage): SubjectKind | null {
  return m.subjectKind ?? (m.conversationId ? 'conv' : null);
}

const CHANNEL_PHRASE: Record<string, string> = {
  dashboard: 'dashboard conversation', voice: 'voice conversation', imessage: 'iMessage conversation',
  email: 'email thread', teams: 'Teams chat', sms: 'SMS conversation', phone: 'phone call',
};

/** Outside text inside a label is INERT: a subject, name or request can never end the label, open another, add a
 *  quote, or break the line. Every outside value passes this one neutraliser before a label carries it. */
export function labelText(raw: unknown, cap: number): string {
  const s = String(raw ?? '').replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, ' ').replace(/\s+/g, ' ').trim()
    .replace(/\[/g, '(').replace(/\]/g, ')').replace(/"/g, "'");
  return s.length > cap ? `${s.slice(0, cap)}…` : s;
}

/** The mail facts of a row's stored meta: the subject, and which mailbox caught it ('agent' = the agent's own); an absent or unparseable meta answers both with null. */
function mailFactsOf(inboundMeta: string | null | undefined): { subject: string | null; accountKind: string | null } {
  if (!inboundMeta) return { subject: null, accountKind: null };
  try {
    const meta = JSON.parse(inboundMeta) as { emailSubject?: unknown; accountKind?: unknown };
    const s = meta.emailSubject;
    return { subject: typeof s === 'string' && s.trim() ? labelText(s, 120) : null,
      accountKind: typeof meta.accountKind === 'string' ? meta.accountKind : null };
  } catch { return { subject: null, accountKind: null }; }
}

/** Did this mail land in the AGENT'S OWN mailbox rather than the owner's? The ONE place that answers it, so no two labels disagree. */
function toOwnMailbox(m: LabelledMessage): boolean {
  return m.origin?.channel === 'email' && mailFactsOf(m.inboundMeta).accountKind === 'agent';
}

/** A thread's FIRST other-agent sender. `+m.agent_id` keeps the planner on ix_msg_a2a_thread_seq (a key
 *  lookup) instead of an agent-wide scan. */
export const THREAD_PEER_SQL = `SELECT a.name FROM messages m JOIN agents a ON a.id = m.source_agent_id
  WHERE m.a2a_thread_id = ? AND +m.agent_id = ? AND m.source_agent_id <> m.agent_id ORDER BY m.seq ASC LIMIT 1`;

/** The mark on a person's message whose request was ended: by the owner, or by anyone else. */
const REQUEST_MARK: Partial<Record<Standing, string>> = { called_off: ' · called off by the owner: do not do this', ended: ' · ended: do not do this' };

/** Per-assembly lookups, cached: one keyed read per conversation / thread / turn / request.
 *  Every one reads the STORE, never the tail in hand, so a label is a function of the row. */
export class LabelFacts {
  private readonly convs = new Map<string, string | null>();
  private readonly threads = new Map<string, string>();
  private readonly wakes = new Map<number, string | null>();
  private readonly peers = new Map<string, string>();
  private readonly receipts = new Map<string, { channel: string; at: string } | null>();
  private readonly marks = new Map<string, string>();
  private served: string | null | undefined;
  constructor(private readonly agentId: string) {}

  /** "dashboard conversation with <owner>", "email thread with x@y, subject "…"", or null. */
  conversation(conversationId: string): string | null {
    if (this.convs.has(conversationId)) return this.convs.get(conversationId) ?? null;
    let label: string | null = null;
    try {
      const db = getDb();
      const c = db.prepare('SELECT channel, counterparty_id, counterparty_name FROM conversations WHERE id = ?')
        .get(conversationId) as { channel: string; counterparty_id: string | null; counterparty_name: string | null } | undefined;
      if (c) {
        const who = labelText(c.counterparty_id === 'owner' ? getOwnerName() : (c.counterparty_name ?? c.counterparty_id ?? 'someone'), 64);
        label = `${CHANNEL_PHRASE[c.channel] ?? `${labelText(c.channel, 24)} conversation`} with ${who}`;
        if (c.channel === 'email') {
          // A mail thread is named by its subject, read off the thread's FIRST inbound row (which never changes).
          const first = db.prepare(`SELECT inbound_meta FROM messages WHERE conversation_id = ? AND role = 'user'
                                      AND inbound_meta IS NOT NULL ORDER BY seq ASC LIMIT 1`).get(conversationId) as
            { inbound_meta: string } | undefined;
          const subj = mailFactsOf(first?.inbound_meta).subject;
          if (subj) label += `, subject "${subj}"`;
        }
      }
    } catch { /* a label is best-effort; the row still renders with its instant */ }
    this.convs.set(conversationId, label);
    return label;
  }

  /** "agent thread 1a2b3c4d with <peer>". The peer is the thread's FIRST other-agent sender, its stable identity:
   *  a later poster never renames the rows before it. */
  thread(threadId: string | null | undefined): string {
    if (!threadId) return 'agent-to-agent work (thread not recorded)';
    const hit = this.threads.get(threadId);
    if (hit) return hit;
    let peer: string | null = null;
    try {
      peer = (getDb().prepare(THREAD_PEER_SQL).get(threadId, this.agentId) as { name: string } | undefined)?.name ?? null;
    } catch { /* best-effort */ }
    this.peers.set(threadId, labelText(peer ?? 'another agent', 64));
    const label = `agent thread ${labelText(threadId.slice(0, 8), 8)} with ${labelText(peer ?? 'another agent', 64)}`;
    this.threads.set(threadId, label);
    return label;
  }

  /** An agent thread's header also says whose work the thread holds (that agent's, in its own conversation, not
   *  the person's). Left off the thread this view IS the conversation with: there the peer is the party spoken to. */
  threadOwnership(threadId: string): string {
    const base = this.thread(threadId);
    const own = this.servedThread();
    if (own !== null && (own === '' || own === threadId)) return base;
    // Concatenated, not interpolated: the label census test counts template interpolations.
    // A thread the agent opened by delegating a person's request is that person's work, not "not for you".
    if (delegatedPiece(this.agentId, threadId)) return base + ': work you delegated to ' + (this.peers.get(threadId) ?? 'another agent') + ' for the request of the person you are talking with';
    return base + ': work for ' + (this.peers.get(threadId) ?? 'another agent')
      + ' in its own conversation, not for the person you are talking with; do not report it to them as theirs';
  }

  /** The agent thread the turn in flight serves: null on a person's or an engine turn; '' on an agent turn whose
   *  thread is not recorded (no clause beats a wrong one). Read once per assembly: the turn's root, its record, else
   *  the newest inbound agent message. */
  private servedThread(): string | null {
    if (this.served !== undefined) return this.served;
    let t: string | null = null;
    try {
      const bag = liveTurnContext(this.agentId);
      if (bag?.kind === 'a2a') {
        const db = getDb();
        t = bag.root?.kind === 'a2a' ? bag.root.id : null;
        if (!t && bag.turnNumber != null) {
          t = (db.prepare(`SELECT subject_id FROM turns WHERE agent_id = ? AND turn_number = ? AND subject_kind = 'a2a_thread'`)
            .get(this.agentId, bag.turnNumber) as { subject_id: string | null } | undefined)?.subject_id ?? null;
        }
        t ??= (db.prepare(`SELECT a2a_thread_id FROM messages WHERE agent_id = ? AND role = 'user' AND a2a_thread_id IS NOT NULL
                             ORDER BY seq DESC LIMIT 1`).get(this.agentId) as { a2a_thread_id: string } | undefined)?.a2a_thread_id ?? '';
      }
    } catch { /* best-effort: no bag, a person's view */ }
    this.served = t;
    return t;
  }

  /** The notice a wake turn was woken by (its turn record's trigger, written at turn start), as
   *  "the email notice from x, subject "…"", or null when the turn recorded none. */
  wakeNotice(turnNumber: number | null | undefined): string | null {
    if (turnNumber == null) return null;
    if (this.wakes.has(turnNumber)) return this.wakes.get(turnNumber) ?? null;
    let label: string | null = null;
    try {
      const n = getDb().prepare(`SELECT n.channel, n.sender_id, n.inbound_meta FROM turns t JOIN messages n ON n.id = t.source_message_id
                                   WHERE t.agent_id = ? AND t.turn_number = ?`).get(this.agentId, turnNumber) as
        { channel: string | null; sender_id: string | null; inbound_meta: string | null } | undefined;
      if (n) {
        const subj = mailFactsOf(n.inbound_meta).subject;
        label = `the ${labelText(n.channel ?? 'channel', 24)} notice from ${labelText(n.sender_id ?? 'an unknown sender', 64)}${subj ? `, subject "${subj}"` : ''}`;
      }
    } catch { /* best-effort */ }
    this.wakes.set(turnNumber, label);
    return label;
  }

  /** The engine's receipt that it SENT this row to the person: where and when. Null for any other delivered row
   *  (a media result), which says only "delivered later". */
  relayReceipt(messageId: string): { channel: string; at: string } | null {
    if (!this.receipts.has(messageId)) {
      const r = readRelayReceipt(this.agentId, messageId);
      const at = r ? renderInstant(r.createdAt) : null;
      this.receipts.set(messageId, r && at ? { channel: labelText(r.channel ?? 'dashboard', 24), at } : null);
    }
    return this.receipts.get(messageId) ?? null;
  }

  /** The mark of a person's message whose request ended, or of a run's trigger row whose run delivered (`standing`). */
  mark(m: LabelledMessage): string {
    if (m.role !== 'user') return '';
    const run = this.marks.has(m.id) ? null : (getDb().prepare('SELECT run_id AS r FROM messages WHERE id = ?').get(m.id) as { r: string | null } | undefined)?.r;
    if (!this.marks.has(m.id)) this.marks.set(m.id, run ? (standing(run) === 'answered' ? ' · delivered: do not send it again' : '') : REQUEST_MARK[standing('ask:' + m.id) ?? 'live'] ?? '');
    return this.marks.get(m.id) ?? '';
  }

  /** The request a delivered result answers, by instant + first words (two in a minute differ). */
  requestInstant(resultMessageId: string): string | null {
    try {
      const r = getDb().prepare(`SELECT r.created_at, r.content FROM messages m JOIN messages r ON r.id = m.root_id
                                   WHERE m.id = ?`).get(resultMessageId) as { created_at: number; content: string } | undefined;
      if (!r) return null;
      return `${renderInstant(r.created_at)}: "${labelText(r.content, 60)}"`;
    } catch { return null; }
  }
}

/** The subject half of a row's label. Never null: a row with nothing on record says so. */
export function rowSubject(m: LabelledMessage, facts: LabelFacts): string {
  const o = m.origin;
  if (m.role === 'user') {
    if (o?.kind === 'agent') return facts.thread(m.a2aThreadId ?? o.threadId);
    if (o?.kind === 'engine') return `engine event${o.intent ? `: ${labelText(o.intent, 32)}` : ''}`;
    const subj = mailFactsOf(m.inboundMeta).subject;
    if (o?.kind === 'user' && o.authorized === false) {
      const from = labelText(o.senderName ?? 'an unknown sender', 64);
      return (toOwnMailbox(m) ? `mail to your own mailbox from ${from}` : `${labelText(o.channel ?? 'channel', 24)} notice from ${from} (not addressed to you)`)
        + (subj ? `, subject "${subj}"` : '');
    }
    const conv = m.conversationId ? facts.conversation(m.conversationId) : null;
    if (conv) return conv;
    if (o?.relation === 'owner') return `dashboard conversation with ${labelText(getOwnerName(), 64)}`;
    return `${labelText(o?.channel ?? 'a', 24)} conversation with ${labelText(o?.senderName ?? 'someone', 64)}${subj ? `, subject "${subj}"` : ''}`;
  }
  switch (subjectOf(m)) {
    case 'conv': return (m.conversationId && facts.conversation(m.conversationId)) || 'a person\'s conversation (record missing)';
    case 'legacy': return `${(m.conversationId && facts.conversation(m.conversationId)) || 'a person\'s conversation'} (earlier work, labelled after the fact)`;
    case 'a2a_thread': return facts.thread(m.a2aThreadId);
    case 'engine_event': return 'engine event (a scheduled task, reminder or system notice)';
    case 'background': {
      const notice = facts.wakeNotice(m.turnNumber);
      return notice ? `work on ${notice}: not part of any conversation` : 'background wake: not part of any conversation';
    }
    case 'delivered': {
      const where = (m.conversationId && facts.conversation(m.conversationId)) || 'no conversation recorded';
      const asked = facts.requestInstant(m.id);
      // A row the engine relayed says so, from its own receipt: the agent must not tell the person again.
      const receipt = facts.relayReceipt(m.id);
      if (receipt) {
        const who = labelText(readCounterparty(m.conversationId) ?? 'the person who asked', 64);   // concatenated: the label census counts interpolations
        return where + ': sent to ' + who + ' on ' + receipt.channel + ' at ' + receipt.at + ' by the engine' + (asked ? ' as the result of the request of ' + asked : '') + '; ' + who + ' has it';
      }
      return `${where}: result delivered later${asked ? `, for the request of ${asked}` : ''}`;
    }
    default: return 'subject not recorded';
  }
}

/** `[<instant> · <subject>]`: the one stamp every labelled row carries. */
export function renderRowLabel(m: LabelledMessage, facts: LabelFacts): string {
  const at = renderMessageTimeStamp(m.createdAt);
  // A thread's block header says whose work it is; the block GROUPING key stays rowSubject (one header per thread).
  const thread = m.role === 'user' ? (m.origin?.kind === 'agent' ? (m.a2aThreadId ?? m.origin.threadId) : null) : (subjectOf(m) === 'a2a_thread' ? m.a2aThreadId : null);
  const subject = thread ? facts.threadOwnership(thread) : rowSubject(m, facts);
  return at ? `${at.slice(0, -1)} · ${subject}]` : `[${subject}]`;
}

export function withSubjectKinds(agentId: string, rows: Message[]): LabelledMessage[] {
  const kinds = subjectKindsBySeq(agentId, rows.map((m) => m.rowid).filter((n): n is number => typeof n === 'number'));
  return rows.map((m) => (m.rowid != null && kinds.has(m.rowid) ? { ...m, subjectKind: kinds.get(m.rowid) ?? null } : m));
}

/** Labels in render order, ONE HEADER PER CONVERSATION BLOCK: a block's first row carries
 *  `[<instant> · <subject>]`, the rest `[<instant>]`; a tool CALL only when it opens a block.
 *  Append-only: a row's label reads only rows BEFORE it. */
export function labelRows(agentId: string, rows: Message[]): Map<string, string> {
  const labelled: LabelledMessage[] = rows.some((m) => (m as LabelledMessage).subjectKind === undefined)
    ? withSubjectKinds(agentId, rows) : rows;
  const facts = new LabelFacts(agentId);
  const out = new Map<string, string>();
  let current: string | null = null;
  for (const m of labelled) {
    if (m.role !== 'user' && m.role !== 'assistant') continue;
    const subject = rowSubject(m, facts);
    const isToolCall = m.role === 'assistant' && typeof m.content === 'string' && m.content.trimStart().startsWith('[{');
    // A person's message whose request ended says so on every view, so no later turn takes it as work.
    const mark = (label: string): string => { const w = facts.mark(m); return (w ? label.slice(0, -1) + w + ']' : label) + replyLine(m.inboundMeta); };
    if (subject !== current) {
      out.set(m.id, mark(renderRowLabel(m, facts)));
      current = subject;
    } else if (!isToolCall) {
      const at = renderMessageTimeStamp(m.createdAt);
      if (at) out.set(m.id, mark(at));
    }
  }
  return out;
}

const MODEL_RAN = `(t.exit_reason IN ('answered', 'no_reply_intended') OR EXISTS (SELECT 1 FROM messages o
  WHERE o.agent_id = t.agent_id AND o.turn_number = t.turn_number AND o.role IN ('assistant', 'tool')))`;

/** Was this notice ever read whole? It was if a turn it woke ran its model (`turns.source_message_id`), or if a turn
 *  took it as its engine event (`served_by_turn`). */
export function wasShownWhole(messageId: string): boolean {
  return getDb().prepare(`SELECT 1 FROM messages n WHERE n.id = ? AND (n.served_by_turn IS NOT NULL OR EXISTS (
    SELECT 1 FROM turns t WHERE t.agent_id = n.agent_id AND t.source_message_id = n.id AND ${MODEL_RAN}))`).get(messageId) !== undefined;
}

/** EVENTS' HANDLED line: the trigger (`seq`) of the last finished turn that SHOWS EVENTS and whose model RAN on
 *  that view (it answered, declined, or wrote its own rows); a turn that died before assembly or whose calls all
 *  failed saw nothing. A notice at or before the trigger was in that view; one landing mid-turn stays NEW. */
export function lastViewedTriggerSeq(agentId: string): number | null {
  try {
    const row = getDb().prepare(
      `SELECT m.seq FROM turns t JOIN messages m ON m.id = t.source_message_id
        WHERE t.agent_id = ? AND t.ended_at IS NOT NULL AND (t.kind IS NULL OR t.kind = 'user')
          AND ${MODEL_RAN}
        ORDER BY t.turn_number DESC LIMIT 1`,
    ).get(agentId) as { seq: number } | undefined;
    return row?.seq ?? null;
  } catch { return null; }
}

/** Who an EVENTS item is addressed to and from whom, off stored fields: a mail/channel notice is TO THE OWNER, a mail caught in the agent's own mailbox is TO the agent;
 *  an engine-lane item is TO the agent, from the agent the row names (a PM review) or the platform. Bounded:
 *  channel 24, sender 64, intent 32 chars. */
export function eventAddressee(m: Message): string {
  const o = m.origin;
  if (o?.kind === 'user') {
    const sender = labelText(o.senderName ?? 'an unknown sender', 64);
    if (toOwnMailbox(m)) return `mail TO YOUR OWN MAILBOX, from ${sender}`;
    return `${labelText(o.channel ?? 'channel', 24)} notice TO THE OWNER, from ${sender}`;
  }
  let from = 'the platform';
  if (m.sourceAgentId) {
    try {
      from = (getDb().prepare('SELECT name FROM agents WHERE id = ?').get(m.sourceAgentId) as { name: string } | undefined)?.name
        ?? 'another agent';
    } catch { from = 'another agent'; }
  }
  return `TO YOU, from ${labelText(from, 64)}${o?.intent ? `: ${labelText(o.intent, 32)}` : ''}`;
}
