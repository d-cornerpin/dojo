// Is this recipient the owner on this channel? One function, dispatching by channel: email and Teams by the
// owner's connected user mailboxes, the rest by the one phone/iMessage owner rule. Never a name.
import { isOwnerIMessageRecipient } from './safe-senders.js';
import { isOwnerAddress } from './owner-mailboxes.js';

export function isOwnerOn(channel: string, recipient: string): boolean {
  try {
    if (channel === 'email' || channel === 'teams') return isOwnerAddress(recipient);
    return isOwnerIMessageRecipient(recipient);
  } catch { return false; }
}
