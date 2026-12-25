// A token refresh still in flight when the owner disconnects the mailbox (Google or Microsoft) writes nothing
// back and hands out no token.
import { describe, it, expect, vi } from 'vitest';

const row = () => ({
  id: 'acct', kind: 'agent', position: 1, email: 'agent@example.com', connected: false,
  accessToken: null as string | null, refreshToken: 'old-refresh' as string | null, tokenExpiresAt: 0, graphUserId: 'u1',
});
const google = row();
const microsoft = row();
vi.mock('../accounts.js', () => ({
  getGoogleAccount: () => ({ ...google }),
  updateGoogleAccount: (_id: string, patch: object) => { Object.assign(google, patch); },
}));
vi.mock('../../microsoft/accounts.js', () => ({
  getMicrosoftAccount: () => ({ ...microsoft }),
  updateMicrosoftAccount: (_id: string, patch: object) => { Object.assign(microsoft, patch); },
}));
vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn() }));

import { attemptGoogleReconnect } from '../auth.js';
import { attemptMicrosoftReconnect } from '../../microsoft/auth.js';

describe('a disconnect during a background refresh', () => {
  for (const [name, account, attempt] of [['Google', google, attemptGoogleReconnect], ['Microsoft', microsoft, attemptMicrosoftReconnect]] as const) {
    it(`stays a disconnect (${name})`, async () => {
      vi.stubGlobal('fetch', async () => {
        Object.assign(account, { refreshToken: null, connected: false });
        return new Response(JSON.stringify({ access_token: 'late-token', expires_in: 3600 }));
      });
      expect(await attempt('acct')).toBe('still-down');
      expect(account).toMatchObject({ connected: false, accessToken: null, refreshToken: null });
    });
  }
});
