// A Gmail send that went out and got no answer may have been done, and says so; one that was refused or
// never reached Google does not.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as w from '../../services/__tests__/mail-world.js';

vi.mock('../../db/connection.js', async () => (await import('../../services/__tests__/mail-world.js')).dbModule());
vi.mock('../../gateway/ws.js', async () => (await import('../../services/__tests__/mail-world.js')).wsModule());
vi.mock('../auth.js', () => ({ getValidAccessTokenForAccount: async () => 'tok' }));

import { executeGoogleWriteTool } from '../tools-write.js';
import { googleRead } from '../client.js';

beforeEach(async () => { await w.freshWorld(); await w.addMailbox('gmail', 'agent', 'agent@example.com', 'agent'); w.world.db!.exec('UPDATE google_accounts SET send_email = 1'); });
afterEach(() => vi.unstubAllGlobals());

const original = { threadId: 't1', payload: { headers: [{ name: 'From', value: 'a@example.com' }, { name: 'Subject', value: 'hi' }, { name: 'Message-ID', value: '<o@example.com>' }] } };

describe.each([
  ['gmail_send', { to: 'a@example.com', subject: 's', body: 'b' }],
  ['gmail_reply', { message_id: 'm1', body: 'b' }],
  ['gmail_forward', { message_id: 'm1', to: 'a@example.com' }],
])('%s without an answer', (tool, args) => {
  it.each([
    ['a lost answer', async () => { throw new Error('The operation was aborted due to timeout'); }, true],
    ['a 502', async () => new Response('', { status: 502 }), true],
    ['a 504', async () => new Response('', { status: 504 }), true],
    ['no connection', async () => { throw new TypeError('fetch failed', { cause: { code: 'ENOTFOUND' } }); }, false],
    ['a refusal', async () => new Response('{"error":{"message":"bad address"}}', { status: 400 }), false],
  ])('%s', async (_what, answer, mayHaveGone) => {
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => (init?.method === 'POST'
      ? answer()
      : new Response(JSON.stringify(original), { headers: { 'content-type': 'application/json' } }))));
    const out = await executeGoogleWriteTool(tool, args, 'primary', 'Primary');
    expect(out).toMatch(/^Error (sending|replying to|forwarding) email/);
    expect(out.includes('Look in Sent before you send it again')).toBe(mayHaveGone);
  });
});

describe('a read Google takes as a POST', () => {
  it('that gets no answer is only a failure: nothing may have gone through', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('The operation was aborted due to timeout'); }));
    const out = await googleRead('https://www.googleapis.com/calendar/v3/freeBusy', 'primary', 'Primary', 'freebusy', {}, 'agent', {});
    expect(out.error).toBe('The operation was aborted due to timeout');
  });
});
