import { describe, it, expect } from 'vitest';
import { parseAddressList, placeMailbox, type MailAddress } from '../mail-inbound-facts.js';

// Build a MailAddress without the noise; display defaults to null.
const A = (address: string, display: string | null = null): MailAddress => ({ address, display });

describe('parseAddressList', () => {
  it('splits the mixed example into three entries with display names', () => {
    expect(
      parseAddressList('Auntie Florist <Auntie@Example.com>, "Example, Cousin" <cousin@y.test>, sailor@z.test'),
    ).toEqual([
      { address: 'auntie@example.com', display: 'Auntie Florist' },
      { address: 'cousin@y.test', display: 'Example, Cousin' },
      { address: 'sailor@z.test', display: null },
    ]);
  });

  it('dedupes by lower-cased address, keeping the first occurrence', () => {
    expect(parseAddressList('A@example.com, a@EXAMPLE.COM')).toEqual([{ address: 'a@example.com', display: null }]);
  });

  it('gives [] for empty, null, undefined, and undisclosed recipients', () => {
    expect(parseAddressList('')).toEqual([]);
    expect(parseAddressList(null)).toEqual([]);
    expect(parseAddressList(undefined)).toEqual([]);
    expect(parseAddressList('undisclosed-recipients:;')).toEqual([]);
  });

  it('does not split a comma inside a quoted name that also carries an angle address', () => {
    const out = parseAddressList('"Last, F <j@example.com>" <real@example.com>');
    expect(out).toHaveLength(1);
    expect(out[0].address).toBe('real@example.com');
  });
});

describe('placeMailbox', () => {
  it('reports "to" when an own address is on To', () => {
    expect(placeMailbox(['me@example.com'], [A('me@example.com')], [])).toBe('to');
  });

  it('reports "cc" when an own address is on Cc only', () => {
    expect(placeMailbox(['me@example.com'], [], [A('ME@EXAMPLE.COM')])).toBe('cc');
  });

  it('reports "neither" when the own address is on neither', () => {
    expect(placeMailbox(['me@example.com'], [A('someone@example.com')], [A('else@example.com')])).toBe('neither');
  });

  it('reports "to" when the own address is on both To and Cc', () => {
    expect(placeMailbox(['me@example.com'], [A('me@example.com')], [A('me@example.com')])).toBe('to');
  });

  it('does not fuzzy-match a look-alike address', () => {
    expect(placeMailbox(['owner@example.com'], [A('own-er@example.com')], [])).toBe('neither');
  });

  it('finds the second of several own addresses on Cc', () => {
    expect(placeMailbox(['first@example.com', 'second@example.com'], [], [A('second@example.com')])).toBe('cc');
  });
});
