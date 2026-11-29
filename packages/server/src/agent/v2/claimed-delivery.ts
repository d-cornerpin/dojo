// The claimed-send floor. It fires only when the decision model says the reply claims a send to someone other than
// the person being replied to, no send tool ran this turn, and the ledger holds no delivered send to anyone else since
// the request this turn serves was opened. With no verdict it stands down: whether a reply claims a send is meaning.
// The steer names the last send to someone else in the day before, since a true reply may be about that one.

import { channelOfSendTool } from '@dojo/shared';
import { getDb } from '../../db/connection.js';
import { recipientIdsMatch } from '../recipient-identity.js';
import { askIdForMessage } from '../../work/store.js';
import { channelLabel, relativeTimeAgo } from './outbound-ledger.js';
import { resolveRecipientDisplay } from '../../contacts/resolve-recipient.js';
import type { ChannelKind } from '@dojo/shared';

export interface ClaimedSendInput {
  agentId: string;
  turnNumber: number | null;
  /** The decision model's `claims_sent_to_third_party` verdict; undefined when it gave none. */
  claimsSend: boolean | undefined;
  /** Tools that succeeded this turn. */
  toolCallsThisTurn: ReadonlyArray<{ name: string }>;
  /** The person being replied to: their own rows are not a send to someone else. */
  counterpartyId: string | null;
  /** The ask this turn serves (its message id), whose opening bounds "this request"; with none, the turn's start. */
  request: string | null;
  turnStartedMs: number;
}

/** Fires with the steer's latch key; when this turn's own send to someone else did not land, its outcome; and the
 *  last send to someone else in the day before the request, which a true reply may be about. */
export interface ClaimedSend { latchKey: string; failedOutcome: string | null; earlier?: string }

const isSendTool = (name: string): boolean => channelOfSendTool(name) !== null || name === 'send_to_agent' || name === 'broadcast_to_group';

export function decideClaimedSend(i: ClaimedSendInput): ClaimedSend | null {
  if (i.claimsSend !== true || i.toolCallsThisTurn.some((t) => isSendTool(t.name))) return null;
  const opened = i.request ? (getDb().prepare('SELECT opened_at FROM work WHERE id = ?').get(askIdForMessage(i.request)) as { opened_at: number } | undefined)?.opened_at : undefined;
  const sqlTime = (ms: number): string => new Date(ms).toISOString().replace('T', ' ').slice(0, 19);
  const since = sqlTime(opened ?? i.turnStartedMs);
  const all = getDb().prepare(
    `SELECT id, outcome, channel, recipient_id, turn_number, created_at FROM deliveries
      WHERE agent_id = ? AND created_at >= ? AND channel NOT IN ('dashboard', 'voice')
        AND outcome IN ('delivered', 'failed', 'suppressed', 'held') ORDER BY rowid DESC`,
  ).all(i.agentId, sqlTime((opened ?? i.turnStartedMs) - 86_400_000)) as Array<{ id: string; outcome: string; channel: string; recipient_id: string | null; turn_number: number | null; created_at: string }>;
  const toOthers = all.filter((r) => !(i.counterpartyId && r.recipient_id && recipientIdsMatch(r.recipient_id, i.counterpartyId)));
  if (toOthers.some((r) => r.outcome === 'delivered' && r.created_at >= since)) return null;
  const failed = toOthers.find((r) => i.turnNumber !== null && r.turn_number === i.turnNumber);
  const before = toOthers.find((r) => r.outcome === 'delivered');
  const earlier = before ? `${channelLabel(before.channel as ChannelKind)} to ${resolveRecipientDisplay(before.channel as ChannelKind, before.recipient_id) || 'someone'}, ${relativeTimeAgo(before.created_at)}` : undefined;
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
