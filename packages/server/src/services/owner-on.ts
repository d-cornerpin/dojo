// Is this recipient the owner on this channel? One function, dispatching by channel: email and Teams by the
// owner's connected user mailboxes, the rest by the one phone/iMessage owner rule. Never a name. The Teams arm
// here judges RECIPIENT addresses; an inbound Teams sender is judged by Graph identity, below.
import { isOwnerIMessageRecipient } from './safe-senders.js';
import { isOwnerAddress } from './owner-mailboxes.js';
import { listMicrosoftAccounts } from '../microsoft/accounts.js';

export function isOwnerOn(channel: string, recipient: string): boolean {
  try {
    if (channel === 'email' || channel === 'teams') return isOwnerAddress(recipient);
    return isOwnerIMessageRecipient(recipient);
  } catch { return false; }
}

/** Is this inbound Teams sender the owner? True only when the sender's Graph user id and tenant both match a
 *  connected user Microsoft account; a member-list email address alone never decides. */
export function isTeamsSenderOwner(userId?: string, tenantId?: string): boolean {
  try {
    const same = (v: string | null | undefined): string => (v ?? '').trim().toLowerCase();
    const uid = same(userId), tid = same(tenantId);
    if (!uid || !tid) return false;
    return listMicrosoftAccounts('user').some((a) => a.connected && same(a.graphUserId) === uid && same(a.tenantId) === tid);
  } catch { return false; }
}
