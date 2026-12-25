// Reconnect is for the mailbox on the card. Signing in with another one, or one that cannot be read, saves nothing, so
// the switches given to the first never serve the second; a disconnected card starts over with a new account's switches.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as w from '../../services/__tests__/mail-world.js';

vi.mock('../../db/connection.js', async () => (await import('../../services/__tests__/mail-world.js')).dbModule());
vi.mock('../../gateway/ws.js', async () => (await import('../../services/__tests__/mail-world.js')).wsModule());
vi.mock('../../microsoft/office-packages.js', () => ({ installOfficePackages: vi.fn() }));

import '../../db/migrations.js';
import * as google from '../auth.js';
import * as googleRows from '../accounts.js';
import * as ms from '../../microsoft/auth.js';
import * as msRows from '../../microsoft/accounts.js';

const signsInAs = (email: string | null): void => {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => (/userinfo|\/me/.test(url)
    ? (email ? new Response(JSON.stringify({ id: `id-${email}`, mail: email, email })) : new Response('', { status: 500 }))
    : new Response(JSON.stringify({ access_token: 'new', refresh_token: 'new', expires_in: 3600 })))));
};
const card = { id: 'user', kind: 'user', position: 1, email: 'a@example.com', connected: true, accessToken: 'old', watchEmail: true, sendEmail: true } as const;

beforeEach(async () => { await w.freshWorld(); });
afterEach(() => { vi.unstubAllGlobals(); });

describe.each([
  ['Google', google.exchangeCodeForTokens, google.disconnectGoogleAccount, () => googleRows.insertGoogleAccount(card), () => googleRows.getGoogleAccount('user')],
  ['Microsoft', ms.exchangeCodeForTokens, ms.disconnectMicrosoftAccount, () => msRows.insertMicrosoftAccount(card), () => msRows.getMicrosoftAccount('user')],
] as const)('%s: a card the agent may send from', (_name, signIn, disconnect, insert, row) => {
  const reconnect = () => signIn('code', 'http://localhost/cb', 'verifier', { kind: 'user', accountId: 'user' });
  beforeEach(() => { insert(); });

  it.each([['b@example.com', 'use Add account'], [null, 'could not read which account']])('reconnected as %s keeps its own sign-in', async (email, words) => {
    signsInAs(email);
    const res = await reconnect();
    expect(res.success).toBe(false);
    expect(res.error).toContain(words);
    expect(row()).toMatchObject({ email: 'a@example.com', accessToken: 'old', sendEmail: true });
  });

  it('reconnected as itself is renewed and keeps its switches', async () => {
    signsInAs('A@example.com');
    expect((await reconnect()).success).toBe(true);
    expect(row()).toMatchObject({ accessToken: 'new', watchEmail: true, sendEmail: true });
  });

  it('disconnected and filled by another mailbox may neither be watched nor sent from', async () => {
    disconnect('user');
    signsInAs('b@example.com');
    expect((await signIn('code', 'http://localhost/cb', 'verifier', { kind: 'user' })).success).toBe(true);
    expect(row()).toMatchObject({ email: 'b@example.com', watchEmail: false, sendEmail: false });
  });
});
