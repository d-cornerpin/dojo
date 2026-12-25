// The owner's yes of 14 December: download a OneDrive file, edit it on the Mac, upload the copy back.
// `onedrive_download` pulls the bytes of a drive item (here a PDF in a shared library named by
// drive_id) into the agent's uploads folder, and its answer names the saved path and the
// `onedrive_upload` call that puts a changed copy back into the item's own folder and drive.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import path from 'node:path';
import fs from 'node:fs';

vi.mock('../client.js', () => ({
  msGraphRead: vi.fn(), msGraphWrite: vi.fn(), graphFetch: vi.fn(),
  calendarPrefix: () => 'me/',
  drivePrefix: (id?: string) => (id ? `drives/${id}/` : 'me/drive/'),
}));
vi.mock('../auth.js', () => ({
  getValidAccessTokenForAccount: vi.fn(async (id: string): Promise<string | null> => `token-for-${id}`),
}));
vi.mock('../accounts.js', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('../accounts.js');
  return {
    ...actual,
    resolveMicrosoftAccountForTool: () => ({
      account: { id: 'lib-acct', kind: 'user', email: 'owner@example.test', connected: true, sendEmail: true },
    }),
  };
});

import { msGraphRead, graphFetch } from '../client.js';
import { executeMicrosoftWriteTool } from '../tools-write.js';
import { homeDir } from '../../home.js';

const ok = (data: unknown) => ({ ok: true, data, error: undefined, apiEndpoint: 'x' });
const PDF_TEXT = '%PDF-1.4 report bytes';
const AGENT_ID = 'a-onedrive-pdf-test';
const savedTo = path.join(homeDir(), '.dojo', 'uploads', AGENT_ID, 'report.pdf');

beforeEach(() => {
  vi.mocked(msGraphRead).mockReset();
  vi.mocked(graphFetch).mockReset();
  // A file (no folder facet) in a shared library: its name, size and parent folder come from metadata.
  vi.mocked(msGraphRead).mockResolvedValue(ok({
    name: 'report.pdf', size: PDF_TEXT.length, parentReference: { id: 'parent-9' },
  }));
  vi.mocked(graphFetch).mockResolvedValue({
    ok: true, status: 200, arrayBuffer: async () => new TextEncoder().encode(PDF_TEXT).buffer,
  } as never);
  fs.rmSync(savedTo, { force: true });
});
afterEach(() => {
  fs.rmSync(savedTo, { force: true });
});

const download = () =>
  executeMicrosoftWriteTool('onedrive_download', { file_id: 'item-7', drive_id: 'd1' }, AGENT_ID, 'Agent One');

describe('onedrive_download puts a shared library PDF on this Mac', () => {
  it('writes the bytes under the agent uploads folder, and the answer names the path and the way back up', async () => {
    const out = await download();
    expect(fs.readFileSync(savedTo, 'utf8')).toBe(PDF_TEXT);
    expect(out).toContain('report.pdf');
    expect(out).toContain(savedTo);
    expect(out).toContain('onedrive_upload');
    expect(out).toContain('parent-9');
    expect(out).toContain('drive_id="d1"');
  });

  it('asks Microsoft Graph for the content of the item on the drive the caller named', async () => {
    await download();
    const urls = vi.mocked(graphFetch).mock.calls.map(c => String(c[1]));
    expect(urls).toContain('https://graph.microsoft.com/v1.0/drives/d1/items/item-7/content');
  });

  it("the way back up for the owner's file is the owner's own upload, on the account it came from", async () => {
    const out = await executeMicrosoftWriteTool('user_onedrive_download', { file_id: 'item-7' }, AGENT_ID, 'Agent One');
    expect(out).toMatch(/copy back: user_onedrive_upload\(.*folder_id="parent-9", account="owner@example\.test"\)/);
  });
});
