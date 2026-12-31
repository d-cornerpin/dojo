// At start: contacts saved before get their numbers in the saved form, and two cards of one person become one.
import { addressesMatch, isPhoneNumber } from '@dojo/shared';
import { getDb } from '../db/connection.js';
import { allContacts, deleteContact, uniqAddresses, updateContact, type ContactRecord } from './store.js';

const nameless = (c: ContactRecord): boolean => isPhoneNumber(c.displayName);
const names = (c: ContactRecord): string[] => [c.displayName, c.preferredName ?? ''].map((n) => n.trim().toLowerCase()).filter(Boolean);
const numbers = (c: ContactRecord): string[] => [...c.phones, ...c.imessageHandles].filter(isPhoneNumber);

/** One number under two names stays two cards: a family can share a phone. A card named by its number has no name. */
const onePerson = (a: ContactRecord, b: ContactRecord): boolean =>
  (names(a).some((n) => names(b).includes(n)) || nameless(a) || nameless(b))
  && numbers(a).some((x) => numbers(b).some((y) => addressesMatch(x, y)));

/** Everything `from` says goes onto the older card; what differs from it is kept in the notes. */
function join(into: ContactRecord, from: ContactRecord): ContactRecord {
  const displayName = nameless(into) ? from.displayName : into.displayName, preferredName = into.preferredName || from.preferredName;
  const kept = names({ ...into, displayName, preferredName });
  const differing = [
    ...[from.displayName, from.preferredName].filter((n) => n && !isPhoneNumber(n) && !kept.includes(n.trim().toLowerCase())).map((n) => `Also called: ${n}`),
    ...([['Also at', 'company'], ['Also', 'role']] as const)
      .filter(([, field]) => into[field] && from[field] && into[field] !== from[field]).map(([label, field]) => `${label}: ${from[field]}`),
  ];
  const joined = updateContact(into.id, {
    displayName, preferredName, company: into.company || from.company, role: into.role || from.role,
    emails: from.emails, phones: from.phones, imessageHandles: from.imessageHandles, tags: from.tags,
    notes: [from.notes, ...differing].filter(Boolean).join('\n'),
  }, into.lastUpdatedByAgentId, 'append');
  deleteContact(from.id);
  return joined ?? into;
}

/** Returns how many cards were joined into another. */
export function joinDoubledContacts(): number {
  const db = getDb();
  const write = db.prepare('UPDATE contacts SET phones = ?, imessage_handles = ? WHERE id = ?');   // no edit: the time of the last change stays
  return db.transaction(() => {
    const kept: ContactRecord[] = [];
    const cards = allContacts();
    for (const card of cards) {
      const phones = uniqAddresses(card.phones), imessageHandles = uniqAddresses(card.imessageHandles);
      if (JSON.stringify([phones, imessageHandles]) !== JSON.stringify([card.phones, card.imessageHandles])) {
        write.run(JSON.stringify(phones), JSON.stringify(imessageHandles), card.id);
      }
      const twin = kept.findIndex((k) => onePerson(k, card));
      if (twin < 0) kept.push({ ...card, phones, imessageHandles });
      else kept[twin] = join(kept[twin], card);
    }
    return cards.length - kept.length;
  })();
}
