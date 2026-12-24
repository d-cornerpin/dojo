// A new Teams chat binds each member by address, including one with an apostrophe in it.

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

beforeEach(() => vi.mocked(msGraphWrite).mockClear());

describe('teams_create_chat', () => {
  it('doubles the apostrophe inside the quoted address', async () => {
    await executeMicrosoftWriteTool('teams_create_chat', { members: ["o'neil@example.com"] }, 'agent-1', 'Agent One');
    const body = vi.mocked(msGraphWrite).mock.calls[0][2] as { members: Array<Record<string, string>> };
    expect(decodeURIComponent(body.members[1]['user@odata.bind'])).toBe("https://graph.microsoft.com/v1.0/users('o''neil@example.com')");
  });
});
