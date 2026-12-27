// Strip formatting only for phone-like ids: a-b@example.com and ab@example.com are two people. A number pasted
// from Contacts carries invisible direction marks.
export function normRecipientId(s: unknown): string {
  const raw = String(s ?? '').replace(/\p{Cf}/gu, '').trim().toLowerCase();
  return /^[\d\s()+./\p{Pd}]+$/u.test(raw) ? raw.replace(/\D/g, '') : raw;
}

/** The one address comparison: the same address, or two phone numbers of which one is the ending of the other (a
 *  missing country code). An ending under 7 digits is a short service number, never a person's. */
export function addressesMatch(a: string, b: string): boolean {
  const [short, long] = [normRecipientId(a), normRecipientId(b)].sort((x, y) => x.length - y.length);
  return short !== '' && (short === long || (/^\d{7,}$/.test(short) && /^\d+$/.test(long) && long.endsWith(short)));
}
