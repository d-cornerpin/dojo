// A channel is read as its posts, each followed by the replies under it.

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

const said = (name: string, content: string, minute: string) => ({ id: content, from: { user: { displayName: name } }, body: { content, contentType: 'text' }, createdDateTime: `2030-01-02T09:${minute}:00Z` });

describe('teams_read_channel_messages', () => {
  it('shows each post with its replies in the order they were written', async () => {
    vi.mocked(msGraphRead).mockResolvedValue({ ok: true, data: { value: [
      { ...said('Sam', 'Lunch on Friday?', '00'), replies: [said('Kim', 'Not me', '20'), said('Ana', 'Count me in', '10')] },
      { ...said('Kim', 'Release is out', '01'), replies: [] },
    ] } } as never);
    const out = await run('teams_read_channel_messages', { team_id: 't', channel_id: 'c', account: 'two@example.com' });
    expect(asked()[0]).toContain('$expand=replies');
    expect(account()).toEqual(['agent:two@example.com']);
    expect(out.indexOf('Lunch on Friday?')).toBeLessThan(out.indexOf('Count me in'));
    expect(out.indexOf('Count me in')).toBeLessThan(out.indexOf('Not me'));
    expect(out).toContain('reply [');
  });
});
