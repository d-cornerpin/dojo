// gmail_inbox: the unread tag follows the id, and the count is of the mails listed, not of the inbox.

import { describe, it, expect, vi } from 'vitest';

vi.mock('../client.js', () => ({
  googleRead: async (url: string) => url.includes('/messages?')
    ? { ok: true, data: { messages: [{ id: 'm1' }] } }
    : { ok: true, data: { id: 'm1', labelIds: ['UNREAD'], payload: { headers: [] } } },
}));
vi.mock('../accounts.js', () => ({
  resolveGoogleAccountForRead: () => ({ account: { id: 'acct', email: 'agent@example.com' }, labelAccount: false }),
}));

const { executeGoogleReadTool } = await import('../tools-read.js');

describe('gmail_inbox list', () => {
  it('writes the id before the unread tag and counts what is listed', async () => {
    const out = await executeGoogleReadTool('gmail_inbox', {}, 'agent-1', 'Agent');
    expect(out).toContain('Inbox (1 listed)');
    expect(out).toContain('ID: m1 [UNREAD] |');
  });
});
