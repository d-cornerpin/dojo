// What the main agent knows about the owner right now and how it can reach him: every door is read from stored
// facts (config and the database), never from the network; the one calendar read happens in the background and is stored.
import { isPhoneNumber } from '@dojo/shared';
import { getDb } from '../db/connection.js';
import { getChannelCapabilities } from './capability-registry.js';
import { getPresence } from './presence.js';
import { addressesMatch, ownerIMessageRecord, ownerIMessageRecords } from './safe-senders.js';
import { resolveRecipient } from '../twilio/approved-number.js';
import { getTeamsSafeSenders, getTwilioVoiceSafeCallers, getTwilioSmsSafeSenders, turnSharing } from './channel-safe-senders.js';
import { ownerMailboxes } from './owner-mailboxes.js';
import { isOwnerOn } from './owner-on.js';
import { ROW_COLS, ownerWords, ownerWroteAfter } from '../tracker/owner-words.js';
import { renderInstant } from '../memory/message-stamp.js';
import { getOwnerName, getPrimaryAgentId } from '../config/platform.js';
import { setConfigValue } from '../config/config-value.js';
import { currentAddress } from '../agent/v2/turn-address.js';
import { semanticSearch } from '../vault/store.js';
import { formatSourceNote } from '../vault/entry-source.js';
import { generateEmbedding } from '../memory/embeddings.js';
import { embeddingModelKey } from '../memory/embedding-model.js';

/** The one answer to "may the main agent act on its own"; written only by the switch on the Dojo tab. */
export function initiativeOn(): boolean {
  try {
    const row = getDb().prepare(`SELECT value FROM config WHERE key = 'initiative'`).get() as { value: string } | undefined;
    return row?.value === 'on';
  } catch {
    return false;
  }
}

/** The one answer to "does this turn's reply go somewhere other than the owner"; the raise check calls it too. */
export function replyGoesElsewhere(agentId: string): boolean {
  const addr = currentAddress(agentId);
  if (!addr) return false;
  return (addr.kind === 'person' && !addr.isOwner) || addr.kind === 'agent';
}

/** One send the main agent made to the owner in a turn that was not serving him. */
export interface UnpromptedSend {
  id: string; turnNumber: number | null; tool: string; channel: string; outcome: string; atMs: number;
}

/** A ledger row with its turn's source row joined beside it; `sourceId` is null when the turn has no source row,
 *  or that row is gone, so no all-null row is ever judged as somebody's words. */
type LedgerRow = UnpromptedSend & Parameters<typeof ownerWords>[0] & {
  sendChannel: string; recipientId: string | null; sourceId: string | null;
};

/** His number: the first iMessage address that is a phone, else the starred caller of the voice list. */
function ownerNumber(): string | null {
  const phone = ownerIMessageRecords().find((r) => isPhoneNumber(r.address));
  const caller = getTwilioVoiceSafeCallers().find((s) => s.is_primary);
  return phone?.address ?? caller?.address ?? null;
}

/** The starred Teams sender's chat and the agent's account in it, or null when no sender is starred or none of his rows names a chat. */
function ownerChat(): { id: string; account?: string } | null {
  const sender = getTeamsSafeSenders().find((s) => s.is_primary);
  return sender ? ownerTeamsChat(sender.address) : null;
}

/** The ONE answer to "did this ledger row reach the owner": a dashboard or spoken row (his own screen), a recipient
 *  `isOwnerOn` calls his, or his own Teams chat and phone number, found as the doors find them, once per read. */
export function sendReachedOwner(): (channel: string, recipient: string | null) => boolean {
  const hisNumber = ownerNumber();
  const hisChat = ownerChat()?.id ?? null;
  return (channel, recipient) => channel === 'dashboard' || channel === 'voice' || (recipient !== null && (isOwnerOn(channel, recipient)
    || (channel === 'teams' && hisChat !== null && addressesMatch(recipient, hisChat))
    || ((channel === 'phone' || channel === 'sms') && hisNumber !== null && addressesMatch(recipient, hisNumber))));
}

/** The ONE reader of "what did the main agent send the owner in turns that did not serve him": his own rows since
 *  `sinceMs`, newest first, at most 200. A turn served him when its source row is his own words; a `dashboard` row
 *  is a send only as its turn's answer on the dashboard, not a round of tool calls or a contact's reply. A spoken
 *  row is the sound of an answer the dashboard row already counts. */
export function unpromptedSendsToOwner(sinceMs: number): UnpromptedSend[] {
  try {
    const rows = getDb().prepare(
      // `m` is a pass-through of the message rows so the shared column list stays unambiguous against `turns.lane`.
      `SELECT d.id, d.turn_number AS turnNumber, d.tool, d.outcome, d.channel AS sendChannel,
              d.recipient_id AS recipientId, unixepoch(d.created_at) * 1000 AS atMs, m.*
         FROM deliveries d
         LEFT JOIN turns t ON t.agent_id = d.agent_id AND t.turn_number = d.turn_number
         LEFT JOIN (SELECT id AS sourceId, ${ROW_COLS} FROM messages) m ON m.sourceId = t.source_message_id
        WHERE d.agent_id = ? AND d.channel <> 'voice' AND d.outcome IN ('delivered', 'failed') AND unixepoch(d.created_at) * 1000 > ?
          AND (d.tool <> 'dashboard' OR EXISTS (SELECT 1 FROM messages a LEFT JOIN conversations c ON c.id = a.conversation_id
            WHERE a.id = d.message_id AND a.id = t.answer_message_id AND (a.conversation_id IS NULL OR c.channel = 'dashboard')))
        ORDER BY d.created_at DESC, d.rowid DESC LIMIT 200`,
    ).all(getPrimaryAgentId(), sinceMs) as LedgerRow[];
    const sends: UnpromptedSend[] = [];
    const toHim = sendReachedOwner();
    for (const r of rows) {
      if (r.sourceId !== null && ownerWords(r, 0) !== null) continue;   // that turn answered his own message
      if (!toHim(r.sendChannel, r.recipientId)) continue;
      sends.push({ id: r.id, turnNumber: r.turnNumber, tool: r.tool, channel: r.sendChannel, outcome: r.outcome, atMs: r.atMs });
    }
    return sends;
  } catch { /* the ledger unreadable: nothing of it is known */ return []; }
}

export interface Door {
  door: 'dashboard' | 'imessage' | 'sms' | 'call' | 'email' | 'teams';
  label: string;
  how: string;
  carries: string;
  reachesNow: boolean;
  history: string;
}

/** How each door's sends appear in the ledger: the call door sends on `phone`. */
export const LEDGER_CHANNEL: Record<Door['door'], string> = {
  dashboard: 'dashboard', imessage: 'imessage', sms: 'sms', call: 'phone', email: 'email', teams: 'teams',
};
const HISTORY_WINDOW_MS = 14 * 86_400_000;   // how far back a door looks for its sends

/** Every door that reaches the owner, in a fixed order; each is a stored fact, and it refuses no tool. */
export function ownerDoors(): Door[] {
  const doors: Door[] = [{
    door: 'dashboard',
    label: 'Dashboard',
    how: replyGoesElsewhere(getPrimaryAgentId())
      ? 'record it with raise, channel dashboard, and put the words in message'
      : 'write it as your reply',
    carries: 'anything',
    reachesNow: getPresence() === 'in_dojo',
    history: '',
  }];

  const caps = getChannelCapabilities();
  const owner = ownerIMessageRecord();
  if (caps.imessage.live && owner) {
    doors.push({
      door: 'imessage', label: 'iMessage text', how: `imessage_send to ${owner.address}`,
      carries: 'text and files',
      reachesNow: true, history: '',
    });
  }

  const hisNumber = ownerNumber();
  // The same check twilio/sms-outbound.ts makes before it sends: the number must be on the sms list or be the owner's.
  if (hisNumber !== null && caps.twilio.configured && caps.twilio.enabled && caps.twilio.smsEnabled
    && resolveRecipient(getTwilioSmsSafeSenders(), hisNumber)) {
    doors.push({
      door: 'sms', label: 'Text through the phone service', how: `sms_send to ${hisNumber}`,
      carries: 'text, no files', reachesNow: true, history: '',
    });
  }
  if (hisNumber !== null && caps.twilio.voiceLive) {
    doors.push({
      door: 'call', label: 'Phone call', how: `voice_call to ${hisNumber}`,
      carries: 'a live conversation, no files', reachesNow: true, history: '',
    });
  }

  const agentMailbox = caps.mailboxes.find((m) => m.slot === 'agent' && m.sendOutbound);
  const hisMailbox = ownerMailboxes()[0];
  if (agentMailbox && hisMailbox) {
    doors.push({
      door: 'email', label: 'Mail',
      how: `${agentMailbox.provider === 'gmail' ? 'gmail_send' : 'outlook_send'} to ${hisMailbox.address}`,
      carries: 'a long message and attachments', reachesNow: true, history: '',
    });
  }

  const teamsChat = caps.teams.available ? ownerChat() : null;
  if (teamsChat) {
    doors.push({
      door: 'teams', label: 'Teams message', how: `teams_send_message to chat ${teamsChat.id}${teamsChat.account ? `, account ${teamsChat.account}` : ''}`,
      carries: 'text', reachesNow: true, history: '',
    });
  }
  fillDoorHistories(doors);
  return doors;
}

/** Every door's history read from the ledger now: a door whose newest unprompted send failed names that send;
 *  every other door says nothing. */
function fillDoorHistories(doors: Door[]): void {
  const wanted = new Set(doors.map((d) => LEDGER_CHANNEL[d.door]));
  const histories = new Map<string, string>();    // set once per channel, from its newest row; the reader gives them newest first
  for (const r of unpromptedSendsToOwner(Date.now() - HISTORY_WINDOW_MS)) {
    if (!wanted.has(r.channel) || histories.has(r.channel)) continue;
    histories.set(r.channel, r.outcome === 'failed' ? `last send to the owner failed at ${renderInstant(r.atMs)}` : '');
  }
  for (const d of doors) d.history = histories.get(LEDGER_CHANNEL[d.door]) ?? '';
}

/** The chat to write him on: his newest direct chat with the main agent on Teams, never a group or a meeting. */
function ownerTeamsChat(address: string): { id: string; account?: string } | null {
  try {
    const rows = getDb().prepare(
      `SELECT sender_id, inbound_meta FROM messages WHERE agent_id = ? AND channel = 'teams'
          AND inbound_meta LIKE '%"chatType":"dm"%' ORDER BY seq DESC LIMIT 50`,
    ).all(getPrimaryAgentId()) as Array<{ sender_id: string | null; inbound_meta: string | null }>;
    for (const row of rows) {
      if (!row.sender_id || !addressesMatch(row.sender_id, address)) continue;
      try {
        const meta = JSON.parse(row.inbound_meta ?? '') as { chatId?: unknown; teamsAccount?: string };
        if (typeof meta.chatId === 'string' && meta.chatId) return { id: meta.chatId, account: meta.teamsAccount };
      } catch { /* meta unreadable: this row names no chat */ }
    }
  } catch { /* messages unreadable: no chat is known */ }
  return null;
}

const CALENDAR_READ_DAYS = 7;

/** The calendar read a turn never waits on: the reaper calls it every half hour and only what is stored is read. */
export async function refreshOwnerSnapshot(): Promise<void> {
  const primaryId = getPrimaryAgentId();
  const name = (getDb().prepare('SELECT name FROM agents WHERE id = ?').get(primaryId) as { name: string } | undefined)?.name ?? primaryId;
  const { calendarItems, normalizeTitle } = await import('../tools/unified-read.js');
  // A failed read stores nothing: the old snapshot ages out instead of being replaced by an empty one.
  const r = await calendarItems(primaryId, name, { days: CALENDAR_READ_DAYS }).catch(() => null);
  if (!r || (r.failures.length > 0 && r.items.length === 0 && r.emptySurfaces.length === 0)) return;
  // `failed` means an account could not be read this pass, so a reader must not take its missing events as a cancellation.
  const items = r.items.map((it) => ({
    key: `${normalizeTitle(it.title)}|${it.startISO}`,
    title: it.title, startISO: it.startISO, endISO: it.endISO, allDay: it.allDay,
  }));
  const readAt = Date.now();
  setConfigValue('owner_calendar', JSON.stringify({ readAt, until: readAt + CALENDAR_READ_DAYS * 86_400_000, connected: r.sources.length > 0, failed: r.failures.length > 0, calendars: r.calendars.sort().join(), items }));
}

/** The one answer to "does the owner's block take its when-and-where form": this turn serves a contact saved
 *  below Open Book, so it may learn WHEN he is reachable and WHERE, never WHAT he has on or what he wrote. */
function limited(): boolean {
  const level = turnSharing(getPrimaryAgentId());
  return level !== null && level.sharing_level !== 'open_book';
}

/** A stored calendar read older than this is no answer about now. */
const CAL_FRESH_MS = 2 * 3_600_000;

/** The calendar row as `refreshOwnerSnapshot` stores it. */
interface StoredSnapshot {
  readAt: number;
  connected: boolean;
  failed?: boolean;
  /** How far ahead the read reaches; a row stored before this field has none. */
  until?: number;
  /** Which calendars of which accounts the read covers. */
  calendars?: string;
  items: Array<{ key: string; title: string; startISO: string; endISO?: string; allDay: boolean }>;
}

/** The ONE reader of the owner's stored calendar row: the snapshot as `refreshOwnerSnapshot` wrote it, or null
 *  when there is no row, the row is no snapshot, or the read is too old to be about now. */
export function storedSnapshot(now: number): StoredSnapshot | null {
  try {
    const row = getDb().prepare(`SELECT value FROM config WHERE key = 'owner_calendar'`).get() as { value: string } | undefined;
    const snap = JSON.parse(row?.value ?? '') as Partial<StoredSnapshot>;
    if (typeof snap.readAt !== 'number' || now - snap.readAt > CAL_FRESH_MS) return null;
    return snap as StoredSnapshot;
  } catch { /* no row, or a row that is not a stored snapshot */ return null; }
}

/** When a stored event starts or ends: a bare date is all day, from that day's local midnight. */
export const eventStart = (iso: string): number => Date.parse(iso.length === 10 ? `${iso}T00:00:00` : iso);

/** What is on now and what comes next, from the stored read alone. A limited block names no title: it says that
 *  he is busy and when, never what for. */
function calendarLine(now: number, lim: boolean): string {
  const snap = storedSnapshot(now);
  if (snap === null) return 'Calendar: not read.';
  if (!snap.connected) return 'Calendar: not connected.';
  // An all-day entry names a date, not an instant: it is shown with no clock time.
  const items = (Array.isArray(snap.items) ? snap.items : []).map((it) => {
    const at = (iso = ''): number => eventStart(it.allDay ? iso.slice(0, 10) : iso);
    return { title: it.title, allDay: it.allDay, date: it.startISO.slice(0, 10), start: at(it.startISO), end: at(it.endISO) };
  });
  const current = items.filter((it) => it.start <= now && now < it.end);
  const on = current.find((it) => !it.allDay);
  const day = current.find((it) => it.allDay);
  const next = items.filter((it) => it.start > now).sort((a, b) => a.start - b.start)[0];
  const a = [
    on && `${lim ? 'busy' : on.title} until ${renderInstant(on.end)}`,
    day && (lim ? 'an all-day entry' : `all day: ${day.title}`),
  ].filter(Boolean).join(', ') || 'free';
  const b = next === undefined ? 'nothing in the next 7 days'
    : next.allDay ? `${lim ? 'an all-day entry' : `all day: ${next.title}`} on ${next.date}`
    : lim ? `busy from ${renderInstant(next.start)}` : `${next.title} at ${renderInstant(next.start)}`;
  return `Calendar now: ${a}; next: ${b} (read ${Math.floor((now - snap.readAt) / 60_000)} min ago`
    + `${snap.failed ? '; one calendar could not be read' : ''}).`;
}

/** The one question the owner's wishes are searched under; its vector is made once per process. */
const OWNER_WISHES_QUERY = 'what the owner wants to be told about, how and when, and when they said they are busy or unavailable';
/** Short enough that a call's first model request is not delayed; the search runs beside the recall search. */
const OWNER_WISHES_DEADLINE_MS = 300;

/** The fixed question's vector once per process and per embedding model: a vector of the old model must never
 *  be compared with the new model's vault vectors. A failed build is cleared, so the next turn retries. */
let wishesVector: { key: string; promise: Promise<Float32Array> } | null = null;

function wishesVectorOnce(): Promise<Float32Array> {
  const key = embeddingModelKey();
  if (!wishesVector || wishesVector.key !== key) {
    const entry = { key, promise: generateEmbedding(OWNER_WISHES_QUERY) };
    wishesVector = entry;
    entry.promise.catch(() => { if (wishesVector === entry) wishesVector = null; });
  }
  return wishesVector.promise;
}

/** What the owner said about being told, read for this turn by one bounded search of the vault beside the
 *  recall search; a miss of the deadline shows no lines and never holds the turn. Never throws. */
export async function saidAboutBeingTold(agentId: string): Promise<string[]> {
  if (agentId !== getPrimaryAgentId()) return [];
  const addr = currentAddress(agentId);
  if (addr?.kind === 'person' && addr.isOwner) return [];
  if (limited()) return [];
  const work = (async () => {
    const queryEmbedding = await wishesVectorOnce();
    return semanticSearch(OWNER_WISHES_QUERY, { queryEmbedding, agentId, personalOnly: true, limit: 6, minSimilarity: 0.45 });
  })();
  work.catch(() => { /* the late throw of a race the deadline already won */ });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const hits = await Promise.race([work, new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), OWNER_WISHES_DEADLINE_MS);
      timer.unref(); // a wait no turn is taking must never keep the process alive
    })]);
    if (hits === null) return []; // the deadline won: this turn shows no wishes and is not held
    const now = Date.now();
    const weekAgo = now - 7 * 86_400_000;
    const fresh = hits.filter((h) => Date.parse(h.createdAt) >= weekAgo);
    const older = hits.filter((h) => Date.parse(h.createdAt) < weekAgo);
    return [...fresh.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)), ...older]
      .slice(0, 3)
      .map((h) => {
        const note = formatSourceNote(h.source ?? '').replace(/^, /, '');
        return `${note ? `(${note}) ` : ''}${h.content.slice(0, 200)}`.trim();
      });
  } catch {
    return []; // embedder, search or vault gone: the turn goes on with no lines
  } finally {
    clearTimeout(timer);
  }
}

/** The block the main agent reads before it weighs whether and how to reach him: stored facts only, never a wait,
 *  a network call or a search of its own. `saidAboutBeingTold` is what this turn's one memory search found. */
export function ownerNow(saidAboutBeingTold: readonly string[]): string {
  const lim = limited();
  const owner = getOwnerName();
  const on = initiativeOn();
  const lines: string[] = [
    getPresence() === 'in_dojo' ? 'In the Dojo.' : 'Out: not looking at the dashboard.',
    on ? 'Acting on your own: on.'
      : `Acting on your own: off (the owner's switch). Your promises bring you back `
        + `only when someone writes, so promise people an answer once ${owner} has replied, not a time.`,
    calendarLine(Date.now(), lim),
  ];
  // His own words are his alone: a limited block says that he wrote, and on which door, never what he wrote.
  for (const r of ownerWroteAfter(getPrimaryAgentId(), 0, { limit: 3, newestFirst: true })) {
    lines.push(lim
      ? `Last wrote ${renderInstant(r.atMs)} by ${r.channel}.`
      : `Last wrote ${renderInstant(r.atMs)} by ${r.channel}: "${r.words.replace(/\s+/g, ' ').slice(0, 160)}"`);
  }
  if (!lim && saidAboutBeingTold.length > 0) lines.push('Said about being told:', ...saidAboutBeingTold.map((s) => `- ${s}`));
  const doors = ownerDoors();
  lines.push(`Doors that exist and reach ${owner}:`, ...doors.map((d) => {
    const reached = d.door === 'dashboard' && !d.reachesNow ? ` ${owner} is Out and not looking at it.` : '';
    return `- ${d.label}: ${d.how}; carries ${d.carries}${d.history ? `; ${d.history}` : ''}.${reached}`;
  }));
  if (doors.length === 1) lines.push(`Nothing reaches ${owner} away from the Dojo on this box.`);
  return lines.join('\n');
}
