// One event is read with its organiser, its guests and their answers, and its repeat pattern.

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

const at = (hour: string) => ({ dateTime: `2030-01-07T${hour}:00:00.0000000`, timeZone: 'UTC' });
const who = (name: string) => ({ emailAddress: { name, address: `${name.toLowerCase()}@example.com` } });
const occurrence = {
  id: 'e1', subject: 'Review', start: at('09'), end: at('10'), organizer: who('Ana'), seriesMasterId: 's1', recurrence: null,
  attendees: [{ ...who('Sam'), type: 'required', status: { response: 'accepted' } }, { ...who('Kim'), type: 'optional', status: { response: 'none' } }],
};
const series = { recurrence: { pattern: { type: 'weekly', interval: 2, daysOfWeek: ['monday'] }, range: { type: 'endDate', startDate: '2030-01-07', endDate: '2030-06-30' } } };

describe('calendar_read_ms', () => {
  it('reads the guests, and the pattern from the series of a repeating event', async () => {
    vi.mocked(msGraphRead).mockImplementation(async (url: string) => ({ ok: true, data: url.includes('events/s1') ? series : occurrence }) as never);
    const out = await run('calendar_read_ms', { event_id: 'e1', calendar_id: 'c1', account: 'two@example.com' });
    expect(asked()[0]).toContain('me/calendars/c1/events/e1?');
    expect(asked()[0]).toContain('attendees');
    expect(account()).toEqual(['agent:two@example.com', 'agent:two@example.com']);
    expect(out).toContain('Review');
    expect(out).toContain('Organiser: Ana <ana@example.com>');
    expect(out).toContain('- Sam <sam@example.com>: accepted');
    expect(out).toContain('- Kim <kim@example.com>: none (optional)');
    expect(out).toContain('Repeats every 2 weeks on monday, from 2030-01-07 until 2030-06-30');
    expect(out).toContain('Series ID: s1');
  });

  it('says when nobody else is invited, and reads a single event once', async () => {
    vi.mocked(msGraphRead).mockResolvedValue({ ok: true, data: { id: 'e2', subject: 'Focus', start: at('11'), end: at('12'), attendees: [] } } as never);
    const out = await run('user_calendar_read_ms', { event_id: 'e2' });
    expect(out).toContain('Nobody else is invited.');
    expect(out).not.toContain('Repeats');
    expect(account()).toEqual(['user:first']);
  });
});
