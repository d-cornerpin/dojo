// A next call a Google read prints keeps the user_ prefix and the account named, so it reaches the
// same mailbox or drive and not the agent's own.

import { describe, it, expect, vi } from 'vitest';

const long = Buffer.from('x'.repeat(20_000)).toString('base64');
const googleRead = vi.fn(async (...a: unknown[]) => {
  const u = String(a[0]);
  if (u.includes('format=full')) {
    return { ok: true, data: { id: 'm1', payload: { headers: [], parts: [
      { mimeType: 'text/plain', body: { data: long } },
      { mimeType: 'application/pdf', filename: 'a.pdf', body: { attachmentId: 'att1', size: 10 } },
    ] } } };
  }
  if (u.includes('/messages?')) return { ok: true, data: { messages: [{ id: 'm1' }], nextPageToken: 'p2' } };
  if (u.includes('/messages/')) return { ok: true, data: { id: 'm1', payload: { headers: [] } } };
  return { ok: true, data: { files: [{ id: 'f1', name: 'n', mimeType: 'text/plain', modifiedTime: '2026-01-01T00:00:00Z' }] } };
});
vi.mock('../client.js', () => ({ googleRead: (...a: unknown[]) => googleRead(...a) }));
vi.mock('../accounts.js', () => ({
  resolveGoogleAccountForRead: () => ({ account: { id: 'acct', email: 'second@example.com' }, labelAccount: false }),
}));
vi.mock('../../tools/unified-read.js', () => ({ otherMailboxesCountSection: async () => '' }));

const { executeGoogleReadTool } = await import('../tools-read.js');
const call = (name: string, args: Record<string, unknown>) =>
  executeGoogleReadTool(name, { account: 'second@example.com', ...args }, 'agent-1', 'Agent');

describe('the next call a Google read prints', () => {
  it('continues a long email and downloads its attachment from the same account', async () => {
    const out = await call('user_gmail_read', { message_id: 'm1' });
    expect(out).toContain('To continue: user_gmail_read(message_id="m1", account="second@example.com", offset=12000');
    expect(out).toContain('user_gmail_read_attachment(message_id, attachment_id, account="second@example.com")');
  });

  it('pages and opens search results in the same mailbox', async () => {
    const out = await call('user_gmail_search', { query: 'x' });
    expect(out).toContain('re-call with page_token="p2", account="second@example.com"');
    expect(out).toContain('user_gmail_read(message_id=<id>, account="second@example.com")');
    expect(out).toContain('re-call user_gmail_search with verbose=true');
  });

  it('opens a listed file in the same drive', async () => {
    const out = await call('user_drive_list', {});
    expect(out).toContain('user_drive_read(file_id=<id>, account="second@example.com")');
    expect(out).toContain('re-call user_drive_list');
  });
});
