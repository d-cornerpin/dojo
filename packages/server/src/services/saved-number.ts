// Every phone number is saved in one written form, +<country code><number>, wherever it enters the Dojo.
import { addressForm, isPhoneNumber, savedAddress } from '@dojo/shared';
import { getConfigValue, setConfigValue } from '../config/config-value.js';
import { getDb } from '../db/connection.js';
import { getDefaultFromNumber } from '../twilio/auth.js';
import { ownerIMessageRecords } from './safe-senders.js';

const full = (address: string): boolean => addressForm(address).startsWith('+') && isPhoneNumber(address);

/** A full number of the owner's country, from his own iMessage number; null when it does not show the country. */
const hisNumber = (): string | null => ownerIMessageRecords().map((r) => r.address).find(full) ?? null;

export function savedForm(address: string): string {
  try {
    const own = hisNumber() ?? getDefaultFromNumber();
    return savedAddress(address, own && full(own) ? own : null);
  } catch {
    return savedAddress(address, null);
  }
}

/** A stored approved list with its addresses in the saved form; a name that only repeats the address follows it. The
 *  owner's own entry never takes the country of the number the Dojo calls from: a wrong guess would shut him out. */
export function savedList(value: string): string {
  let list: unknown;
  try { list = JSON.parse(value); } catch { return value; }
  if (!Array.isArray(list)) return value;
  const owners = ownerIMessageRecords().map((r) => r.address), own = hisNumber();
  const saved = (address: string, starred: boolean): string => starred || owners.includes(address.trim()) ? savedAddress(address, own) : savedForm(address);
  return JSON.stringify(list.map((entry) => {
    if (typeof entry === 'string') return saved(entry, false);
    if (typeof entry?.address !== 'string') return entry;
    const address = saved(entry.address, entry.is_primary === true);
    return { ...entry, address, ...(entry.name === entry.address ? { name: address } : {}) };
  }));
}

/** At start: the approved numbers saved before, and the older setting that names the owner, are brought to the saved form. */
export function rewriteSavedLists(): void {
  getDb().transaction(() => {
    const his = getConfigValue('imessage_default_sender');
    const own = hisNumber();
    for (const key of ['imessage_approved_senders', 'twilio_sms_approved_senders', 'twilio_voice_approved_callers']) {
      const value = getConfigValue(key), saved = value === null ? null : savedList(value);
      if (saved !== null && saved !== value) setConfigValue(key, saved);
    }
    if (his && savedAddress(his, own) !== his) setConfigValue('imessage_default_sender', savedAddress(his, own));
  })();
}
