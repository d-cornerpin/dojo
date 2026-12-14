// What the main agent knows about the owner right now and how it can reach him: every door is read from stored
// facts (config and the database), never from the network; the one calendar read happens in the background and is stored.
import { getDb } from '../db/connection.js';
import { getChannelCapabilities } from './capability-registry.js';
import { getPresence } from './presence.js';
import { addressesMatch, ownerIMessageRecord, ownerIMessageRecords } from './safe-senders.js';
import { normalisePhone, resolveRecipient } from '../twilio/approved-number.js';
import { getTeamsSafeSenders, getTwilioVoiceSafeCallers, getTwilioSmsSafeSenders } from './channel-safe-senders.js';
import { ownerMailboxes } from './owner-mailboxes.js';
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

export interface Door {
  door: 'dashboard' | 'imessage' | 'sms' | 'call' | 'email' | 'teams';
  label: string;
  how: string;
  carries: string;
  reachesNow: boolean;
  history: string;
}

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
  if (hisNumber === null) return doors;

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
  return doors;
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
