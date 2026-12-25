// Graph emails the guests whenever the organizer changes or cancels a meeting, so with sending off such a change
// is refused; every other change to the calendar still works.
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../client.js', () => ({
  msGraphRead: vi.fn(),
  msGraphWrite: vi.fn(async () => ({ ok: true, data: { id: 'ev1' } })),
  calendarPrefix: () => 'me/',
  drivePrefix: () => 'me/drive/',
  graphFetch: vi.fn(),
}));
vi.mock('../accounts.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  resolveMicrosoftAccountForTool: vi.fn(() => ({ account: { id: 'agent', kind: 'agent', email: 'agent@example.com', connected: true, sendEmail: false } })),
}));
vi.mock('../../receipts/store.js', () => ({ writeToolReceipt: vi.fn() }));

import { msGraphRead, msGraphWrite } from '../client.js';
import { executeMicrosoftWriteTool } from '../tools-write.js';

const event = (answer: unknown) => vi.mocked(msGraphRead).mockResolvedValue(answer as never);
const both = async () => [
  await executeMicrosoftWriteTool('calendar_update_ms', { event_id: 'ev1', title: 'Moved' }, 'agent-1', 'Agent One'),
  await executeMicrosoftWriteTool('calendar_delete_ms', { event_id: 'ev1' }, 'agent-1', 'Agent One'),
];
const friend = [{ emailAddress: { address: 'friend@example.com' } }];
beforeEach(() => vi.mocked(msGraphWrite).mockClear());

describe('a meeting change with sending off', () => {
  it("is refused on one's own meeting with guests", async () => {
    event({ ok: true, data: { isOrganizer: true, attendees: friend } });
    for (const out of await both()) expect(out).toContain('"The agent may send from this account" is off');
    expect(msGraphWrite).not.toHaveBeenCalled();
  });

  it('goes ahead when nobody would be emailed', async () => {
    event({ ok: true, data: { isOrganizer: true, attendees: [] } });
    expect(await both()).toEqual(['Calendar event ev1 updated', 'Calendar event ev1 deleted']);
  });

  it('changes nothing when the event could not be read', async () => {
    event({ ok: false, data: null, error: 'HTTP 500' });
    for (const out of await both()) expect(out).toContain('could not be read');
    expect(msGraphWrite).not.toHaveBeenCalled();
  });
});
