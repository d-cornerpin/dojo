// A meeting update that Microsoft emails to guests is recorded as an invitation, and stays off the list of other sends.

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
vi.mock('../../receipts/store.js', () => ({ writeToolReceipt: vi.fn() }));

import { msGraphRead, msGraphWrite } from '../client.js';
import { writeToolReceipt } from '../../receipts/store.js';
import { executeMicrosoftWriteTool } from '../tools-write.js';

const update = () => executeMicrosoftWriteTool('calendar_update_ms', { event_id: 'ev1', title: 'Moved' }, 'agent-1', 'Agent One');
beforeEach(() => vi.mocked(writeToolReceipt).mockClear());

describe('calendar_update_ms', () => {
  it('with guests on the event writes the invitation receipt', async () => {
    vi.mocked(msGraphRead).mockResolvedValueOnce({ ok: true, data: { isOrganizer: true, attendees: [{ emailAddress: { address: 'friend@example.com' } }] } } as never);
    vi.mocked(msGraphWrite).mockResolvedValueOnce({ ok: true, data: { id: 'ev1' } } as never);
    await update();
    expect(writeToolReceipt).toHaveBeenCalledWith(expect.objectContaining({
      tool: 'calendar_update_ms', recipient: 'friend@example.com', providerId: 'ev1', detail: { invited: true },
    }));
  });

  it('with no guests writes none', async () => {
    vi.mocked(msGraphRead).mockResolvedValueOnce({ ok: true, data: { isOrganizer: true, attendees: [] } } as never);
    await update();
    expect(writeToolReceipt).not.toHaveBeenCalled();
  });

  it("on another's meeting mails nobody and writes none", async () => {
    vi.mocked(msGraphRead).mockResolvedValueOnce({ ok: true, data: { isOrganizer: false, attendees: [{ emailAddress: { address: 'friend@example.com' } }] } } as never);
    await update();
    expect(writeToolReceipt).not.toHaveBeenCalled();
  });
});
