// When a quote is the owner's: `apply_user_verdict` is called by a MODEL with a `user_quote` it supplies, so the
// owner's exemption needs a VERIFIED owner act: after `normalizeQuote` the quote must EQUAL a whole message (or
// whole sentence) the owner wrote since the verdict was asked. A fragment never verifies.
// Whose message: an ingest-door row (it has a channel) on an owner channel, by the stamped origin (`deriveOrigin`).
// Email counts only when the mail watcher stamped `relation: 'owner'` after the provider's DMARC result
// (`services/mail-owner-intake.ts`), and then only the `ownerWords` it stored, never the row's content (a From
// header is nobody authenticated, and replies quote the agent).
import { deriveOrigin, fenceRanges, legacyOriginInputs, stripInboundChannelMarker, type InboundMeta } from '@dojo/shared';
import { getDb } from '../db/connection.js';

export function normalizeQuote(s: string): string {
  return s.toLowerCase().replace(/[‘’]/g, "'").replace(/[“”]/g, '"')
    .replace(/\s+/g, ' ').trim().replace(/^["'`]+|["'`]+$/g, '').replace(/[.!?,;:]+$/g, '').trim();
}

interface Row {
  content: string; lane: string; channel: string; source_agent_id: string | null;
  a2a_thread_id: string | null; a2a_intent: string | null; a2a_requires_response: number | null;
  inbound_meta: string | null; origin_intent: string | null; sender_id: string | null;
}

/** The owner's new words in an email row the watcher stamped as the owner's, or null; every stamp must agree. */
function confirmedOwnerEmailWords(raw: string | null, askedAtMs: number): string | null {
  let meta: Partial<InboundMeta> | null = null;
  try { meta = raw ? JSON.parse(raw) as Partial<InboundMeta> : null; } catch { return null; }
  if (!meta || meta.channel !== 'email' || meta.relation !== 'owner' || meta.accountKind !== 'agent') return null;
  // The PROVIDER's receive time, never the sender-written Date: an owner email received before the question was asked is not an answer to it.
  if (typeof meta.ownerWordsAt !== 'number' || !(meta.ownerWordsAt >= askedAtMs)) return null;
  return typeof meta.ownerWords === 'string' && meta.ownerWords.trim() !== '' ? meta.ownerWords : null;
}

export function ownerWords(m: Row, askedAtMs: number): string | null {
  if (m.channel === 'email') return confirmedOwnerEmailWords(m.inbound_meta, askedAtMs);
  const o = deriveOrigin({
    role: 'user', content: m.content, ...legacyOriginInputs(m.lane, m.channel),
    sourceAgentId: m.source_agent_id, a2aThreadId: m.a2a_thread_id, a2aIntent: m.a2a_intent,
    a2aRequiresResponse: m.a2a_requires_response, inboundMeta: m.inbound_meta, originIntent: m.origin_intent,
  });
  return o.kind === 'user' && o.relation === 'owner' ? stripInboundChannelMarker(m.content) : null;
}

/** A question that asks the agent to act. */
const ASKS_TO_ACT = /\b(?:can|could|would) you\b|\bplease\b/i;

/** The whole message and each whole sentence, normalised. A statement always counts; a question counts only when
 *  it asks the agent to act (words for a control or a hold). With `whole` the one unit is the whole message, and
 *  a question never counts: an approval needs the whole message to approve. */
const quotableUnits = (words: string, whole: boolean): string[] => {
  const counts = (text: string, isQuestion: boolean): boolean => !isQuestion || (!whole && ASKS_TO_ACT.test(text));
  const units: string[] = [];
  if (counts(words, /\?[.!?\s]*$/.test(words))) units.push(words);
  const parts = whole ? [] : words.split(/([.!?]+|\n+)/);
  for (let i = 0; i < parts.length; i += 2) {
    const end = parts[i + 1];
    if (parts[i].length > 0 && counts(parts[i], end !== undefined && end.includes('?'))) units.push(parts[i]);
  }
  return units.map(normalizeQuote).filter((u) => u.length > 0);
};

export const ROW_COLS = `content, lane, channel, source_agent_id, a2a_thread_id, a2a_intent, a2a_requires_response,
            inbound_meta, origin_intent, sender_id`;
export const PERSON_INBOUND = "role = 'user' AND channel IS NOT NULL AND source_agent_id IS NULL";
/** SQL: message `m` is a bubble of an agent that the owner sees. */
export const bubble = (m: string): string => `${m}.role = 'assistant' AND ${m}.lane = 'owner' AND ${m}.retired_at IS NULL
  AND ${m}.display_tier = 'user-visible' AND ${m}.display_kind IN ('agent-text', 'fallback')`;

/** A contact's own words in a row: the text inside its fences, never the platform's lines around them. */
export const fencedWords = (content: string): string | null =>
  fenceRanges(content).map((r) => content.slice(r.bodyStart, r.bodyEnd)).join('\n') || null;

/** The one answer to "what did this person write": a mail row as From/Subject and the owner's confirmed
 *  words, or the snippet when it has none; any other row as the words alone. */
export function personWords(row: { content: string; channel: string | null; inbound_meta: string | null }): string {
  if (row.channel === 'email') {
    let meta: Partial<InboundMeta> | null = null;
    try { meta = row.inbound_meta ? JSON.parse(row.inbound_meta) as Partial<InboundMeta> : null; } catch { meta = null; }
    if (meta && meta.sender) {
      // An older mail row has no snippet in its meta, but its notice still carries the body as a `Preview:` line.
      const preview = row.content.split('\n').map((l) => l.trim()).find((l) => l.startsWith('Preview: '))?.slice('Preview: '.length).trim() ?? '';
      const text = confirmedOwnerEmailWords(row.inbound_meta, 0) ?? meta.emailSnippet ?? preview;
      return [`From: ${meta.sender}`, `Subject: ${meta.emailSubject ?? ''}`, text].join('\n').trim();
    }
  }
  let base = fencedWords(row.content) ?? stripInboundChannelMarker(row.content);
  // An outbound call keeps why the agent called: the stripper drops the trailer, so the purpose is read from the raw content.
  const purpose = row.content.match(/^Purpose:[ \t]*(\S.*)$/m);
  if (purpose && /^Direction: outbound$/m.test(row.content)) base += `\nPurpose: ${purpose[1].trim()}`;
  return base;
}

/** The same, for a reader that weighs how long it is: the owner's confirmed mail is its new words alone. */
export const typedWords = (row: Parameters<typeof personWords>[0]): string =>
  (row.channel === 'email' ? confirmedOwnerEmailWords(row.inbound_meta, 0) : null) ?? personWords(row);

interface SaidOpts { whole?: boolean; sender?: string | null; except?: string }
const saidIn = (rows: Row[], q: string, floorMs: number, { whole = false, sender = null }: SaidOpts): boolean =>
  rows.some((m) => {
    const words = ownerWords(m, floorMs) ?? (sender !== null && m.sender_id === sender ? fencedWords(m.content) : null);
    return words !== null && quotableUnits(words, whole).includes(q);
  });

/** Did the owner write `q` (normalised) as a whole message or sentence to this agent at or after `atMs`? `whole` asks
 *  for the whole message, never a question; `sender` also counts that contact's own words; `except` is a message that never counts. */
export function ownerSaidSince(atMs: number, q: string, agentId: string, opts: SaidOpts = {}): boolean {
  const floor = Math.floor(atMs / 1000) * 1000;   // `sent_at`'s default is second-resolution
  const rows = getDb().prepare(
    `SELECT ${ROW_COLS} FROM messages WHERE ${PERSON_INBOUND} AND agent_id = ? AND sent_at >= ? AND id IS NOT ?`,
  ).all(agentId, floor, opts.except ?? null) as Row[];
  return saidIn(rows, q, floor, opts);
}

/** Did the owner write these words to this agent, in one message, white space, case and quotes set aside? The newest 500 are read. */
export function ownerWroteWords(agentId: string, text: string): boolean {
  const bare = (s: string): string => normalizeQuote(s).replace(/["'`]/g, '');
  const wanted = bare(text);
  return wanted !== '' && ownerWroteAfter(agentId, 0, { limit: 500, newestFirst: true }).some((m) => bare(m.words).includes(wanted));
}

/** Did the owner write anything, to any agent on any channel, at or after `atMs`? Newest first; stops at the first older row. */
export function ownerWroteSince(atMs: number): boolean {
  const rows = getDb().prepare(
    `SELECT ${ROW_COLS} FROM messages WHERE ${PERSON_INBOUND} AND created_at >= ? ORDER BY created_at DESC`,
  ).iterate(atMs) as IterableIterator<Row>;
  for (const row of rows) {
    if (ownerWords(row, atMs) !== null) return true;
  }
  return false;
}

// At most 10,000 rows a call: a box flooded by notices or texts never hides the owner, and the read stays bounded.
const OWNER_ROWS_PAGE = 500;
const OWNER_PAGES_MAX = 20;

/** The ONE reader of "the owner's messages to this agent after a time": strictly after `afterMs`, oldest first
 *  unless `newestFirst`, at most `limit`. No column tells whose row it is, so `ownerWords` judges every row. */
export function ownerWroteAfter(agentId: string, afterMs: number, opts: { limit: number; newestFirst?: boolean }): Array<{ id: string; atMs: number; channel: string; words: string }> {
  const dir = opts.newestFirst ? 'DESC' : 'ASC';
  const step = opts.newestFirst ? '<' : '>';
  const pageSql = (keyset: boolean): string =>
    `SELECT rowid AS rid, id, created_at AS atMs, ${ROW_COLS} FROM messages
       WHERE agent_id = ? AND created_at > ? AND ${PERSON_INBOUND}${keyset ? ` AND (created_at, rowid) ${step} (?, ?)` : ''}
       ORDER BY created_at ${dir}, rowid ${dir} LIMIT ${OWNER_ROWS_PAGE}`;
  const db = getDb();
  const first = db.prepare(pageSql(false));
  const next = db.prepare(pageSql(true));
  const kept: Array<{ id: string; atMs: number; channel: string; words: string }> = [];
  let past: { atMs: number; rid: number } | null = null;
  try {
    for (let page = 0; page < OWNER_PAGES_MAX && kept.length < opts.limit; page++) {
      const rows = (past ? next.all(agentId, afterMs, past.atMs, past.rid) : first.all(agentId, afterMs)) as
        Array<Row & { rid: number; id: string; atMs: number }>;
      for (const row of rows) {
        const words = ownerWords(row, 0);
        if (words !== null) kept.push({ id: row.id, atMs: row.atMs, channel: row.channel, words });
        if (kept.length >= opts.limit) return kept;
      }
      const last = rows[rows.length - 1];
      if (!last || rows.length < OWNER_ROWS_PAGE) break;
      past = { atMs: last.atMs, rid: last.rid };
    }
  } catch { return kept; }   // a failed read still answers with what it found
  return kept;
}
