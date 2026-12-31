// A number written with + or 00 keeps its country code: a ten-digit Danish number is not the American
// number with the same ten digits. A ten-digit number written without either is still read as American.
import { describe, it, expect } from 'vitest';
import { resolveRecipient } from '../approved-number.js';
import { addressesMatch } from '../../services/safe-senders.js';
import { recipientIdsMatch } from '../../agent/recipient-identity.js';

// One set of ten digits, from the fictional 555-01xx range: American with area code 458, Danish with country code 45.
const digits = ['458', '555', '0100'];
const american = `+1${digits.join('')}`;
const danish = `+${digits.join('')}`;
const list = [{ name: 'American', address: digits.join('-') }, { name: 'Dane', address: danish }];

describe('an approved number', () => {
  it.each([
    [danish, 'Dane'],
    [`00${digits.join(' ')}`, 'Dane'],
    [american, 'American'],
    [digits.join('-'), 'American'],
  ])('%s is %s', (typed, name) => {
    expect(resolveRecipient(list, typed)?.name).toBe(name);
  });

  it('a message from the Dane is not from the American, and the Dane saved without the + is still heard', () => {
    for (const same of [addressesMatch, recipientIdsMatch]) {
      expect(same(danish, american)).toBe(false);
      expect(same(danish, digits.join(' '))).toBe(true);
    }
  });
});
