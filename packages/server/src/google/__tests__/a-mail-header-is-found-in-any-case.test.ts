// Mail header names have no fixed case: the reads and the forward find From, Subject and Cc however written.

import { describe, it, expect, vi } from 'vitest';

const headers = [
  { name: 'FROM', value: 'Cousin <cousin@example.com>' },
  { name: 'subject', value: 'Plan' },
  { name: 'CC', value: 'lodger@example.com' },
];
const googleWrite = vi.fn(async (..._a: unknown[]) => ({ ok: true, data: { id: 'sent1' } }));
vi.mock('../client.js', () => ({
  googleWrite: (...a: unknown[]) => googleWrite(...a),
  googleRead: async (url: string) => url.includes('/messages?')
    ? { ok: true, data: { messages: [{ id: 'm1' }] } }
    : { ok: true, data: { id: 'm1', payload: { headers } } },
}));
vi.mock('../accounts.js', () => ({
  resolveGoogleAccountForRead: () => ({ account: { id: 'acct', email: 'agent@example.com' }, labelAccount: false }),
  resolveGoogleAccountForTool: () => ({ account: { id: 'acct', email: 'agent@example.com', sendEmail: true } }),
}));
vi.mock('../../receipts/store.js', () => ({ writeToolReceipt: vi.fn() }));
vi.mock('../../services/platform-sends.js', () => ({ platformSendHeaderLines: () => [] }));
vi.mock('../../tools/unified-read.js', () => ({ otherMailboxesCountSection: async () => '' }));

const { executeGoogleReadTool } = await import('../tools-read.js');
const { executeGoogleWriteTool } = await import('../tools-write.js');

describe('a header written in another case', () => {
  it.each(['gmail_read', 'gmail_search', 'gmail_inbox'])('is read by %s', async (tool) => {
    const out = await executeGoogleReadTool(tool, { message_id: 'm1', query: 'x' }, 'agent-1', 'Agent');
    expect(out).toContain('cousin@example.com');
    expect(out).toContain('Plan');
    if (tool === 'gmail_read') expect(out).toContain('Cc: lodger@example.com');
  });

  it('is carried into a forward', async () => {
    await executeGoogleWriteTool('gmail_forward', { message_id: 'm1', to: 'friend@example.com' }, 'agent-1', 'Agent');
    const raw = Buffer.from((googleWrite.mock.calls[0][2] as { raw: string }).raw, 'base64url').toString('utf8');
    expect(raw).toContain('Fwd: Plan');
    expect(raw).toContain('cousin@example.com');
  });
});
