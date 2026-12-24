// Graph refuses a property, order or listing it does not have, so these reads ask for ones it does.

import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../client.js', () => ({
  msGraphRead: vi.fn(),
  msGraphWrite: vi.fn(),
  calendarPrefix: () => 'me/',
  drivePrefix: (id?: string) => (id ? `drives/${id}/` : 'me/drive/'),
  graphFetch: vi.fn(),
}));
vi.mock('../accounts.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  resolveMicrosoftAccountForTool: vi.fn(() => ({ account: { id: 'a', kind: 'agent', email: 'agent@example.com', connected: true, sendEmail: true } })),
  resolveMicrosoftAccountForRead: vi.fn(() => ({ account: { id: 'a', kind: 'agent', email: 'agent@example.com', connected: true }, labelAccount: false })),
}));

import { msGraphRead, msGraphWrite } from '../client.js';
import { executeMicrosoftWriteTool } from '../tools-write.js';
import { executeMicrosoftReadTool } from '../tools-read.js';

const answer = (data: unknown) => vi.mocked(msGraphRead).mockResolvedValue({ ok: true, data } as never);
const run = (name: string, args: Record<string, unknown> = {}) => executeMicrosoftReadTool(name, args, 'agent-1', 'Agent One');
const asked = () => decodeURIComponent(String(vi.mocked(msGraphRead).mock.calls[0][0]));
beforeEach(() => vi.mocked(msGraphRead).mockReset());

describe('Microsoft reads ask Graph for what it answers', () => {
  it('share invitations are found by their message class, not a property messages do not have', async () => {
    answer({ value: [] });
    await run('calendar_share_invites_ms');
    expect(asked()).toContain("ep/id eq 'String 0x001A' and startswith(ep/value, 'IPM.Sharing')");
    expect(asked()).not.toContain('itemClass');
  });

  it('accepting a share reads the invitation without that property either', async () => {
    answer({});
    await executeMicrosoftWriteTool('calendar_accept_share_ms', { message_id: 'm1' }, 'agent-1', 'Agent One');
    expect(asked()).not.toContain('itemClass');
  });

  it('a new online meeting shows the join link property Graph answers with', async () => {
    vi.mocked(msGraphWrite).mockResolvedValue({ ok: true, data: { id: 'm1', joinWebUrl: 'https://example.com/join' } } as never);
    const out = await executeMicrosoftWriteTool('online_meeting_create', { subject: 'S', start: '2030-01-02T09:00:00Z', end: '2030-01-02T10:00:00Z' }, 'agent-1', 'Agent One');
    expect(out).toContain('Join URL: https://example.com/join');
  });

  it('chats are ordered by their last message and show its time', async () => {
    answer({ value: [{ id: 'c1', chatType: 'group', topic: 'Plans', lastMessagePreview: { createdDateTime: '2030-01-02T09:00:00Z' } }] });
    expect(await run('teams_list_chats')).toContain('2030-01-02T09:00:00.000Z');
    expect(asked()).toContain('$orderby=lastMessagePreview/createdDateTime desc');
  });

  it('upcoming online meetings come from the calendar', async () => {
    const at = { dateTime: '2030-01-02T09:00:00.0000000' };
    answer({ value: [
      { id: 'e1', subject: 'Review', start: at, end: at, isOnlineMeeting: true, onlineMeeting: { joinUrl: 'https://example.com/join' } },
      { id: 'e2', subject: 'Lunch', start: at, end: at, isOnlineMeeting: false },
    ] });
    const out = await run('online_meeting_list');
    expect(asked()).toContain('me/calendarView?');
    expect(out).toContain('https://example.com/join');
    expect(out).not.toContain('Lunch');
  });

  it('one online meeting is asked for by the join link property it has', async () => {
    answer({ id: 'm1', joinWebUrl: 'https://example.com/join' });
    expect(await run('online_meeting_get', { meeting_id: 'm1' })).toContain('Join URL: https://example.com/join');
    expect(asked()).not.toContain('joinUrl');
  });

  it('sites with no query are searched, not listed', async () => {
    answer({ value: [] });
    await run('sharepoint_list_sites');
    expect(asked()).toContain('sites?search=*&');
  });
});
