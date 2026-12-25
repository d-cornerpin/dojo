// A change that names only the start of an all-day event leaves the event's end where it was.
import { describe, it, expect, vi } from 'vitest';

vi.mock('../client.js', () => ({ googleRead: vi.fn(), googleWrite: vi.fn(async () => ({ ok: true, data: { id: 'ev1' } })) }));
vi.mock('../accounts.js', () => ({ resolveGoogleAccountForTool: () => ({ account: { id: 'agent', email: 'agent@example.com', sendEmail: true } }) }));
vi.mock('../../receipts/store.js', () => ({ writeToolReceipt: vi.fn() }));

import { googleWrite } from '../client.js';
import { executeGoogleWriteTool } from '../tools-write.js';

describe('calendar_update of an all-day event', () => {
  it('sends the new start and no end of its own', async () => {
    await executeGoogleWriteTool('calendar_update', { event_id: 'ev1', start: '2030-01-08' }, 'agent-1', 'Agent One');
    expect(vi.mocked(googleWrite).mock.calls[0][2]).toEqual({ start: { date: '2030-01-08' } });
  });
});
