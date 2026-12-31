// The mail inside an Outlook folder can be listed, not only the inbox.

import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../client.js', () => ({
  msGraphRead: vi.fn(),
  msGraphWrite: vi.fn(),
  calendarPrefix: (id?: string) => (id ? `me/calendars/${id}/` : 'me/'),
  drivePrefix: () => 'me/drive/',
  graphFetch: vi.fn(),
}));
// The slot is the account the call names, of the kind the tool's name selects.
vi.mock('../accounts.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  resolveMicrosoftAccountForRead: (kind: string, account?: string) => ({ account: { id: `${kind}:${account ?? 'first'}`, email: account }, labelAccount: false }),
}));

import { msGraphRead } from '../client.js';
import { executeMicrosoftReadTool } from '../tools-read.js';

const run = (name: string, args: Record<string, unknown>) => executeMicrosoftReadTool(name, args, 'agent-1', 'Agent One');
const asked = () => vi.mocked(msGraphRead).mock.calls.map(c => String(c[0]));
const account = () => vi.mocked(msGraphRead).mock.calls.map(c => c[5]);
beforeEach(() => { vi.mocked(msGraphRead).mockReset(); });

const mail = { id: 'm1', from: { emailAddress: { name: 'Sam', address: 'sam@example.com' } }, subject: 'Invoice 7', receivedDateTime: '2030-01-02T09:00:00Z', bodyPreview: '', isRead: true };

describe('outlook_inbox', () => {
  it('lists the folder it is given, on the account it is given', async () => {
    vi.mocked(msGraphRead).mockResolvedValue({ ok: true, data: { value: [mail] } } as never);
    const out = await run('user_outlook_inbox', { folder_id: 'f/1', account: 'two@example.com' });
    expect(asked()[0]).toContain('me/mailFolders/f%2F1/messages?');
    expect(account()).toEqual(['user:two@example.com']);
    expect(out).toContain('Folder (1 listed)');
    expect(out).toContain('Invoice 7');
  });

  it('without a folder lists the inbox', async () => {
    vi.mocked(msGraphRead).mockResolvedValue({ ok: true, data: { value: [] } } as never);
    expect(await run('outlook_inbox', {})).toBe('The inbox is empty.');
    expect(asked()[0]).toContain('me/mailFolders/inbox/messages?');
  });
});
