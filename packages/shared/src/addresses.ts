// The one place that says how an address is written and whether two of them are the same person's.

/** The country calling code a full number starts with, as the ITU gives them out. */
const COUNTRY_CODE = /^(?:1|7|2(?:[07]|[1-689]\d)|3(?:[0-469]|[578]\d)|4(?:2\d|[013-9])|5(?:[1-8]|[09]\d)|6(?:[0-6]|[7-9]\d)|8(?:[1246]|[0578]\d)|9(?:[0-58]|[679]\d))/;
const PHONE = /^\+?\d{7,}$/;   // fewer digits is a short service number, never a person's
const US_NATIONAL = /^[2-9]\d\d[2-9]\d{6}$/;

/** An address in the form that is compared: a phone number as its digits, with a + when it was written with its country
 *  code; anything else in lower case. A number pasted from Contacts carries invisible direction marks. */
export function addressForm(address: unknown): string {
  const raw = String(address ?? '').replace(/\p{Cf}/gu, '').trim().toLowerCase();
  if (!/^[\d\s()+./\p{Pd}]*\d[\d\s()+./\p{Pd}]*$/u.test(raw)) return raw;
  // The 0 of "+44 (0)" is dialled only inside the country; an Italian number keeps it.
  const digits = raw.replace(/^((?!\D*(?:00)?39)[^()]*\d[^()]*)\(0\)/, '$1').replace(/\D/g, '');
  const dialled = digits.replace(/^(?:00|011)(?=[1-9]\d{8})/, '');   // 00 and 011 stand for the +
  return /^\D*\+/.test(raw) || dialled !== digits ? `+${dialled.replace(/^0+(?=\d)/, '')}` : digits;
}

export const isPhoneNumber = (address: string): boolean => PHONE.test(addressForm(address));

const digitsOf = (form: string): string => form.replace(/^\+(?=\d+$)/, '');

/** A number without the 0 that is dialled inside a country: in front, or after the country code of a full number. */
function withoutTrunkZero(form: string): string {
  const digits = digitsOf(form).replace(/^0+/, '');
  if (!/^\+|^\d{12}/.test(form)) return digits;
  const code = COUNTRY_CODE.exec(digits)?.[0] ?? '';
  return code + digits.slice(code.length).replace(/^0/, '');
}

/** The one address comparison: the same address, or a phone number written once with and once without its country code.
 *  Two numbers that both name their country are the same only digit for digit. */
export function addressesMatch(a: string, b: string): boolean {
  const [x, y] = [addressForm(a), addressForm(b)];
  if (digitsOf(x) === digitsOf(y)) return x !== '';
  if (!PHONE.test(x) || !PHONE.test(y)) return false;
  const [short, long] = [x, y].map((form) => ({ full: form.startsWith('+'), digits: withoutTrunkZero(form) }))
    .sort((m, n) => m.digits.length - n.digits.length);
  if (short.digits === long.digits) return true;
  if (short.full || !long.digits.endsWith(short.digits)) return false;
  const code = long.digits.slice(0, -short.digits.length);
  return short.digits.length >= 10 || (short.digits.length >= 7 && COUNTRY_CODE.exec(code)?.[0] === code);
}

/** Whether a number ends with one that was saved without its area or country code, from `least` digits on. Every area
 *  has such an ending, so this alone names nobody: it only keeps the owner known by the number he saved for himself. */
export function endsWithSaved(address: string, saved: string, least: number): boolean {
  const ending = digitsOf(addressForm(saved));
  return isPhoneNumber(address) && isPhoneNumber(saved) && ending.length >= least && digitsOf(addressForm(address)).endsWith(ending);
}

/** The entry that holds this address: the one written the same, else the one it matches. Entries of different people
 *  that all match a number without its country code are no answer. */
export function findByAddress<T extends { address: string }>(list: readonly T[], address: string): T | null {
  const near = list.filter((e) => addressesMatch(e.address, address));
  const same = near.find((e) => addressForm(e.address) === addressForm(address));
  return same ?? (near.every((e) => addressesMatch(e.address, near[0].address)) ? near[0] ?? null : null);
}

/** An address as it is saved: a phone number as + and its digits, with the country code it was written with, else the
 *  one of `own` (a full number of the owner's country) when it is as long as a number there. The rest stays as typed,
 *  also a number that begins with that code and is too short to hold it: it could be read two ways. */
export function savedAddress(address: string, own: string | null): string {
  const form = addressForm(address);
  if (/^\+\d/.test(form)) return form;
  const ownDigits = digitsOf(addressForm(own)), code = COUNTRY_CODE.exec(ownDigits)?.[0];
  if (!code || !PHONE.test(form)) return address.trim();
  const trunkZero = /^(?:1|39)$/.test(code) ? /^$/ : /^0/;   // North America dials none, Italy keeps it
  const national = form.startsWith(code) ? form.slice(code.length) : form.replace(trunkZero, '');
  const fits = national.length === ownDigits.length - code.length && (code !== '1' || US_NATIONAL.test(national));
  return fits ? `+${code}${national}` : address.trim();
}
