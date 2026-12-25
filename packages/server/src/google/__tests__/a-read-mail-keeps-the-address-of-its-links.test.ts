// A mail with only a designed version is read with each link's address beside its text, so a forward or a
// "open the confirm link" has the address.
import { describe, it, expect, vi } from 'vitest';

const html = '<p>Your seats.</p><a class="btn" href="https://tickets.example.com/view?a=1&amp;b=2"><b>View tickets</b></a>'
  + '<p>Or write to <a href="mailto:box@example.com">box@example.com</a></p>';
vi.mock('../client.js', () => ({
  googleRead: async () => ({ ok: true, data: { id: 'm1', snippet: '', payload: { mimeType: 'text/html', headers: [], body: { data: Buffer.from(html).toString('base64url') } } } }),
}));
vi.mock('../accounts.js', () => ({
  resolveGoogleAccountForRead: () => ({ account: { id: 'agent', email: 'agent@example.com' }, labelAccount: false }),
}));

const { executeGoogleReadTool } = await import('../tools-read.js');

describe('reading a designed mail', () => {
  it('keeps the address behind a button, and writes a mail address once', async () => {
    const out = await executeGoogleReadTool('gmail_read', { message_id: 'm1' }, 'a1', 'Agent');
    expect(out).toContain('View tickets (https://tickets.example.com/view?a=1&b=2)');
    expect(out).not.toContain('mailto:');
  });
});
