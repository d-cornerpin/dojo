// Setting one connected account's level changes that account only: its neighbours and any account connected
// later keep the kind's default.
import { describe, it, expect } from 'vitest';
import { MOST_RESTRICTIVE_GRANTS } from '@dojo/shared';
import { accountLevel, setAccountLevel, type AccountRow } from '../lib/access-edits';

const account = (id: string): AccountRow => ({ id, kind: 'user', email: `${id}@example.com`, connected: true });

describe('one account switched on', () => {
  it('leaves its neighbour and a later account off', () => {
    const next = setAccountLevel(MOST_RESTRICTIVE_GRANTS, 'google', account('one'), 'read');
    expect(['one', 'two', 'later'].map((id) => accountLevel(next, 'google', account(id)))).toEqual(['read', 'none', 'none']);
    expect(next.integrations.google.user).toBe('none');
  });
});
