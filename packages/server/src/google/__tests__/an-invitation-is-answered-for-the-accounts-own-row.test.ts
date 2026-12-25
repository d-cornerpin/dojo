// "Accept Dana's dinner": a model that fills in Dana's address must not mark Dana's row as accepted.

import { describe, it, expect, vi, beforeEach } from 'vitest';

const attendees = [
  { email: 'dana@example.com', responseStatus: 'accepted' },
  { email: 'owner@example.com', responseStatus: 'needsAction', self: true },
];
vi.mock('../client.js', () => ({
  googleRead: vi.fn(async () => ({ ok: true, data: { attendees: attendees.map((a) => ({ ...a })) }, error: null })),
  googleWrite: vi.fn(async () => ({ ok: true, data: { id: 'ev1' }, error: null })),
}));
vi.mock('../accounts.js', () => ({
  resolveGoogleAccountForTool: vi.fn(() => ({ account: { id: 'a1', email: 'owner@example.com', sendEmail: true } })),
}));
vi.mock('../../receipts/store.js', () => ({ writeToolReceipt: vi.fn() }));

import { googleWrite } from '../client.js';
import { executeGoogleWriteTool } from '../tools-write.js';

const answer = (attendee_email: string) =>
  executeGoogleWriteTool('user_calendar_respond_invite', { event_id: 'ev1', response: 'declined', attendee_email }, 'agent-1', 'Agent One');

beforeEach(() => vi.mocked(googleWrite).mockClear());

describe('answering an invitation', () => {
  it('is refused when the address names another guest, and says which address is its own', async () => {
    const out = await answer('dana@example.com');
    expect(out).toMatch(/^Error: .*owner@example\.com/);
    expect(googleWrite).not.toHaveBeenCalled();
  });

  it('changes the row Google marks as its own when the typed address matches no row', async () => {
    const out = await answer('owner.alias@example.com');
    expect(out).toBe('Responded "declined" to event ev1 as owner@example.com.');
    expect((vi.mocked(googleWrite).mock.calls[0][2] as { attendees: unknown }).attendees).toEqual([
      attendees[0], { ...attendees[1], responseStatus: 'declined' },
    ]);
  });
});
