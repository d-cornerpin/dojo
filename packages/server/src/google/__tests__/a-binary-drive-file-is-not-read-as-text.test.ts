// drive_read answers a file that is not text with what it is, and never hands over its bytes.

import { describe, it, expect, vi } from 'vitest';

const googleRead = vi.fn(async (...a: unknown[]) => {
  const u = String(a[0]);
  if (u.includes('/export?')) return { ok: false, error: 'not exportable' };
  if (u.includes('alt=media')) return { ok: true, data: 'PK\u0003\u0004 raw bytes' };
  return { ok: true, data: { id: 'f1', name: 'report.pdf', mimeType: 'application/pdf', size: '4096' } };
});
vi.mock('../client.js', () => ({ googleRead: (...a: unknown[]) => googleRead(...a) }));
vi.mock('../accounts.js', () => ({
  resolveGoogleAccountForRead: () => ({ account: { id: 'acct', email: 'agent@example.com' }, labelAccount: false }),
}));

const { executeGoogleReadTool } = await import('../tools-read.js');
const { isTextMime } = await import('../../tools/text-mime.js');

describe('drive_read on a binary file', () => {
  it('names the file, type and size and says it reads text only', async () => {
    const out = await executeGoogleReadTool('drive_read', { file_id: 'f1' }, 'agent-1', 'Agent');
    expect(out).toContain('report.pdf');
    expect(out).toContain('Type: application/pdf');
    expect(out).toContain('Size: 4KB');
    expect(out).toContain('reads text only');
    expect(out).not.toContain('raw bytes');
  });
});

describe('which types are read as text', () => {
  it('takes the text formats under any top type and leaves an Office file alone', () => {
    for (const type of ['text/yaml', 'application/yaml', 'application/x-yaml', 'application/toml', 'application/javascript',
      'application/x-ndjson', 'application/jsonl', 'application/csv', 'application/ld+json', 'image/svg+xml', 'application/json; charset=utf-8']) {
      expect(isTextMime(type), type).toBe(true);
    }
    expect(isTextMime('application/vnd.openxmlformats-officedocument.wordprocessingml.document')).toBe(false);
    expect(isTextMime('application/pdf')).toBe(false);
  });
});
