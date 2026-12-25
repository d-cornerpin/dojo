// Who a message is from is decided by the whole mail address, or by a phone number however it is written: never by a
// piece of a number, and never by a mail address without its signs.
import { describe, it, expect } from 'vitest';
import { addressesMatch } from '../../services/safe-senders.js';
import { recipientIdsMatch } from '../recipient-identity.js';
import { chooseOwnerRecipient } from '../../../../../watchdog/src/owner-recipient.js';

describe('one person or two', () => {
  it.each([
    ['mary-ann@example.com', 'maryann@example.com'],
    ['a+b@example.com', 'ab@example.com'],
    ['72975', '+15557297512'],
    ['5551234', '+15551234999'],
    ['anna.2025550110@example.com', 'bob.2025550110@example.com'],
  ])('%s and %s are two', (a, b) => {
    for (const [x, y] of [[a, b], [b, a]]) {
      expect(addressesMatch(x, y)).toBe(false);
      expect(recipientIdsMatch(x, y)).toBe(false);
    }
  });

  it.each([
    ['Mary-Ann@Example.com', 'mary-ann@example.com'],
    ['+1 (202) 555-0110', '2025550110'],
    ['\u202a+1\u00a0202\u2011555\u20110110\u202c', '+12025550110'],
    ['72975', '72975'],
  ])('%s and %s are one', (a, b) => {
    expect(addressesMatch(a, b)).toBe(true);
    expect(addressesMatch(b, a)).toBe(true);
  });

  it('the watchdog texts the owner on the list, not a candidate that only looks like someone on it', () => {
    const list = [{ address: 'mary-ann@example.com' }, { address: 'owner@example.com', is_primary: true }];
    expect(chooseOwnerRecipient(list, 'maryann@example.com')).toBe('owner@example.com');
  });
});
