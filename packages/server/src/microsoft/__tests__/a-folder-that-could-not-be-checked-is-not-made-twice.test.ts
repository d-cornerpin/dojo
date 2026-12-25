// When the Drive or OneDrive folder lookup fails, no folder is made: "could not look" is not "there is none".
import { describe, it, expect, vi } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { scratchDojo, MAIN } from '../../agent/tools/__tests__/scratch-dojo.js';

vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../client.js', () => ({ msGraphRead: vi.fn(), msGraphWrite: vi.fn(), calendarPrefix: () => 'me/', drivePrefix: () => 'me/drive/', graphFetch: vi.fn() }));
vi.mock('../auth.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), getValidAccessTokenForAccount: vi.fn(async () => 'tok') }));
vi.mock('../accounts.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  resolveMicrosoftAccountForTool: vi.fn(() => ({ account: { id: 'agent', kind: 'agent', email: 'agent@example.com', connected: true, sendEmail: true } })),
}));
const googleWrite = vi.fn();
vi.mock('../../google/client.js', () => ({ googleRead: vi.fn(async () => ({ ok: false, error: 'backend error' })), googleWrite: (...a: unknown[]) => googleWrite(...a) }));
vi.mock('../../google/accounts.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  resolveGoogleAccountForTool: () => ({ account: { id: 'agent', kind: 'agent', email: 'agent@example.com', connected: true, enabledServices: null } }),
}));

const { home, text } = await scratchDojo('folder-lookup', {});
const { graphFetch } = await import('../client.js');
const { executeGoogleWriteTool } = await import('../../google/tools-write.js');

describe('a failed folder lookup', () => {
  it('OneDrive: makes no folder and uploads nothing', async () => {
    vi.mocked(graphFetch).mockImplementation(async () => new Response('', { status: 500 }));
    const file = path.join(home, 'video.mov');
    fs.writeFileSync(file, Buffer.alloc(5 * 1024 * 1024, 1));
    const out = await text(MAIN, 'outlook_draft', { to: 'a@example.com', subject: 's', body: 'b', attachments: [file] });
    expect(out).toContain('could not check whether the folder already exists');
    expect(vi.mocked(graphFetch)).toHaveBeenCalledTimes(1);
  });

  it('Drive: makes no folder and says why', async () => {
    const out = await executeGoogleWriteTool('drive_create_folder', { name: 'Reports' }, 'a1', 'A Worker');
    expect(out).toContain('could not check whether the folder already exists');
    expect(googleWrite).not.toHaveBeenCalled();
  });
});
