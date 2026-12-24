// Mail header names have no fixed case: gmail_read and gmail_search find From and Cc however written.

import { describe, it, expect, vi } from 'vitest';

const headers = [
  { name: 'FROM', value: 'Cousin <cousin@example.com>' },
  { name: 'subject', value: 'Plan' },
  { name: 'CC', value: 'lodger@example.com' },
];
vi.mock('../client.js', () => ({
  googleRead: async (url: string) => url.includes('/messages?')
    ? { ok: true, data: { messages: [{ id: 'm1' }] } }
    : { ok: true, data: { id: 'm1', payload: { headers } } },
}));
vi.mock('../accounts.js', () => ({
  resolveGoogleAccountForRead: () => ({ account: { id: 'acct', email: 'agent@example.com' }, labelAccount: false }),
}));
vi.mock('../../tools/unified-read.js', () => ({ otherMailboxesCountSection: async () => '' }));

const { executeGoogleReadTool } = await import('../tools-read.js');

describe('a header written in another case', () => {
  it.each(['gmail_read', 'gmail_search', 'gmail_inbox'])('is read by %s', async (tool) => {
    const out = await executeGoogleReadTool(tool, { message_id: 'm1', query: 'x' }, 'agent-1', 'Agent');
    expect(out).toContain('cousin@example.com');
    expect(out).toContain('Plan');
    if (tool === 'gmail_read') expect(out).toContain('Cc: lodger@example.com');
  });
});
