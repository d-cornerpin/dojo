// A change to or cancellation of a Google event emails its guests only while the account's send switch is on.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const guests = [{ email: 'owner@example.com', self: true }, { email: 'friend@example.com' }];
let sendEmail = true;
vi.mock('../client.js', () => ({
  googleRead: vi.fn(async () => ({ ok: true, data: { organizer: guests[0], attendees: guests } })),
  googleWrite: vi.fn(async () => ({ ok: true, data: { id: 'ev1', organizer: guests[0], attendees: guests } })),
}));
vi.mock('../accounts.js', () => ({ resolveGoogleAccountForTool: () => ({ account: { id: 'acct-1', email: 'owner@example.com', sendEmail } }) }));
vi.mock('../../receipts/store.js', () => ({ writeToolReceipt: vi.fn() }));

import { googleWrite } from '../client.js';
import { writeToolReceipt } from '../../receipts/store.js';
import { executeGoogleWriteTool } from '../tools-write.js';

const change = async () => [
  await executeGoogleWriteTool('user_calendar_update', { event_id: 'ev1', title: 'Moved' }, 'agent-1', 'Agent One'),
  await executeGoogleWriteTool('user_calendar_delete', { event_id: 'ev1' }, 'agent-1', 'Agent One'),
];
const urls = () => vi.mocked(googleWrite).mock.calls.map((c) => String(c[1]).split('?')[1]);
const invited = () => vi.mocked(writeToolReceipt).mock.calls.filter((c) => (c[0].detail as { invited?: boolean }).invited);
beforeEach(() => { vi.mocked(googleWrite).mockClear(); vi.mocked(writeToolReceipt).mockClear(); });

describe('the send switch on a meeting change', () => {
  it('on: Google is told to email every guest, and both are recorded as invitations', async () => {
    sendEmail = true;
    await change();
    expect(urls()).toEqual(['sendUpdates=all', 'sendUpdates=all']);
    expect(invited()).toHaveLength(2);
  });

  it('on another person\'s event: the change stays on its own copy, so nobody is recorded as emailed', async () => {
    sendEmail = true;
    vi.mocked(googleWrite).mockResolvedValueOnce({ ok: true, data: { id: 'ev1', organizer: { email: 'friend@example.com' }, attendees: guests }, apiEndpoint: 'x' });
    await executeGoogleWriteTool('user_calendar_update', { event_id: 'ev1', title: 'Moved' }, 'agent-1', 'Agent One');
    expect(invited()).toHaveLength(0);
  });

  it('off: Google is told to email nobody, nothing is recorded as sent, and the answer says so', async () => {
    sendEmail = false;
    const out = await change();
    expect(urls()).toEqual(['sendUpdates=none', 'sendUpdates=none']);
    expect(invited()).toHaveLength(0);
    for (const answer of out) expect(answer).toContain('guests were not emailed');
  });
});
