// A file too large for an Outlook mail goes to OneDrive beside any file of the same name, so a link mailed
// earlier keeps its own file; the mail shows the file's own name.

import { describe, it, expect, vi } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { scratchDojo, MAIN } from '../../agent/tools/__tests__/scratch-dojo.js';

vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../client.js', () => ({
  msGraphRead: vi.fn(),
  msGraphWrite: vi.fn(async () => ({ ok: true, data: { id: 'draft' } })),
  calendarPrefix: () => 'me/',
  drivePrefix: () => 'me/drive/',
  graphFetch: vi.fn(),
}));
vi.mock('../auth.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  getValidAccessTokenForAccount: vi.fn(async () => 'tok'),
}));
vi.mock('../accounts.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  resolveMicrosoftAccountForTool: vi.fn(() => ({ account: { id: 'agent', kind: 'agent', email: 'agent@example.com', connected: true, sendEmail: true } })),
}));

const { home, text } = await scratchDojo('mail-file', {});
const { graphFetch, msGraphWrite } = await import('../client.js');

const MB = 1024 * 1024;

describe('a large file mailed from Outlook', () => {
  it.each([['in one piece', 3.5 * MB], ['in pieces', 5 * MB]])('sent %s, it asks OneDrive for a free name', async (_how, size) => {
    const file = path.join(home, 'invoice.pdf');
    fs.writeFileSync(file, Buffer.alloc(size, 1));
    const asked: string[] = [];
    vi.mocked(graphFetch).mockImplementation((async (_a: unknown, url: string, init?: RequestInit) => {
      if (url.includes('invoice.pdf')) asked.push(`${url} ${typeof init?.body === 'string' ? init.body : ''}`);
      const data = url.includes('createLink') ? { link: { webUrl: 'https://example.com/link' } }
        : url.includes('$filter') ? { value: [] }
          : { id: 'i1', name: 'invoice 1.pdf', uploadUrl: 'https://upload.example/s1' };
      return new Response(JSON.stringify(data), { status: 201 });
    }) as never);

    expect(await text(MAIN, 'outlook_draft', { to: 'a@example.com', subject: 's', body: 'b', attachments: [file] })).toContain('Draft saved');
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatch(/conflictBehavior(=|":")rename/);
    const mail = JSON.stringify(vi.mocked(msGraphWrite).mock.lastCall![2]);
    expect(mail).toContain('invoice.pdf (');
    expect(mail).not.toContain('invoice 1.pdf');
  });
});
