// Reconnecting an account row stores the Graph user id this sign-in read: when /me fails, the earlier person's id
// is cleared rather than kept, so it can never stand for the owner on Teams.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const account = {
  id: 'acct-reconnect',
  kind: 'user' as const,
  position: 1,
  email: 'owner@example.invalid',
  connected: true,
  graphUserId: 'old-person' as string | null,
  tenantId: 'tenant-1' as string | null,
};
const accounts: Record<string, typeof account> = { [account.id]: account };

vi.mock('../accounts.js', () => ({
  MAX_MS_ACCOUNTS_PER_KIND: 3,
  getMicrosoftAccount: vi.fn((id: string) => accounts[id] ?? null),
  listMicrosoftAccounts: vi.fn(() => []),
  countMicrosoftAccounts: vi.fn(() => 1),
  insertMicrosoftAccount: vi.fn(),
  updateMicrosoftAccount: vi.fn((id: string, patch: Record<string, unknown>) => { Object.assign(accounts[id], patch); }),
}));
vi.mock('../office-packages.js', () => ({ installOfficePackages: vi.fn() }));

import { exchangeCodeForTokens } from '../auth.js';

// An unsigned id token stands in: the middle part is the claims, and nothing here verifies it.
const idToken = (claims: { tid: string }): string =>
  ['e30', Buffer.from(JSON.stringify(claims)).toString('base64url'), 'e30'].join('.');

const fetchStub = vi.fn();
const tokenAnswer = {
  ok: true,
  json: async () => ({ access_token: 'fresh-token', expires_in: 3600, id_token: idToken({ tid: 'tenant-1' }) }),
};
const stubMe = (meAnswer: unknown): void => {
  fetchStub.mockImplementation(async (url: string) =>
    url.includes('login.microsoftonline.com') ? tokenAnswer : meAnswer);
};
const reconnect = () => exchangeCodeForTokens('code', 'http://localhost/cb', 'verifier', { kind: 'user', accountId: account.id });

beforeEach(() => {
  account.graphUserId = 'old-person';
  fetchStub.mockReset();
  vi.stubGlobal('fetch', fetchStub);
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('a reconnect stores the person this sign-in read', () => {
  it('forgets the earlier id when /me cannot be read', async () => {
    stubMe({ ok: false, status: 500 });
    const result = await reconnect();
    expect(result.success).toBe(true);
    expect(account.graphUserId).toBeNull();
  });

  it('stores the new id when /me answers', async () => {
    stubMe({ ok: true, json: async () => ({ id: 'new-person' }) });
    await reconnect();
    expect(account.graphUserId).toBe('new-person');
  });
});
