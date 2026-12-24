// Sharing with a named address adds that person by invitation, and never opens a file to anyone with the link instead.

import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../client.js', () => ({
  msGraphRead: vi.fn(async () => ({ ok: true, data: { id: 'me-1' }, error: null })),
  msGraphWrite: vi.fn(async () => ({ ok: true, data: { id: 'x1' }, error: null })),
  calendarPrefix: (id?: string) => (id ? `me/calendars/${id}/` : 'me/'),
  drivePrefix: () => 'me/drive/',
  graphFetch: vi.fn(),
}));
vi.mock('../accounts.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  resolveMicrosoftAccountForTool: vi.fn(() => ({
    account: { id: 'agent', kind: 'agent', email: 'agent@example.com', connected: true, sendEmail: true },
  })),
}));

import { msGraphWrite } from '../client.js';
import { executeMicrosoftWriteTool } from '../tools-write.js';
import { sendsAs } from '../../agent/tools/sends-as.js';

const share = (args: Record<string, unknown>) => executeMicrosoftWriteTool('onedrive_share', { file_id: 'f1', ...args }, 'agent-1', 'Agent One');
beforeEach(() => vi.mocked(msGraphWrite).mockClear());

describe('onedrive_share', () => {
  it.each([{}, { type: 'link' }, { type: 'invite' }])('with an address %j invites that person, and counts as a send', async (type) => {
    const out = await share({ email: 'friend@example.com', ...type });
    expect(out).toContain('File shared with friend@example.com');
    expect(vi.mocked(msGraphWrite).mock.calls[0][1]).toBe('me/drive/items/f1/invite');
    expect(vi.mocked(msGraphWrite).mock.calls[0][2]).toMatchObject({ recipients: [{ email: 'friend@example.com' }], sendInvitation: true });
    expect(sendsAs('onedrive_share', { file_id: 'f1', email: 'friend@example.com', ...type })).toBe('file invitation');
  });

  it('an invite with no address is refused before anything is asked of Microsoft', async () => {
    expect(await share({ type: 'invite' })).toBe('Error: type invite needs an email.');
    expect(msGraphWrite).not.toHaveBeenCalled();
  });
});
