// The call a read prints next must name the same tool variant, drive and account, or it reaches another item.

import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../client.js', () => ({
  msGraphRead: vi.fn(),
  calendarPrefix: () => 'me/',
  drivePrefix: (id?: string) => (id ? `drives/${id}/` : 'me/drive/'),
  graphFetch: vi.fn(),
}));
vi.mock('../accounts.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  resolveMicrosoftAccountForRead: vi.fn(() => ({ account: { id: 'a', kind: 'agent', email: 'agent@example.com', connected: true }, labelAccount: false })),
}));

import { msGraphRead } from '../client.js';
import { executeMicrosoftReadTool } from '../tools-read.js';

const answer = (data: unknown) => vi.mocked(msGraphRead).mockResolvedValue({ ok: true, data } as never);
const run = (name: string, args: Record<string, unknown> = {}) => executeMicrosoftReadTool(name, args, 'agent-1', 'Agent One');
beforeEach(() => vi.mocked(msGraphRead).mockReset());

describe("a next-call line from a user_ read", () => {
  const account = 'owner@example.com';

  it('keeps the variant, drive and account for a file', async () => {
    answer({ id: 'f1', name: 'scan.bin', file: { mimeType: 'application/octet-stream' } });
    expect(await run('user_onedrive_read', { file_id: 'f1', drive_id: 'd9', account }))
      .toContain(`user_onedrive_download(file_id="f1", drive_id="d9", account="${account}")`);
  });

  it('keeps the variant and account for a long mail', async () => {
    answer({ id: 'm1', receivedDateTime: '2030-01-01T00:00:00Z', body: { contentType: 'text', content: 'x'.repeat(13_000) } });
    expect(await run('user_outlook_read', { message_id: 'm1', account }))
      .toContain(`user_outlook_read(message_id="m1", account="${account}", offset=12000, limit=12000)`);
  });
});
