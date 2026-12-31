// Approved-number check for outbound texts and calls.

import { findByAddress, isPhoneNumber } from '@dojo/shared';
import { ownerIMessageRecords } from '../services/safe-senders.js';

export interface ApprovedEntry { name: string; address: string }

/** List first, then the owner's number(s); callers use the returned SAVED entry. Null when nobody approved has it. */
export function resolveRecipient(list: readonly ApprovedEntry[], typed: string): ApprovedEntry | null {
  if (!isPhoneNumber(typed)) return null;
  const listed = findByAddress(list, typed);
  if (listed) return listed;
  let owners: ApprovedEntry[] = [];
  try { owners = ownerIMessageRecords(); } catch { /* owner unknown: only the list applies */ }
  return findByAddress(owners, typed);
}
