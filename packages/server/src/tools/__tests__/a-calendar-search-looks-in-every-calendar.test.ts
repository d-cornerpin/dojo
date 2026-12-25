// A calendar search reads every calendar of the account, as the agenda does, and names one it could not read.

import { describe, it, expect, vi, beforeEach } from 'vitest';

const googleRead = vi.fn();
vi.mock('../../google/client.js', () => ({ googleRead: (...a: unknown[]) => googleRead(...a) }));
vi.mock('../../google/accounts.js', () => ({
  resolveGoogleAccountForRead: () => ({ account: { id: 'acct-1', email: 'agent@example.invalid' }, labelAccount: false }),
}));
const msGraphRead = vi.fn();
vi.mock('../../microsoft/client.js', () => ({
  msGraphRead: (...a: unknown[]) => msGraphRead(...a),
  calendarPrefix: (id?: string) => (id ? `me/calendars/${id}/` : 'me/'),
  drivePrefix: () => 'me/drive/',
  graphFetch: vi.fn(),
}));
vi.mock('../../microsoft/accounts.js', () => ({
  resolveMicrosoftAccountForRead: () => ({ account: { id: 'agent', email: 'agent@example.com' }, labelAccount: false }),
}));

const { executeGoogleReadTool } = await import('../../google/tools-read.js');
const { executeMicrosoftReadTool } = await import('../../microsoft/tools-read.js');

beforeEach(() => { googleRead.mockReset(); msGraphRead.mockReset(); });

describe('a calendar search', () => {
  it('finds a Google event in a shared calendar, says which, and names the calendar it could not read', async () => {
    googleRead.mockImplementation(async (url: string) => {
      if (url.includes('calendarList')) return { ok: true, data: { items: [{ id: 'primary', primary: true }, { id: 'family', summary: 'Family', selected: true }, { id: 'club', summary: 'Club', selected: true }] } };
      if (url.includes('/calendars/club/')) return { ok: false, error: 'refused' };
      const items = url.includes('/calendars/family/') && url.includes('q=Dentist')
        ? [{ id: 'ev-1', summary: 'Dentist', start: { dateTime: '2099-05-20T10:00:00Z' }, end: { dateTime: '2099-05-20T11:00:00Z' } }]
        : [];
      return { ok: true, data: { items } };
    });
    const out = await executeGoogleReadTool('calendar_search', { query: 'Dentist' }, 'a1', 'Agent');
    expect(out).toContain('Found 1 event(s) matching "Dentist"');
    expect(out).toContain('ID: ev-1, calendar_id: family');
    expect(out).toContain('could not read calendar "Club": refused');
  });

  it('finds a Microsoft event outside the default calendar', async () => {
    msGraphRead.mockImplementation(async (url: string) => {
      if (url.startsWith('me/calendars?')) return { ok: true, data: { value: [{ id: 'own', name: 'Calendar', isDefaultCalendar: true }, { id: 'family', name: 'Family' }] } };
      const value = url.startsWith('me/calendars/family/') && url.includes("contains(subject,'Dentist')")
        ? [{ id: 'ev-2', subject: 'Dentist', start: { dateTime: '2099-05-20T10:00:00', timeZone: 'UTC' }, end: { dateTime: '2099-05-20T11:00:00', timeZone: 'UTC' } }]
        : [];
      return { ok: true, data: { value } };
    });
    const out = await executeMicrosoftReadTool('calendar_search_ms', { query: 'Dentist' }, 'a1', 'Agent');
    expect(out).toContain('ID: ev-2, calendar_id: family');
  });

  it('with one calendar unread, "no events" speaks only for the ones read', async () => {
    msGraphRead.mockImplementation(async (url: string) => {
      if (url.startsWith('me/calendars?')) return { ok: true, data: { value: [{ id: 'own', name: 'Calendar', isDefaultCalendar: true }, { id: 'family', name: 'Family' }] } };
      return url.startsWith('me/calendars/family/') ? { ok: false, error: 'refused' } : { ok: true, data: { value: [] } };
    });
    const out = await executeMicrosoftReadTool('calendar_search_ms', { query: 'Dentist' }, 'a1', 'Agent');
    expect(out).toContain('No events matching "Dentist" in the next 30 day(s) on the calendars that could be read.');
  });
});
