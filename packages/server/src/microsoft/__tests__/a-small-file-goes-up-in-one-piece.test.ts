// A small file goes to OneDrive in a single PUT to <path>:/content; no upload session is opened.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

vi.mock('../client.js', () => ({
  msGraphRead: vi.fn(),
  msGraphWrite: vi.fn(),
  calendarPrefix: (id?: string) => (id ? `me/calendars/${id}/` : 'me/'),
  drivePrefix: (id?: string) => (id ? `drives/${id}/` : 'me/drive/'),
  graphFetch: vi.fn(),
}));
vi.mock('../auth.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  getValidAccessTokenForAccount: vi.fn(async () => 'tok'),
}));
vi.mock('../accounts.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  resolveMicrosoftAccountForTool: vi.fn(() => ({
    account: { id: 'agent', kind: 'agent', email: 'agent@example.com', connected: true, sendEmail: true },
  })),
}));

import { graphFetch } from '../client.js';
import { executeMicrosoftWriteTool } from '../tools-write.js';

let file: string;

beforeEach(() => {
  vi.mocked(graphFetch).mockReset();
  file = path.join(os.tmpdir(), `small-upload-${process.pid}-${Date.now()}.bin`);
  fs.writeFileSync(file, Buffer.alloc(10, 7));
});
afterEach(() => { fs.rmSync(file, { force: true }); });

describe('OneDrive small upload', () => {
  it('onedrive_upload puts a small file in one PUT and reports it', async () => {
    vi.mocked(graphFetch).mockImplementation((async () => {
      return { ok: true, status: 201, json: async () => ({ id: 'i1', name: 'note.bin', webUrl: 'https://example/note' }), text: async () => '' };
    }) as never);
    const out = await executeMicrosoftWriteTool('onedrive_upload', { file_path: file, name: 'note.bin', drive_id: 'd1' }, 'agent-1', 'Agent One');
    expect(vi.mocked(graphFetch)).toHaveBeenCalledTimes(1);
    const [agentId, url, init] = vi.mocked(graphFetch).mock.calls[0] as unknown as [string, string, { method?: string }];
    expect(agentId).toBe('agent-1');
    expect(init.method).toBe('PUT');
    expect(url).toContain('drives/d1/root:/');
    expect(url.endsWith(':/content')).toBe(true);
    expect(out).toContain('File uploaded to OneDrive');
    expect(out).not.toMatch(/^Error/);
  });
});
