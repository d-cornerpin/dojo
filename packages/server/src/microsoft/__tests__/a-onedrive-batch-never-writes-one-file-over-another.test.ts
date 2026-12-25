// Two files of one name land in one place in OneDrive, so a batch that holds them uploads nothing and names them.
import { describe, it, expect, vi, afterEach } from 'vitest';

vi.mock('../auth.js', () => ({ getValidAccessTokenForAccount: async () => 'tok' }));
vi.mock('../accounts.js', () => ({
  getMicrosoftAccount: () => null,
  resolveMicrosoftAccountForTool: () => ({ account: { id: 'agent', kind: 'agent', email: 'agent@example.com', connected: true, sendEmail: true } }),
}));
vi.mock('../activity-log.js', () => ({ logMicrosoftActivity: vi.fn() }));

import { executeMicrosoftWriteTool } from '../tools-write.js';

afterEach(() => vi.unstubAllGlobals());

describe('a OneDrive batch upload', () => {
  it('refuses two paths that share a file name, whatever the capitals, before any upload', async () => {
    const calls = vi.fn();
    vi.stubGlobal('fetch', calls);
    const out = await executeMicrosoftWriteTool('onedrive_upload_batch', { file_paths: ['/a/scan.pdf', '/b/Scan.PDF', '/b/other.pdf'] }, 'agent-1', 'Agent One');
    expect(out).toMatch(/^Error: /);
    expect(out).toContain('/a/scan.pdf, /b/Scan.PDF');
    expect(out).not.toContain('other.pdf');
    expect(calls).not.toHaveBeenCalled();
  });
});
