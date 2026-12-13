// A plain Drive folder made with `drive_create_folder` is logged under folder action names, never under the
// Gmail attachment ones the owner would read in the activity feed.

import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../client.js', () => ({
  googleRead: vi.fn(async () => ({ ok: true, data: { files: [] }, error: null, apiEndpoint: 'x' })),
  googleWrite: vi.fn(async () => ({ ok: true, data: { id: 'folder-1', name: 'Reports' }, error: null, apiEndpoint: 'x' })),
}));
vi.mock('../accounts.js', () => ({
  resolveGoogleAccountForTool: vi.fn(() => ({
    account: {
      id: 'acct-agent', kind: 'agent', position: 1, email: 'agent@example.com',
      enabled: true, connected: true, accessToken: null, refreshToken: null,
      tokenExpiresAt: null, grantedScopes: null, enabledServices: null,
      watchEmail: false, sendEmail: true, lastVerifiedAt: null,
    },
  })),
  getPrimaryGoogleAccount: vi.fn(() => null),
}));
vi.mock('../../receipts/store.js', () => ({ writeToolReceipt: vi.fn() }));

import { googleRead, googleWrite } from '../client.js';
import { executeGoogleWriteTool } from '../tools-write.js';

beforeEach(() => {
  vi.mocked(googleRead).mockClear();
  vi.mocked(googleWrite).mockClear();
});

const isFolderAction = (action: unknown): boolean =>
  /folder/.test(String(action)) && !/gmail|attachment/.test(String(action));

describe('drive_create_folder in the activity feed', () => {
  it('the lookup and the create are named as folder steps, not Gmail attachment steps', async () => {
    const out = await executeGoogleWriteTool('drive_create_folder', { name: 'Reports' }, 'agent-1', 'Agent One');
    expect(out).toContain('Folder "Reports" ready');

    const lookup = vi.mocked(googleRead).mock.calls[0];
    expect(isFolderAction(lookup[3]), String(lookup[3])).toBe(true);

    const create = vi.mocked(googleWrite).mock.calls.find((c) => String(c[1]).endsWith('/files?fields=id,name'));
    expect(create, 'the folder create call').toBeDefined();
    expect(isFolderAction(create![5]), String(create![5])).toBe(true);
  });
});
