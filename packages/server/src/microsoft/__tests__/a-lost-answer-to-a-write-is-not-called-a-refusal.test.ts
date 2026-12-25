// A Microsoft write that went out and got no answer may have been done, and says so; one that was refused or
// never reached Microsoft does not.

import { describe, it, expect, vi, afterEach } from 'vitest';

vi.mock('../auth.js', () => ({ getValidAccessTokenForAccount: async () => 'tok' }));
vi.mock('../accounts.js', () => ({
  getMicrosoftAccount: () => null,
  resolveMicrosoftAccountForTool: () => ({ account: { id: 'agent', kind: 'agent', email: 'agent@example.com', connected: true, sendEmail: true } }),
}));
vi.mock('../activity-log.js', () => ({ logMicrosoftActivity: vi.fn() }));
vi.mock('../../services/platform-sends.js', () => ({ graphSendHeaders: () => [], recordPlatformSend: vi.fn() }));

import { executeMicrosoftWriteTool } from '../tools-write.js';

const send = () => executeMicrosoftWriteTool('outlook_send', { to: 'a@example.com', subject: 's', body: 'b' }, 'agent-1', 'Agent One');
afterEach(() => vi.unstubAllGlobals());

describe('an Outlook send without an answer', () => {
  it.each([
    ['a lost answer', async () => { throw new Error('The operation was aborted due to timeout'); }, true],
    ['a 504', async () => new Response('', { status: 504 }), true],
    ['no connection', async () => { throw new TypeError('fetch failed', { cause: { code: 'ENOTFOUND' } }); }, false],
    ['a refusal', async () => new Response('{"error":{"message":"bad address"}}', { status: 400 }), false],
  ])('%s', async (_what, answer, mayHaveGone) => {
    vi.stubGlobal('fetch', vi.fn(answer));
    const out = await send();
    expect(out).toMatch(/^Error sending email/);
    expect(out.includes('Look in Sent Items before you send it again')).toBe(mayHaveGone);
  });
});
