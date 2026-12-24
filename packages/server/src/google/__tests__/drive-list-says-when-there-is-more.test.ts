// drive_list reads one page and says so: it prints the next page's token and takes it back.

import { describe, it, expect, vi } from 'vitest';

const urls: string[] = [];
const googleRead = vi.fn(async (...a: unknown[]) => {
  const u = String(a[0]);
  urls.push(u);
  return u.includes('pageToken=p2')
    ? { ok: true, data: { files: [] } }
    : { ok: true, data: { files: [{ id: 'f1', name: 'n', mimeType: 'text/plain', modifiedTime: '2026-01-01T00:00:00Z' }], nextPageToken: 'p2' } };
});
vi.mock('../client.js', () => ({ googleRead: (...a: unknown[]) => googleRead(...a) }));
vi.mock('../accounts.js', () => ({
  resolveGoogleAccountForRead: () => ({ account: { id: 'acct', email: 'agent@example.com' }, labelAccount: false }),
}));

const { executeGoogleReadTool } = await import('../tools-read.js');

describe('drive_list with more matches than one page', () => {
  it('prints the next page token and reads that page when given it', async () => {
    const first = await executeGoogleReadTool('drive_list', {}, 'agent-1', 'Agent');
    expect(first).toContain('next_page_token: p2');
    expect(new URL(urls[0]).searchParams.get('fields')).toContain('nextPageToken');

    const second = await executeGoogleReadTool('drive_list', { page_token: 'p2' }, 'agent-1', 'Agent');
    expect(new URL(urls[1]).searchParams.get('pageToken')).toBe('p2');
    expect(second).not.toContain('next_page_token');
  });
});
