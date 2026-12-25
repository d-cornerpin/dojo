// The people approved for one mailbox are approved for that address: another mailbox that takes over the card starts
// with none, and the same address signed in again has them back.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as w from './mail-world.js';

vi.mock('../../db/connection.js', async () => (await import('./mail-world.js')).dbModule());
vi.mock('../../gateway/ws.js', async () => (await import('./mail-world.js')).wsModule());
vi.mock('../../microsoft/office-packages.js', () => ({ installOfficePackages: vi.fn() }));

import '../../db/migrations.js';
import * as google from '../../google/auth.js';
import * as ms from '../../microsoft/auth.js';
import { getMailSafeSenders } from '../channel-safe-senders.js';

const signsInAs = (email: string): void => {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => (/userinfo|\/me/.test(url)
    ? new Response(JSON.stringify({ id: `id-${email}`, mail: email, email }))
    : new Response(JSON.stringify({ access_token: 'new', refresh_token: 'new', expires_in: 3600 })))));
};

beforeEach(async () => { await w.freshWorld(); });
afterEach(() => { vi.unstubAllGlobals(); });

describe.each([
  ['gmail', google.exchangeCodeForTokens, google.disconnectGoogleAccount],
  ['outlook', ms.exchangeCodeForTokens, ms.disconnectMicrosoftAccount],
] as const)('%s', (service, signIn, disconnect) => {
  it.each([['b@example.com', 0], ['A@example.com', 1]])('after a disconnect, %s signs in and finds %i approved', async (next, count) => {
    await w.addMailbox(service, 'agent', 'a@example.com', 'agent', null);
    w.approve(service, 'agent', 'friend@example.com');
    disconnect('agent');
    signsInAs(next);
    expect((await signIn('code', 'http://localhost/cb', 'verifier', { kind: 'agent' })).success).toBe(true);
    expect(getMailSafeSenders(service, 'agent')).toHaveLength(count);
  });
});
