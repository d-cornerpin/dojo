import { describe, it, expect } from 'vitest';
import { ownerMailboxesFrom } from '../owner-mailboxes.js';

describe('ownerMailboxesFrom', () => {
  it('lists one mailbox per provider with the address cleaned', () => {
    expect(
      ownerMailboxesFrom(
        [{ id: 'g1', email: 'Me@Gmail.test ' }],
        [{ id: 'm1', email: 'me@work.test' }],
      ),
    ).toEqual([
      { address: 'me@gmail.test', provider: 'google', accountId: 'g1' },
      { address: 'me@work.test', provider: 'microsoft', accountId: 'm1' },
    ]);
  });

  it('returns [] when neither provider has an account', () => {
    expect(ownerMailboxesFrom([], [])).toEqual([]);
  });

  it('skips rows with no address, e.g. a disconnected first slot', () => {
    expect(
      ownerMailboxesFrom(
        [
          { id: 'g1', email: null },
          { id: 'g2', email: '' },
        ],
        [],
      ),
    ).toEqual([]);
  });

  it('keeps the first of the same address twice', () => {
    expect(
      ownerMailboxesFrom(
        [{ id: 'g1', email: 'me@example.com' }],
        [{ id: 'm1', email: 'ME@example.com' }],
      ),
    ).toEqual([{ address: 'me@example.com', provider: 'google', accountId: 'g1' }]);
  });

  it('keeps input order within a provider', () => {
    expect(
      ownerMailboxesFrom(
        [
          { id: 'g1', email: 'a@example.com' },
          { id: 'g2', email: 'b@example.com' },
        ],
        [],
      ),
    ).toEqual([
      { address: 'a@example.com', provider: 'google', accountId: 'g1' },
      { address: 'b@example.com', provider: 'google', accountId: 'g2' },
    ]);
  });

  it('skips an email that is not an address', () => {
    expect(ownerMailboxesFrom([{ id: 'g1', email: 'not an address' }], [])).toEqual([]);
  });
});
