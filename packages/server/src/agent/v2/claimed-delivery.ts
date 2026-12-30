// The claimed-send floor. It fires when the decision model says the reply claims a send, to someone else or to the
// person being replied to, and that recipient's ledger rows hold no delivered or queued send since the request this turn
// serves was opened. With no verdict it stands down: whether a reply claims a send is meaning.
// A person who orders no send may be told of an earlier one: a send in the day before to somebody the words name keeps the
// claim. Otherwise the steer names that recipient's last send, since a true reply may be about that one.

import { channelOfSendTool } from '@dojo/shared';
import { getDb } from '../../db/connection.js';
import { recipientIdsMatch, resolveCanonicalRecipientId } from '../recipient-identity.js';
import { isOwnerOn } from '../../services/owner-on.js';
import { askIdForMessage } from '../../work/store.js';
import { sqlTime } from '../../work/tracker-view.js';
import { channelLabel, relativeTimeAgo } from './outbound-ledger.js';
import { resolveRecipientDisplay } from '../../contacts/resolve-recipient.js';
import type { ChannelKind } from '@dojo/shared';

export interface ClaimedSendInput {
  agentId: string;
  turnNumber: number | null;
  /** The decision model's `claims_sent_to_third_party` and `claims_sent_to_counterparty` verdicts; undefined when none. */
  claimsSend: { thirdParty: boolean | undefined; counterparty: boolean | undefined };
  /** Its `told_to_ask_someone` verdict (only a clear no lets an earlier send keep the claim), and the words that may name a recipient. */
  ordersSend: boolean | undefined;
  said: string;
  /** The person being replied to: their rows answer only a claimed send to them, and only from a send tool. */
  counterpartyId: string | null;
  /** The person being replied to is the owner: a row to the owner on its own channel (their mailbox) is to them too. */
  counterpartyIsOwner: boolean;
  /** The ask this turn serves (its message id), whose opening bounds "this request"; with none, the turn's start. */
  request: string | null;
  turnStartedMs: number;
}

/** Fires with the steer's latch key; when this turn's own send to the claimed recipient did not land, its outcome; and
 *  the last send to that recipient in the day before the request, which a true reply may be about. */
export interface ClaimedSend { latchKey: string; failedOutcome: string | null; earlier?: string }

// Only the receipt of a mailed invitation brings a calendar or file-share name into these rows: no delivery row carries one.
const isSendTool = (name: string): boolean => channelOfSendTool(name) !== null || name === 'send_to_agent' || name === 'broadcast_to_group'
  || /^(calendar_(create|update|delete|respond_invite)|onedrive_share$)/.test(name);

/** Do the words hold this name whole, or one capitalised word of it ("Nora" for "Nora Example")? */
function namesRecipient(said: string, name: string): boolean {
  const [text, whole] = [said, name].map((s) => ` ${s.split(/[^\p{L}\p{N}]+/u).filter(Boolean).join(' ')} `);
  return text.toLowerCase().includes(whole.toLowerCase()) || (name.match(/\p{Lu}\p{L}{2,}/gu) ?? []).some((w) => text.includes(` ${w} `));
}

export function decideClaimedSend(i: ClaimedSendInput): ClaimedSend | null {
  if (i.claimsSend.thirdParty !== true && i.claimsSend.counterparty !== true) return null;
  const opened = i.request ? (getDb().prepare('SELECT opened_at FROM work WHERE id = ?').get(askIdForMessage(i.request)) as { opened_at: number } | undefined)?.opened_at : undefined;
  const since = sqlTime(opened ?? i.turnStartedMs);
  // An emailed invitation (event guests, a meeting reply, a shared file) has no delivery row: its receipt is the record that it went.
  const from = sqlTime((opened ?? i.turnStartedMs) - 86_400_000);
  const all = getDb().prepare(
    `SELECT id, tool, outcome, channel, recipient_id, recipient_display, turn_number, created_at, rowid AS seq FROM deliveries
      WHERE agent_id = ? AND created_at >= ? AND channel NOT IN ('dashboard', 'voice')
        AND outcome IN ('delivered', 'pending', 'failed', 'suppressed', 'held')
     UNION ALL
     SELECT id, tool, 'delivered', 'email', recipient, NULL, turn_number, created_at, rowid FROM tool_receipts
      WHERE agent_id = ? AND created_at >= ? AND json_extract(detail, '$.invited') = 1
      ORDER BY created_at DESC, seq DESC`,
  ).all(i.agentId, from, i.agentId, from) as Array<{ id: string; tool: string; outcome: string; channel: string; recipient_id: string | null; recipient_display: string | null; turn_number: number | null; created_at: string }>;
  const toThem = (r: { channel: string; recipient_id: string | null }): boolean => !!(i.counterpartyId && r.recipient_id
    && (recipientIdsMatch(r.recipient_id, i.counterpartyId) || (i.counterpartyIsOwner && isOwnerOn(r.channel, r.recipient_id))));
  // For their own claim a row counts unless it is known to be someone else's: their other address may be in no store.
  const theirs = resolveCanonicalRecipientId(i.counterpartyId);
  const someoneElse = (r: { channel: string; recipient_id: string | null }): boolean => (resolveCanonicalRecipientId(r.recipient_id) ?? theirs) !== theirs
    || (!i.counterpartyIsOwner && !!r.recipient_id && isOwnerOn(r.channel, r.recipient_id));
  const unmet = [
    i.claimsSend.thirdParty === true && all.filter((r) => !toThem(r)),
    i.claimsSend.counterparty === true && i.counterpartyId !== null && all.filter((r) => (toThem(r) || (r.channel !== 'a2a' && !someoneElse(r))) && isSendTool(r.tool)),
  ].find((rows) => rows && !rows.some((r) => (r.outcome === 'delivered' || r.outcome === 'pending') && r.created_at >= since));
  if (!unmet) return null;
  const failed = unmet.find((r) => r.outcome !== 'pending' && i.turnNumber !== null && r.turn_number === i.turnNumber);
  const nameOf = (r: typeof all[number]): string => (r.channel === 'a2a' ? r.recipient_display : resolveRecipientDisplay(r.channel as ChannelKind, r.recipient_id)) || 'someone';
  // Newest first: an earlier send keeps no claim when a later one to the same person did not land.
  const others = all.filter((r) => !toThem(r));
  const named = others.filter((r) => namesRecipient(i.said, nameOf(r)));
  if (!failed && named[0]?.outcome === 'delivered' && i.ordersSend === false) return null;
  const before = [...named, ...unmet, ...others].find((r) => r.outcome === 'delivered');
  const earlier = before ? `${channelLabel(before.channel as ChannelKind)} to ${nameOf(before)}, ${relativeTimeAgo(before.created_at)}` : undefined;
  return failed ? { latchKey: `delivery:${failed.id}`, failedOutcome: failed.outcome, earlier } : { latchKey: `request:${i.request ?? `turn:${i.turnNumber}`}`, failedOutcome: null, earlier };
}

export function claimedSendSteer(d: ClaimedSend): string {
  const head = d.failedOutcome
    ? `your reply says something was sent, but this turn's delivery record is "${d.failedOutcome}": the send did NOT land.`
    : 'your reply says something was sent, and no send ran for this request.';
  const earlier = d.earlier ? ` The record shows an earlier send: ${d.earlier}. Check whether your reply is about that send before sending anything again; if it is, keep your reply and carry on. If nothing went,` : '';
  const act = d.failedOutcome ? 'retry the send with the correct tool, or tell the person you are talking to plainly that it has not gone through yet'
    : 'send it now with the correct tool (send_to_agent for another agent, imessage_send / the email-send tool for a person), or tell the person you are talking to plainly that it was not sent';
  return `[System: ${head}${earlier || ' Either'} ${act}.]`;
}
