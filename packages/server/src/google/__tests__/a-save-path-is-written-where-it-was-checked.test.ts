// A Gmail attachment download writes where the permission check looked: "~" is the home folder, an empty
// save path means the default uploads folder, and an absolute path is used as given.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { writeFileSync } from 'node:fs';
import path from 'node:path';

vi.mock('../client.js', () => ({
  googleRead: vi.fn(),
  googleWrite: vi.fn(async () => ({ ok: true, data: null, error: null, apiEndpoint: 'x' })),
}));
vi.mock('../accounts.js', () => ({
  resolveGoogleAccountForTool: vi.fn(() => ({
    account: {
      id: 'agent', kind: 'agent', position: 1, email: 'agent@example.com',
      enabled: true, connected: true, accessToken: null, refreshToken: null,
      tokenExpiresAt: null, grantedScopes: null, enabledServices: null,
      watchEmail: false, sendEmail: true, lastVerifiedAt: null,
    },
  })),
}));
vi.mock('../../receipts/store.js', () => ({ writeToolReceipt: vi.fn() }));
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return { ...actual, writeFileSync: vi.fn(), mkdirSync: vi.fn() };
});

import { googleRead } from '../client.js';
import { executeGoogleWriteTool } from '../tools-write.js';
import { homeDir } from '../../home.js';

async function savedAt(savePath: string): Promise<string> {
  await executeGoogleWriteTool('gmail_read_attachment', { message_id: 'm1', attachment_id: 'a1', save_path: savePath }, 'agent-1', 'Agent One');
  expect(writeFileSync).toHaveBeenCalledTimes(1);
  return vi.mocked(writeFileSync).mock.calls[0][0] as string;
}

describe('a save path is written where it was checked', () => {
  beforeEach(() => {
    vi.mocked(googleRead).mockReset();
    vi.mocked(googleRead).mockResolvedValue({
      ok: true,
      data: { data: Buffer.from('hi').toString('base64url') },
      apiEndpoint: 'https://gmail.googleapis.com/gmail/v1/users/me/attachments',
    });
    vi.mocked(writeFileSync).mockClear();
  });

  it('"~/Downloads/report.pdf" is written in the home folder', async () => {
    expect(await savedAt('~/Downloads/report.pdf')).toBe(path.join(homeDir(), 'Downloads', 'report.pdf'));
  });

  it('an empty save path uses the default uploads folder', async () => {
    expect(await savedAt('')).toBe(path.join(homeDir(), '.dojo', 'uploads', 'agent-1', 'attachment-a1.bin'));
  });

  it('an absolute save path is used as given', async () => {
    const abs = path.join(homeDir(), 'abs', 'r.pdf');
    expect(await savedAt(abs)).toBe(abs);
  });
});
