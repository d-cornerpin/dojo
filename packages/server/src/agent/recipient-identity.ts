// Canonical recipient identity: resolve through the stores first (contacts, then iMessage
// safe-sender records) and compare by resolved ID, so one person in three formats agrees.
// An uncertain compare returns false: a possible duplicate reply, never a silent drop.
import { addressForm, addressesMatch, findByAddress } from '@dojo/shared';
import { getDb } from '../db/connection.js';

interface ContactIdentityRow {
  id: string;
  display_name: string;
  preferred_name: string | null;
  emails: string;
  phones: string;
  imessage_handles: string;
}

function parseArray(raw: string): string[] {
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) ? v.map(x => String(x)) : [];
  } catch {
    return [];
  }
}

// Resolve a recipient string to a stable canonical identity, or null when no store
// knows it. Contacts win so both channels of one person converge on one id. A name two contacts
// answer to, or an address on two contacts' cards, is no identity: which one is meant is not guessed.
export function resolveCanonicalRecipientId(raw: unknown): string | null {
  const norm = addressForm(raw);
  if (!norm) return null;
  try {
    const db = getDb();
    const contacts = db.prepare(
      'SELECT id, display_name, preferred_name, emails, phones, imessage_handles FROM contacts',
    ).all() as ContactIdentityRow[];
    const held = contacts.flatMap((c) => [...parseArray(c.emails), ...parseArray(c.phones), ...parseArray(c.imessage_handles)]
      .map((address) => ({ address, id: c.id })));
    const holder = findByAddress(held, norm);
    if (holder) return held.some((h) => h.id !== holder.id && addressesMatch(h.address, holder.address)) ? null : `contact:${holder.id}`;
    const named = contacts.filter((c) => c.display_name.trim().toLowerCase() === norm || c.preferred_name?.trim().toLowerCase() === norm);
    if (named.length > 1) return null;
    if (named.length === 1) return `contact:${named[0].id}`;
    const rawSenders = (db.prepare("SELECT value FROM config WHERE key = 'imessage_approved_senders'")
      .get() as { value: string } | undefined)?.value ?? null;
    const senders: unknown = rawSenders ? JSON.parse(rawSenders) : null;
    if (Array.isArray(senders)) {
      const known = senders.filter((s): s is { address: string; name?: string } => typeof s?.address === 'string' && s.address.trim() !== '');
      const sender = findByAddress(known, norm) ?? known.find((s) => s.name?.trim().toLowerCase() === norm);
      if (sender) return `im:${addressForm(sender.address)}`;
    }
  } catch {
    // Store failures must not throw in the executor path: degrade to a null identity and
    // let callers fall to the string compare.
  }
  return null;
}

// Same target? The addresses themselves are the same, or the stores know both as one person.
export function recipientIdsMatch(a: unknown, b: unknown): boolean {
  const [x, y] = [addressForm(a), addressForm(b)];
  if (!x || !y) return false;
  if (addressesMatch(x, y)) return true;
  const known = resolveCanonicalRecipientId(x);
  return known !== null && known === resolveCanonicalRecipientId(y);
}
