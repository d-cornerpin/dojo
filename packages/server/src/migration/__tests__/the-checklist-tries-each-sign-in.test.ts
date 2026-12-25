// After a move an account is called working only when its sign-in was tried: a token that has not run out proves
// nothing, and a try that got no answer is neither working nor signed out.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as w from '../../services/__tests__/mail-world.js';

vi.mock('../../db/connection.js', async () => (await import('../../services/__tests__/mail-world.js')).dbModule());
vi.mock('../../gateway/ws.js', async () => (await import('../../services/__tests__/mail-world.js')).wsModule());

import { runPostMigrationChecks } from '../checks.js';
import * as google from '../../google/accounts.js';
import * as ms from '../../microsoft/accounts.js';
import { CONTENTS } from './a-box-after-an-import.js';

const stored = { id: 'agent', kind: 'agent', email: 'agent@example.com', connected: true, accessToken: 'unexpired', refreshToken: 'r', tokenExpiresAt: Date.now() + 3_600_000 } as const;

beforeEach(async () => { await w.freshWorld(); google.insertGoogleAccount(stored); ms.insertMicrosoftAccount(stored); });
afterEach(() => { vi.unstubAllGlobals(); });

describe.each(['google', 'microsoft'])('a %s account after a move', (provider) => {
  it.each([
    ['a revoked sign-in', async () => new Response('{"error":"invalid_grant"}', { status: 400 }), 'action_needed', /^Reconnect /],
    ['no answer', async () => { throw new TypeError('fetch failed'); }, 'action_needed', /could not be tried/],
    ['a fresh token', async () => new Response('{"access_token":"new","expires_in":3600}'), 'ok', / connected: /],
  ])('%s', async (_what, answer, status, label) => {
    vi.stubGlobal('fetch', vi.fn(answer));
    const checks = await runPostMigrationChecks({ contents: CONTENTS as never });
    expect(checks.find((c) => c.id === `${provider}-account-agent`)).toMatchObject({ status, label: expect.stringMatching(label) });
  });
});
