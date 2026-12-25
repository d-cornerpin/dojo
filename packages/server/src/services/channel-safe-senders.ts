// Per-channel safe-sender allowlists: each external channel keeps its own list of senders the agent may AUTO-reply
// to, so being on one channel's list grants nothing on another. iMessage's list lives in imessage-bridge.ts;
// all lists share its SafeSender shape and parser. An empty list means no auto-routing of inbound replies on that
// channel (the notification still arrives).

import { getDb } from '../db/connection.js';
import { setConfigValue } from '../config/config-value.js';
import { addressesMatch, parseSafeSenders, SHARING_LEVELS, type SafeSender, getSafeSenders } from './imessage-bridge.js';
import { currentAddress } from '../agent/v2/turn-address.js';
import { turnContext } from '../agent/turn-context.js';
import { originOfTasks } from '../work/job-origin.js';
import { configKeyToChannel, syncSafeSenderToContacts, syncSafeSendersToContacts } from '../contacts/from-safe-senders.js';
import { listGoogleAccounts } from '../google/accounts.js';
import { listMicrosoftAccounts } from '../microsoft/accounts.js';
import { isOwnerAddress } from './owner-mailboxes.js';
import { isOwnerIMessageRecipient } from './safe-senders.js';
import { getPrimaryAgentId } from '../config/platform.js';
import { PERSON_INBOUND, ROW_COLS, fencedWords, ownerWords, personWords } from '../tracker/owner-words.js';
import { DISMISSED, ownerConditionCleared, ownerToldOf, tellOwner } from '../healer/owner-notices.js';
import { renderClockTime } from '../memory/message-stamp.js';

export type MailService = 'gmail' | 'outlook';

// Gmail and Outlook keep one list per mailbox, keyed by its account id (the key the Settings page writes);
// Teams runs on one Microsoft account, so its list is single-keyed.
const mailKey = (service: MailService, accountId: string): string => `${service}_approved_senders_${accountId}`;
const TEAMS_CONFIG_KEY = 'teams_approved_senders';
// Twilio SMS senders and Voice callers are single-keyed (not per number), the same shape as Teams.
const TWILIO_SMS_CONFIG_KEY = 'twilio_sms_approved_senders';
const TWILIO_VOICE_CONFIG_KEY = 'twilio_voice_approved_callers';

function readByKey(key: string): SafeSender[] {
  try {
    const db = getDb();
    const row = db.prepare('SELECT value FROM config WHERE key = ?').get(key) as
      | { value: string }
      | undefined;
    return parseSafeSenders(row?.value ?? null);
  } catch {
    return [];
  }
}

export function getMailSafeSenders(service: MailService, accountId: string): SafeSender[] {
  return readByKey(mailKey(service, accountId));
}

/** Every approved list of a provider's mailboxes, of one kind or of all. */
export function mailboxesSafeSenders(service: MailService, kind?: 'agent' | 'user'): SafeSender[] {
  const accounts = service === 'gmail' ? listGoogleAccounts(kind) : listMicrosoftAccounts(kind);
  return accounts.flatMap((a) => getMailSafeSenders(service, a.id));
}

export function onMailList(service: MailService, accountId: string, address: string): boolean {
  return !!address && getMailSafeSenders(service, accountId).some((s) => addressesMatch(s.address, address));
}

/** The channels whose new messages may wake the main agent through `senderWakes`. */
export type WakeChannel = MailService | 'sms' | 'phone' | 'teams';

/** Which approved list a channel reads; null for a channel with no list (dashboard, unknown). */
function channelList(channel: string): SafeSender[] | null {
  switch (channel) {
    case 'imessage': return getSafeSenders();
    case 'sms': return getTwilioSmsSafeSenders();
    case 'phone': return getTwilioVoiceSafeCallers();
    case 'teams': return getTeamsSafeSenders();
    case 'email': return [...mailboxesSafeSenders('gmail'), ...mailboxesSafeSenders('outlook')];
    default: return null;
  }
}

/** Whether a new message wakes the main agent. Mail: to its own mailbox, from the owner, or from a sender on that
 *  mailbox's approved list. SMS, calls and Teams: the owner (his own number or mailbox) or a sender on that
 *  channel's approved list. Anything else waits for the agent's next turn. */
export function senderWakes(channel: WakeChannel, account: { id: string; kind: 'agent' | 'user' } | null, address: string): boolean {
  if (channel === 'gmail' || channel === 'outlook') {
    return account?.kind === 'agent' || isOwnerAddress(address) || (!!account && onMailList(channel, account.id, address.trim().toLowerCase()));
  }
  const a = address.trim();
  if (!a) return false;
  const list = channelList(channel) ?? [];
  return isOwnerIMessageRecipient(a) || isOwnerAddress(a) || list.some((s) => addressesMatch(s.address, a));
}

/** What one lookup answers about a sender: their name, description and saved sharing level. */
export type Sharing = Pick<SafeSender, 'name' | 'description' | 'sharing_level'>;

// The one answer to "who is this sender on that channel's list": their record, or null (not listed, or the owner).
// Listed on several mailboxes, the narrowest level holds: `SHARING_LEVELS` runs from the widest to the narrowest.
export function sharingFor(channel: string, address: string): Sharing | null {
  try {
    if (!address || isOwnerAddress(address) || isOwnerIMessageRecipient(address)) return null;
    const list = channelList(channel);
    if (!list) return null;
    const width = (s: SafeSender): number => SHARING_LEVELS.indexOf(s.sharing_level);
    const [record] = list.filter((s) => addressesMatch(s.address, address)).sort((a, b) => width(b) - width(a));
    if (!record || record.is_primary) return null;
    return { name: record.name, description: record.description, sharing_level: record.sharing_level };
  } catch {
    return null;
  }
}

// A sender on no list is still a person: the least the engine may show them.
const unlisted = (name: string): Sharing => ({ name, description: undefined, sharing_level: 'dont_overshare' });

// The message an engine turn's request came in: the ask it is rooted in, or on a run the one its task was asked by.
function servedRequest(agentId: string) {
  const live = turnContext(agentId);
  let id = live?.root?.kind === 'ask' ? live.root.sourceMessageId : null;
  if (live?.root?.kind === 'occurrence' && live.servedWork?.taskId) {
    const origin = originOfTasks(agentId, [live.servedWork.taskId]);
    if (origin?.kind === 'ask') id = origin.messageId;
  }
  return id ? getDb().prepare('SELECT role, channel, sender_id, source_agent_id, conversation_id FROM messages WHERE id = ?')
    .get(id) as { role: string; channel: string | null; sender_id: string | null; source_agent_id: string | null; conversation_id: string | null } | undefined : undefined;
}

// The level of the person this turn serves: from its address, or on an engine turn from the request it serves.
// Null on the owner's turns and on turns that serve no person's request.
export function turnSharing(agentId: string): Sharing | null {
  const address = currentAddress(agentId);
  if (address?.kind === 'person') {
    return address.isOwner ? null : sharingFor(address.inboundChannel, address.senderId ?? '') ?? unlisted(address.name);
  }
  try {
    const row = servedRequest(agentId);
    const sender = row && row.role === 'user' && !row.source_agent_id ? row.sender_id : null;
    // The dashboard and voice doors stamp their rows 'owner'.
    if (!sender || sender === 'owner' || isOwnerAddress(sender) || isOwnerIMessageRecipient(sender)) return null;
    return sharingFor(row?.channel ?? '', sender) ?? unlisted(sender);
  } catch {
    return null;
  }
}

// The one conversation a turn's view is kept to: that of the person it serves, below Open Book. Null keeps nothing
// back; an empty id, when the conversation cannot be told, so an unknown one never opens the view.
export function keptConversation(agentId: string): string | null {
  const level = turnSharing(agentId)?.sharing_level;
  if (!level || level === 'open_book') return null;
  const live = turnContext(agentId);
  return (live?.address?.kind === 'person' ? live.conversationId : servedRequest(agentId)?.conversation_id) ?? '';
}

/** What a person's words are anchored on: their saved name and description in front of what they wrote, so the
 *  description of a listed contact is part of what is searched for and of what is embedded. */
export function anchoredWords(row: { content: string; channel: string | null; inbound_meta: string | null; sender_id: string | null }): string {
  const words = personWords(row);
  const who = sharingFor(row.channel ?? '', row.sender_id ?? '');
  return who ? `${who.name}${who.description ? `, ${who.description}` : ''}\n${words}` : words;
}

/** The loop's sameness test: the sender's own words. Digits never tell two worded texts apart ("Meeting 12" and
 *  "Meeting 13"); a text with no letters, such as a number or a time, is compared as written. */
const loopWords = (text: string | null): string | null =>
  text === null ? null : (/\p{L}/u.test(text) ? text.replace(/\d/g, '') : text).toLowerCase().replace(/\s+/g, ' ').trim();

type Alike = { created_at: number; conversation_id: string | null };

/** How many of these alike messages (newest first) drew a send of ours, to its conversation or its address, before the
 *  next one came. A line on the owner's dashboard never reached the sender. */
function answered(alike: Alike[], address: string): number {
  const second = (ms: number): number => Math.floor(ms / 1000);   // a send is stamped to the second
  const sends = getDb().prepare(
    `SELECT conversation_id, recipient_id, unixepoch(created_at) AS at FROM deliveries
      WHERE outcome IN ('pending', 'delivered') AND channel <> 'dashboard' AND created_at >= datetime(?, 'unixepoch')`,
  ).all(second(alike[alike.length - 1].created_at)) as
    Array<{ conversation_id: string | null; recipient_id: string | null; at: number }>;
  const toThem = (to: string | null): boolean =>
    (to ?? '').split(',').some((one) => addressesMatch(/<([^>]*)>/.exec(one)?.[1] ?? one, address));
  let next = Date.now();
  return alike.filter((message) => {
    const until = second(next);
    next = message.created_at;
    return sends.some((s) => s.at >= second(message.created_at) && s.at <= until
      && ((s.conversation_id !== null && s.conversation_id === message.conversation_id) || toThem(s.recipient_id)));
  }).length;
}

/** Whether this sender is looping (the same words again after three of them were each answered by us, with no owner word
 *  in between, since his last dismissal): their message is held for the agent's next turn, the owner gets one card, and
 *  the returned line says so. Null lets the message through; the owner is never held. `content` is the row text about to
 *  be stored. */
export function loopHold(address: string, name: string, content: string): string | null {
  if (isOwnerAddress(address) || isOwnerIMessageRecipient(address)) return null;
  const key = `loop:${address}`;
  const dismissed = getDb().prepare('SELECT at_ms FROM healer_state WHERE scope = ? AND key = ?')
    .get(DISMISSED, key) as { at_ms: number } | undefined;
  const mine = loopWords(fencedWords(content));
  const alike: Alike[] = [];
  const rows = getDb().prepare(
    `SELECT ${ROW_COLS}, conversation_id, created_at FROM messages
      WHERE ${PERSON_INBOUND} AND agent_id = ? AND created_at >= ? ORDER BY seq DESC LIMIT 200`,
  ).iterate(getPrimaryAgentId(), dismissed?.at_ms ?? 0) as IterableIterator<Parameters<typeof ownerWords>[0] & Alike>;
  for (const row of rows) {
    if (ownerWords(row, 0) !== null) break;   // the owner spoke here; only what came after it can be the loop
    if (!row.sender_id || !addressesMatch(row.sender_id, address)) continue;
    const words = loopWords(fencedWords(row.content));
    if (words !== null && words === mine) alike.push(row);
  }
  const count = alike.length + 1;
  if (alike.length < 3 || answered(alike, address) < 3) {
    if (ownerToldOf(key)) ownerConditionCleared(key);
    return null;
  }
  if (!ownerToldOf(key)) {
    tellOwner(key, `${name} has sent your agent the same message ${count} times with no message from you in between, so since ${renderClockTime(Date.now())} their messages wait for your agent's next turn and get no automatic answer. This usually means two automatic senders are answering each other. Dismiss this card to let them through, or send your agent any message.`);
  }
  return `[Held: ${name} has sent the same message ${count} times with no word from the owner in between, so this message did not wake you and gets no automatic answer. You can still answer it yourself.]`;
}

export function getTeamsSafeSenders(): SafeSender[] {
  return readByKey(TEAMS_CONFIG_KEY);
}

export function getTwilioSmsSafeSenders(): SafeSender[] {
  return readByKey(TWILIO_SMS_CONFIG_KEY);
}

export function getTwilioVoiceSafeCallers(): SafeSender[] {
  return readByKey(TWILIO_VOICE_CONFIG_KEY);
}

// Append a sender to a channel's list (dedup by address, case-insensitive); returns whether it was new.
export interface AppendChannelSenderResult {
  ok: true;
  added: boolean;
  totalSenders: number;
}

function appendToKey(key: string, sender: SafeSender): AppendChannelSenderResult {
  const list = readByKey(key);
  const target = sender.address.toLowerCase();
  if (list.some((s) => s.address.toLowerCase() === target)) {
    return { ok: true, added: false, totalSenders: list.length };
  }
  const next = [...list, sender];
  setConfigValue(key, JSON.stringify(next));
  // Mirror the new sender into the contacts store (best-effort) so a trusted
  // name resolves when the user later asks the agent to reach them.
  const channel = configKeyToChannel(key);
  if (channel) syncSafeSenderToContacts(channel, sender, null);
  return { ok: true, added: true, totalSenders: next.length };
}

function moveList(from: string, to: string): void {
  const list = readByKey(from);
  if (list.length === 0) return;
  for (const sender of list) appendToKey(to, sender);
  getDb().prepare('DELETE FROM config WHERE key = ?').run(from);
}

/** A mailbox's list belongs to its address: a disconnect puts it aside under the address, and a sign-in takes the
 *  list of its own address, so another mailbox on the same card starts with none. */
export function setMailListAside(service: MailService, accountId: string, address: string): void {
  moveList(mailKey(service, accountId), mailKey(service, address.toLowerCase()));
}
export function takeMailListBack(service: MailService, accountId: string, address: string): void {
  moveList(mailKey(service, address.toLowerCase()), mailKey(service, accountId));
}

/** A list saved under a slot name ('agent', 'user') belongs to that kind's first mailbox when no account has that
 *  id (a mailbox connected from the dashboard has a random one): it is merged there once, at start. */
export function moveSlotListsToMailboxes(): void {
  for (const service of ['gmail', 'outlook'] as const) {
    for (const kind of ['agent', 'user'] as const) {
      const accounts = service === 'gmail' ? listGoogleAccounts(kind) : listMicrosoftAccounts(kind);
      if (accounts.length === 0 || accounts.some((a) => a.id === kind)) continue;
      moveList(mailKey(service, kind), mailKey(service, accounts[0].id));
    }
  }
}

export function appendMailSafeSender(service: MailService, accountId: string, sender: SafeSender): AppendChannelSenderResult {
  return appendToKey(mailKey(service, accountId), sender);
}
export function appendTeamsSafeSender(sender: SafeSender): AppendChannelSenderResult {
  return appendToKey(TEAMS_CONFIG_KEY, sender);
}

// Boot-time reconcile: mirror every safe-sender list into the contacts store on EVERY startup, so a trusted sender
// always has a contact the agent can resolve by name. The mirror is additive and one-way (create or augment,
// never delete), so a contact the user deleted can reappear while its sender stays on the allowlist.
// It matches on the channel address, so a re-run is a no-op once a sender is on file; the lists are small.
export function backfillSafeSenderContacts(): { created: number; updated: number; skipped: boolean } {
  const db = getDb();

  let created = 0;
  let updated = 0;
  // Match every safe-sender list by key shape (catches the per-mailbox gmail/outlook keys without listing them).
  const rows = db
    .prepare("SELECT key, value FROM config WHERE key LIKE '%approved_senders%' OR key LIKE '%approved_callers%'")
    .all() as Array<{ key: string; value: string }>;
  for (const { key, value } of rows) {
    const channel = configKeyToChannel(key);
    if (!channel) continue;
    const r = syncSafeSendersToContacts(channel, parseSafeSenders(value), null);
    created += r.created;
    updated += r.updated;
  }

  return { created, updated, skipped: false };
}
