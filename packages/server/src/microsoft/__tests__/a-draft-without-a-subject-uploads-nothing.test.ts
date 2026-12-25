// A new Outlook draft that is missing its subject is turned back before any large attachment is put on OneDrive.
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

const { home, text } = await scratchDojo('draft-first', {});
const { graphFetch, msGraphWrite } = await import('../client.js');

describe('a draft that cannot be made', () => {
  it('leaves nothing on OneDrive', async () => {
    const file = path.join(home, 'video.mov');
    fs.writeFileSync(file, Buffer.alloc(5 * 1024 * 1024, 1));
    expect(await text(MAIN, 'outlook_draft', { to: 'a@example.com', body: 'b', attachments: [file] })).toContain('needs both `to` and `subject`');
    expect(graphFetch).not.toHaveBeenCalled();
    expect(msGraphWrite).not.toHaveBeenCalled();
  });
});
