// The "also on other connected calendars" block of a narrow agenda gives each event its date, not only a clock time.
import { describe, it, expect, vi } from 'vitest';

const event = (title: string, start: string, end: string, allDay: boolean) =>
  ({ id: title, title, start: new Date(start), end: new Date(end), rawStart: start, rawEnd: end, allDay });

vi.mock('../../google/accounts.js', () => ({
  listGoogleAccounts: (kind: string) => (kind === 'user'
    ? [{ id: 'g1', email: 'owner@example.com', connected: true, enabledServices: ['calendar'] }]
    : []),
}));
vi.mock('../../microsoft/accounts.js', () => ({ listMicrosoftAccounts: () => [] }));
vi.mock('../../agent/access/workspace.js', () => ({ accountRefusal: () => null, serviceEnabled: () => true }));
vi.mock('../../google/tools-read.js', () => ({
  fetchAgendaItemsForAccount: async () => ({
    ok: true,
    calendars: ['Home'],
    unread: [],
    items: [
      event('Dentist', '2026-03-03T15:00:00Z', '2026-03-03T16:00:00Z', false),
      event('Holiday', '2026-03-05T00:00:00Z', '2026-03-06T00:00:00Z', true),
    ],
  }),
}));
vi.mock('../../microsoft/tools-read.js', () => ({ fetchAgendaItemsForAccountMs: async () => ({ ok: true, items: [], calendars: [], unread: [] }) }));

const { otherCalendarsAgendaSection } = await import('../unified-read.js');

describe('the other-calendars block', () => {
  it('dates timed and all-day events', async () => {
    const window = { startISO: '2026-03-02T00:00:00Z', endISO: '2026-03-09T00:00:00Z', anchored: false };
    const out = await otherCalendarsAgendaSection(
      { provider: 'microsoft', accountId: 'm1' }, window, 'America/Los_Angeles', 7, 'agent-1', 'Agent');
    expect(out).toMatch(/Dentist.*Tue, Mar 3, 2026/);
    expect(out).toMatch(/Holiday.*All day, Thu, Mar 5, 2026/);
  });
});
