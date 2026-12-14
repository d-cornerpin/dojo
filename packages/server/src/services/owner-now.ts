// What the main agent knows about the owner right now and how it can reach him: every door is read from stored
// facts (config and the database), never from the network; the one calendar read happens in the background and is stored.
import { getDb } from '../db/connection.js';
import { getChannelCapabilities } from './capability-registry.js';
import { getPresence } from './presence.js';
import { addressesMatch, ownerIMessageRecord, ownerIMessageRecords } from './safe-senders.js';
import { normalisePhone, resolveRecipient } from '../twilio/approved-number.js';
import { getTeamsSafeSenders, getTwilioVoiceSafeCallers, getTwilioSmsSafeSenders } from './channel-safe-senders.js';
import { ownerMailboxes } from './owner-mailboxes.js';
import { isOwnerOn } from './owner-on.js';
import { ROW_COLS, ownerWords, ownerWroteAfter } from '../tracker/owner-words.js';
import { renderInstant } from '../memory/message-stamp.js';
import { getPrimaryAgentId } from '../config/platform.js';
import { setConfigValue } from '../config/config-value.js';
import { currentAddress } from '../agent/v2/turn-address.js';

/** The one answer to "may the main agent act on its own"; written only by the switch on the Channels tab. */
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

/** The ONE reader of "what did the main agent send the owner in turns that did not serve him": his own rows since
 *  `sinceMs`, newest first, at most 200. A turn served him when its source row is his own words. */
export function unpromptedSendsToOwner(sinceMs: number): UnpromptedSend[] {
  try {
    const rows = getDb().prepare(
      // `m` is a pass-through of the message rows so the shared column list stays unambiguous against `turns.lane`.
      `SELECT d.id, d.turn_number AS turnNumber, d.tool, d.outcome, d.channel AS sendChannel,
              d.recipient_id AS recipientId, unixepoch(d.created_at) * 1000 AS atMs, m.*
         FROM deliveries d
         LEFT JOIN turns t ON t.agent_id = d.agent_id AND t.turn_number = d.turn_number
         LEFT JOIN (SELECT id AS sourceId, ${ROW_COLS} FROM messages) m ON m.sourceId = t.source_message_id
        WHERE d.agent_id = ? AND d.outcome IN ('delivered', 'failed') AND unixepoch(d.created_at) * 1000 > ?
        ORDER BY d.created_at DESC, d.rowid DESC LIMIT 200`,
    ).all(getPrimaryAgentId(), sinceMs) as LedgerRow[];
    const sends: UnpromptedSend[] = [];
    for (const r of rows) {
      if (r.sourceId !== null && ownerWords(r, 0) !== null) continue;   // that turn answered his own message
      // The dashboard needs no recipient; every other channel's row must name him, and a row naming nobody is not his.
      const toHim = r.sendChannel === 'dashboard' || (r.recipientId !== null && isOwnerOn(r.sendChannel, r.recipientId));
      if (!toHim) continue;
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
const LEDGER_CHANNEL: Record<Door['door'], string> = {
  dashboard: 'dashboard', imessage: 'imessage', sms: 'sms', call: 'phone', email: 'email', teams: 'teams',
};
const HISTORY_WINDOW_MS = 14 * 86_400_000;   // how far back a door looks for its sends
const ANSWER_WINDOW_MS = 2 * 3_600_000;      // his later words after this are not an answer to the send
const HIS_ROWS_MAX = 2000;                   // a read that came back this full may have run on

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
  if (!initiativeOn()) return doors;

  const caps = getChannelCapabilities();
  const owner = ownerIMessageRecord();
  if (caps.imessage.live && owner) {
    doors.push({
      door: 'imessage', label: 'iMessage text', how: `imessage_send to ${owner.address}`,
      carries: 'text and files', reachesNow: true, history: '',
    });
  }

  // His number: the first iMessage address that is a phone, else the starred caller of the voice list.
  const phone = ownerIMessageRecords().find((r) => normalisePhone(r.address) !== null);
  const caller = getTwilioVoiceSafeCallers().find((s) => s.is_primary);
  const hisNumber = phone?.address ?? caller?.address ?? null;
  if (hisNumber === null) { fillDoorHistories(doors); return doors; }

  // The same check twilio/sms-outbound.ts makes before it sends: the number must be on the sms list or be the owner's.
  if (caps.twilio.configured && caps.twilio.enabled && caps.twilio.smsEnabled
    && resolveRecipient(getTwilioSmsSafeSenders(), hisNumber)) {
    doors.push({
      door: 'sms', label: 'Text through the phone service', how: `sms_send to ${hisNumber}`,
      carries: 'up to 1,600 characters, no files', reachesNow: true, history: '',
    });
  }
  if (caps.twilio.voiceLive) {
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

  const teamsOwner = caps.teams.available ? getTeamsSafeSenders().find((s) => s.is_primary) : undefined;
  const teamsChat = teamsOwner ? ownerTeamsChat(teamsOwner.address) : null;
  if (teamsChat) {
    doors.push({
      door: 'teams', label: 'Teams message', how: `teams_send_message to chat ${teamsChat}`,
      carries: 'text', reachesNow: true, history: '',
    });
  }
  fillDoorHistories(doors);
  return doors;
}

/** Every door's history of the sends he did not ask for, read from the ledger now. His messages are read ONCE for
 *  all the doors together, and not at all when no door has a delivered send to match them against. */
function fillDoorHistories(doors: Door[]): void {
  const wanted = new Set(doors.map((d) => LEDGER_CHANNEL[d.door]));
  const byChannel = new Map<string, UnpromptedSend[]>();      // newest first, as the reader gives them
  for (const r of unpromptedSendsToOwner(Date.now() - HISTORY_WINDOW_MS)) {
    if (!wanted.has(r.channel)) continue;
    const list = byChannel.get(r.channel);
    if (list) list.push(r); else byChannel.set(r.channel, [r]);
  }
  const histories = new Map<string, string>();
  const delivered = new Map<string, UnpromptedSend[]>();
  for (const [channel, list] of byChannel) {
    // A send that failed is the fact about this door; his answer times would bury it.
    if (list[0].outcome === 'failed') histories.set(channel, `last send to him failed at ${renderInstant(list[0].atMs)}`);
    else delivered.set(channel, list.filter((r) => r.outcome === 'delivered'));
  }
  if (delivered.size > 0) {
    const oldest = Math.min(...[...delivered.values()].flat().map((r) => r.atMs));
    const wrote = ownerWroteAfter(getPrimaryAgentId(), oldest, { limit: HIS_ROWS_MAX });
    for (const [channel, list] of delivered) histories.set(channel, answeredHistory(list, wrote));
  }
  for (const d of doors) d.history = histories.get(LEDGER_CHANNEL[d.door]) ?? '';
}

/** `he answered A of N in about M minutes` for the newest-first delivered `sends`: N the ones the one read covers,
 *  A those a message of his followed inside two hours, M the middle of those answer times. `wrote` is oldest first. */
function answeredHistory(sends: UnpromptedSend[], wrote: Array<{ atMs: number }>): string {
  // A read that came back full may have run on, so a send newer than the last row read says nothing yet.
  const counted = wrote.length === HIS_ROWS_MAX ? sends.filter((s) => s.atMs <= wrote[wrote.length - 1].atMs) : sends;
  let answered = 0;
  const gaps: number[] = [];
  let i = 0;                        // the sends a message can answer form a suffix of `counted`, which is newest first
  for (const msg of wrote) {        // each of his messages answers the newest send it follows, and none before that one
    while (i < counted.length && counted[i].atMs > msg.atMs) i++;
    if (i < counted.length && msg.atMs - counted[i].atMs <= ANSWER_WINDOW_MS) { gaps.push(msg.atMs - counted[i].atMs); answered++; i++; }
  }
  if (answered === 0) return `he answered 0 of ${counted.length}`;
  gaps.sort((a, b) => a - b);
  return `he answered ${answered} of ${counted.length} in about ${Math.round(gaps[(gaps.length - 1) >> 1] / 60_000)} minutes`;
}

/** The chat to write him on: the newest of his stored rows to the main agent on Teams that names a chat. */
function ownerTeamsChat(address: string): string | null {
  try {
    const rows = getDb().prepare(
      `SELECT sender_id, inbound_meta FROM messages WHERE agent_id = ? AND channel = 'teams' ORDER BY seq DESC LIMIT 50`,
    ).all(getPrimaryAgentId()) as Array<{ sender_id: string | null; inbound_meta: string | null }>;
    for (const row of rows) {
      if (!row.sender_id || !addressesMatch(row.sender_id, address)) continue;
      try {
        const meta = JSON.parse(row.inbound_meta ?? '') as { chatId?: unknown };
        if (typeof meta.chatId === 'string' && meta.chatId) return meta.chatId;
      } catch { /* meta unreadable: this row names no chat */ }
    }
  } catch { /* messages unreadable: no chat is known */ }
  return null;
}

/** The calendar read a turn never waits on: the reaper calls it every half hour and only what is stored is read. */
export async function refreshOwnerSnapshot(): Promise<void> {
  const primaryId = getPrimaryAgentId();
  const name = (getDb().prepare('SELECT name FROM agents WHERE id = ?').get(primaryId) as { name: string } | undefined)?.name ?? primaryId;
  const { calendarItems, normalizeTitle } = await import('../tools/unified-read.js');
  // A failed read stores nothing: the old snapshot ages out instead of being replaced by an empty one.
  const r = await calendarItems(primaryId, name, { days: 7 }).catch(() => null);
  if (!r) return;
  // `failed` means an account could not be read this pass, so a reader must not take its missing events as a cancellation.
  const items = r.items.map((it) => ({
    key: `${normalizeTitle(it.title)}|${it.startISO}`,
    title: it.title, startISO: it.startISO, endISO: it.endISO, allDay: it.allDay,
  }));
  setConfigValue('owner_calendar', JSON.stringify({ readAt: Date.now(), connected: r.sources.length > 0, failed: r.failures.length > 0, items }));
}
