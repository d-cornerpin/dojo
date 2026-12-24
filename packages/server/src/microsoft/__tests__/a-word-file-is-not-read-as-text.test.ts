// An Office type spells "openxmlformats": reading it as XML handed the agent a zip's bytes.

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

import { msGraphRead, graphFetch } from '../client.js';
import { executeMicrosoftReadTool } from '../tools-read.js';

const answer = (data: unknown) => vi.mocked(msGraphRead).mockResolvedValue({ ok: true, data } as never);
const run = (name: string, args: Record<string, unknown> = {}) => executeMicrosoftReadTool(name, args, 'agent-1', 'Agent One');
beforeEach(() => vi.mocked(msGraphRead).mockReset());

describe('onedrive_read on a Word file', () => {
  it('says it is binary and downloads nothing', async () => {
    answer({ id: 'f1', name: 'report.docx', file: { mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' } });
    expect(await run('onedrive_read', { file_id: 'f1' })).toContain('(Binary file');
    expect(graphFetch).not.toHaveBeenCalled();
  });
});
