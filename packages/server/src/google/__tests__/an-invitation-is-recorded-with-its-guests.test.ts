// An event created with guests emails each of them an invitation: the send record names who was invited.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
  closeDb: vi.fn(), getDbPath: () => ':memory:',
}));
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => undefined }));
vi.mock('../client.js', () => ({
  googleRead: vi.fn(async () => ({ ok: false, data: null, error: 'none' })),
  googleWrite: vi.fn(async () => ({ ok: true, data: { id: 'ev1', htmlLink: 'https://example.test/ev1' }, error: null, apiEndpoint: 'x' })),
}));
vi.mock('../accounts.js', () => ({
  listGoogleAccounts: vi.fn(() => []),
  resolveGoogleAccountForTool: vi.fn(() => ({
    account: {
      id: 'acct-1', kind: 'user', position: 1, email: 'owner@example.com',
      enabled: true, connected: true, accessToken: null, refreshToken: null,
      tokenExpiresAt: null, grantedScopes: null, enabledServices: null,
      watchEmail: false, sendEmail: true, lastVerifiedAt: null,
    },
  })),
}));
vi.mock('../../microsoft/client.js', () => ({
  msGraphRead: vi.fn(async () => ({ ok: false, data: null, error: 'none' })),
  msGraphWrite: vi.fn(async () => ({ ok: true, data: { id: 'ms-ev1' }, error: null })),
  calendarPrefix: (id?: string) => (id ? `me/calendars/${id}/` : 'me/'),
  drivePrefix: () => 'me/drive/',
  graphFetch: vi.fn(),
}));
vi.mock('../../microsoft/accounts.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  resolveMicrosoftAccountForTool: vi.fn(() => ({
    account: { id: 'agent', kind: 'agent', email: 'agent@example.com', connected: true, sendEmail: true },
  })),
}));

import { runMigrations } from '../../db/migrations.js';
import { googleRead, googleWrite } from '../client.js';
import { msGraphRead } from '../../microsoft/client.js';
import { executeGoogleWriteTool } from '../tools-write.js';
import { executeMicrosoftWriteTool } from '../../microsoft/tools-write.js';
import { getRecentOutbound } from '../../agent/v2/outbound-ledger.js';

const AGENT = 'agent-1';
const GUESTS = ['friend@example.com', 'second@example.com'];
const lunch = { title: 'Lunch', start: '2030-01-02T12:00:00-05:00', end: '2030-01-02T13:00:00-05:00' };
type Receipt = { recipient: string | null; verified: number; detail: string | null };
const receipts = (tool: string): Receipt[] =>
  mockDb.current!.prepare('SELECT recipient, verified, detail FROM tool_receipts WHERE tool = ?').all(tool) as Receipt[];

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  // The receipt's audit row points at the agent, so the agent must exist.
  mockDb.current.prepare("INSERT INTO agents (id, name, status, session_started_at) VALUES (?, 'Agent One', 'idle', '1970-01-01')").run(AGENT);
});

describe('a Google invitation is recorded with its guests', () => {
  it('an event with two guests: the receipt names both and says they were invited', async () => {
    await executeGoogleWriteTool('user_calendar_create', { ...lunch, attendees: GUESTS }, AGENT, 'Agent One');
    const rows = receipts('calendar_create');
    expect(rows).toHaveLength(1);
    expect(rows[0].recipient).toBe('friend@example.com, second@example.com');
    expect(JSON.parse(rows[0].detail ?? '{}').invited).toBe(true);
  });

  it('with notify_guests false nobody is emailed: the receipt names no recipient', async () => {
    await executeGoogleWriteTool('user_calendar_create', { ...lunch, attendees: GUESTS, notify_guests: false }, AGENT, 'Agent One');
    const rows = receipts('calendar_create');
    expect(rows).toHaveLength(1);
    expect(rows[0].recipient).toBeNull();
    expect(JSON.parse(rows[0].detail ?? '{}').invited).toBeUndefined();
  });
});

describe('a Google update emailed to guests is recorded', () => {
  it('names the guests the update went to, not the mailbox itself', async () => {
    vi.mocked(googleWrite).mockResolvedValueOnce({ ok: true, data: { id: 'ev1', organizer: { self: true }, attendees: [{ email: 'owner@example.com', self: true }, { email: GUESTS[0] }] }, apiEndpoint: 'x' } as never);
    await executeGoogleWriteTool('user_calendar_update', { event_id: 'ev1', title: 'Moved' }, AGENT, 'Agent One');
    const rows = receipts('calendar_update');
    expect(rows[0].recipient).toBe(GUESTS[0]);
    expect(JSON.parse(rows[0].detail ?? '{}').invited).toBe(true);
  });
});

describe('a cancellation or a meeting reply is recorded with who gets it', () => {
  const guests = [{ email: 'owner@example.com', self: true }, { email: GUESTS[0] }];
  const recorded = (tool: string) => receipts(tool).map((r) => [r.recipient, JSON.parse(r.detail ?? '{}').invited]);

  it('Google: deleting one\'s own event names its guests; deleting another\'s mails nobody', async () => {
    vi.mocked(googleRead).mockResolvedValueOnce({ ok: true, data: { organizer: { email: 'owner@example.com', self: true }, attendees: guests } } as never);
    await executeGoogleWriteTool('user_calendar_delete', { event_id: 'ev1' }, AGENT, 'Agent One');
    vi.mocked(googleRead).mockResolvedValueOnce({ ok: true, data: { organizer: { email: GUESTS[1] }, attendees: guests } } as never);
    await executeGoogleWriteTool('user_calendar_delete', { event_id: 'ev2' }, AGENT, 'Agent One');
    expect(recorded('calendar_delete')).toEqual([[GUESTS[0], true]]);
    expect(getRecentOutbound(AGENT, 24, 10)).toEqual([]);
  });

  it('Google: the answer to an invitation names the organizer', async () => {
    vi.mocked(googleRead).mockResolvedValueOnce({ ok: true, data: { organizer: { email: GUESTS[1] }, attendees: guests } } as never);
    await executeGoogleWriteTool('user_calendar_respond_invite', { event_id: 'ev1', response: 'accepted', attendee_email: 'owner@example.com' }, AGENT, 'Agent One');
    expect(recorded('calendar_respond_invite')).toEqual([[GUESTS[1], true]]);
  });

  it('Microsoft: a deletion names the guests and an answer the organizer', async () => {
    vi.mocked(msGraphRead).mockResolvedValueOnce({ ok: true, data: { isOrganizer: true, attendees: [{ emailAddress: { address: GUESTS[0] } }] } } as never);
    await executeMicrosoftWriteTool('calendar_delete_ms', { event_id: 'ev1' }, AGENT, 'Agent One');
    vi.mocked(msGraphRead).mockResolvedValueOnce({ ok: true, data: { organizer: { emailAddress: { address: GUESTS[1] } } } } as never);
    await executeMicrosoftWriteTool('calendar_respond_invite_ms', { event_id: 'ev1', response: 'accept' }, AGENT, 'Agent One');
    expect([recorded('calendar_delete_ms'), recorded('calendar_respond_invite_ms')]).toEqual([[[GUESTS[0], true]], [[GUESTS[1], true]]]);
  });

  it('a deletion goes ahead when the event could not be read first', async () => {
    expect(await executeMicrosoftWriteTool('calendar_delete_ms', { event_id: 'ev1' }, AGENT, 'Agent One')).toBe('Calendar event ev1 deleted');
    expect(receipts('calendar_delete_ms')).toHaveLength(0);
  });
});

const standup = { title: 'Standup', start: '2030-01-02T10:00:00', end: '2030-01-02T11:00:00' };

describe('a Microsoft invitation is recorded with its guests', () => {
  it('an event with two guests writes one receipt that names both', async () => {
    const out = await executeMicrosoftWriteTool('calendar_create_ms', { ...standup, attendees: GUESTS }, AGENT, 'Agent One');
    expect(out).toContain('created');
    const rows = receipts('calendar_create_ms');
    expect(rows).toHaveLength(1);
    expect(rows[0].recipient).toBe('friend@example.com, second@example.com');
    expect(rows[0].verified).toBe(1);
    expect(JSON.parse(rows[0].detail ?? '{}').invited).toBe(true);
  });

  it('an event with no guests sends nothing and writes no receipt', async () => {
    const out = await executeMicrosoftWriteTool('calendar_create_ms', standup, AGENT, 'Agent One');
    expect(out).toContain('created');
    expect(receipts('calendar_create_ms')).toHaveLength(0);
  });

  it('the invitation stays out of the agent\'s list of recent sends', async () => {
    await executeMicrosoftWriteTool('calendar_create_ms', { ...standup, attendees: GUESTS }, AGENT, 'Agent One');
    expect(receipts('calendar_create_ms')).toHaveLength(1);
    expect(getRecentOutbound(AGENT, 24, 10).filter((d) => d.tool === 'calendar_create_ms')).toEqual([]);
  });
});
