// The claimed-send floor. It fires only when the decision model says the reply claims a send to someone other than
// the person being replied to, no send tool ran this turn, and the ledger holds no delivered send to anyone else since
// the request this turn serves was opened. With no verdict it stands down: whether a reply claims a send is meaning.

import { channelOfSendTool } from '@dojo/shared';
import { getDb } from '../../db/connection.js';
import { recipientIdsMatch } from '../recipient-identity.js';
import { askIdForMessage } from '../../work/store.js';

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

/** Fires with the steer's latch key and, when this turn's own send to someone else did not land, its outcome. */
export interface ClaimedSend { latchKey: string; failedOutcome: string | null }

const isSendTool = (name: string): boolean => channelOfSendTool(name) !== null || name === 'send_to_agent' || name === 'broadcast_to_group';

export function decideClaimedSend(i: ClaimedSendInput): ClaimedSend | null {
  if (i.claimsSend !== true || i.toolCallsThisTurn.some((t) => isSendTool(t.name))) return null;
  const opened = i.request ? (getDb().prepare('SELECT opened_at FROM work WHERE id = ?').get(askIdForMessage(i.request)) as { opened_at: number } | undefined)?.opened_at : undefined;
  const since = new Date(opened ?? i.turnStartedMs).toISOString().replace('T', ' ').slice(0, 19);
  const rows = getDb().prepare(
    `SELECT id, outcome, recipient_id, turn_number FROM deliveries
      WHERE agent_id = ? AND created_at >= ? AND channel NOT IN ('dashboard', 'voice')
        AND outcome IN ('delivered', 'failed', 'suppressed', 'held') ORDER BY rowid DESC`,
  ).all(i.agentId, since) as Array<{ id: string; outcome: string; recipient_id: string | null; turn_number: number | null }>;
  const toOthers = rows.filter((r) => !(i.counterpartyId && r.recipient_id && recipientIdsMatch(r.recipient_id, i.counterpartyId)));
  if (toOthers.some((r) => r.outcome === 'delivered')) return null;
  const failed = toOthers.find((r) => i.turnNumber !== null && r.turn_number === i.turnNumber);
  return failed ? { latchKey: `delivery:${failed.id}`, failedOutcome: failed.outcome } : { latchKey: `request:${i.request ?? `turn:${i.turnNumber}`}`, failedOutcome: null };
}

export function claimedSendSteer(d: ClaimedSend): string {
  return d.failedOutcome
    ? `[System: your reply says something was sent, but this turn's delivery record is "${d.failedOutcome}": the send did NOT land. `
      + 'Either retry the send with the correct tool, or tell the person you are talking to plainly that it has not gone through yet.]'
    : '[System: your reply says something was sent, and no send ran for this request. Send it now with the correct tool '
      + '(send_to_agent for another agent, imessage_send / the email-send tool for a person), or tell the person you are '
      + 'talking to plainly that it was not sent.]';
}
