// A refresh fills in the Graph user id and tenant of its account: the tenant from the id token's tid, the
// user id from a Graph /me read. The user id stays once known; the tenant follows each refresh that names one.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const account = {
  id: 'acct-identity',
  kind: 'agent' as const,
  position: 1,
  email: 'agent@example.invalid',
  connected: true,
  accessToken: 'expired-access-token',
  refreshToken: 'fake-refresh',
  tokenExpiresAt: Date.now() - 10_000,
  graphUserId: null as string | null,
  tenantId: null as string | null,
};
const accounts: Record<string, typeof account> = { [account.id]: account };

vi.mock('../accounts.js', () => ({
  getMicrosoftAccount: vi.fn((id: string) => accounts[id] ?? null),
  updateMicrosoftAccount: vi.fn((id: string, patch: Record<string, unknown>) => { Object.assign(accounts[id], patch); }),
}));

import { getValidAccessTokenForAccount } from '../auth.js';

// An unsigned id token stands in: the middle part is the claims, and nothing here verifies it.
const idToken = (claims: { tid: string }): string =>
  ['e30', Buffer.from(JSON.stringify(claims)).toString('base64url'), 'e30'].join('.');

const fetchStub = vi.fn();

// The stub answers by address: the token endpoint gets the token answer, Graph's /me gets the me answer.
const stubByAddress = (tokenAnswer: unknown, meAnswer: unknown): void => {
  fetchStub.mockImplementation(async (url: string) =>
    url.includes('login.microsoftonline.com') ? tokenAnswer : meAnswer);
};

beforeEach(() => {
  account.accessToken = 'expired-access-token';
  account.tokenExpiresAt = Date.now() - 10_000;
  account.graphUserId = null;
  account.tenantId = null;
  fetchStub.mockReset();
  vi.stubGlobal('fetch', fetchStub);
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('a microsoft account keeps the graph user id and tenant its sign-in names', () => {
  it('fills the pair from a refresh whose id token names the tenant and whose /me names the user', async () => {
    stubByAddress(
      { ok: true, json: async () => ({ access_token: 'fresh-token', expires_in: 3600, id_token: idToken({ tid: 'tenant-1' }) }) },
      { ok: true, json: async () => ({ id: 'user-1', mail: 'owner@example.invalid' }) },
    );
    await getValidAccessTokenForAccount(account.id);
    expect(account.graphUserId).toBe('user-1');
    expect(account.tenantId).toBe('tenant-1');
  });

  it('makes no /me call when the account already holds the pair', async () => {
    account.graphUserId = 'user-1';
    account.tenantId = 'tenant-1';
    stubByAddress(
      { ok: true, json: async () => ({ access_token: 'fresh-token', expires_in: 3600 }) },
      { ok: true, json: async () => ({ id: 'user-1' }) },
    );
    await getValidAccessTokenForAccount(account.id);
    expect(account.graphUserId).toBe('user-1');
    expect(account.tenantId).toBe('tenant-1');
    expect(fetchStub).toHaveBeenCalledTimes(1);
  });

  it('still returns the fresh token when /me answers not ok, leaving the id empty', async () => {
    stubByAddress(
      { ok: true, json: async () => ({ access_token: 'fresh-token', expires_in: 3600, id_token: idToken({ tid: 'tenant-1' }) }) },
      { ok: false },
    );
    const token = await getValidAccessTokenForAccount(account.id);
    expect(token).toBe('fresh-token');
    expect(account.graphUserId).toBeNull();
  });
});
