// "Move it to 1" sends only a start: the answer says when the event now runs, so a changed length is seen.

import { describe, it, expect, vi } from 'vitest';

const own = { account: { id: 'a1', email: 'agent@example.com', sendEmail: true } };
vi.mock('../../../google/client.js', () => ({
  googleRead: vi.fn(),
  googleWrite: vi.fn(async () => ({
    ok: true, error: null,
    data: { id: 'ev1', start: { dateTime: '2030-01-02T13:00:00Z' }, end: { dateTime: '2030-01-02T16:00:00Z' } },
  })),
}));
vi.mock('../../../google/accounts.js', () => ({ resolveGoogleAccountForTool: vi.fn(() => own) }));
vi.mock('../../../microsoft/client.js', () => ({
  msGraphRead: vi.fn(async () => ({ ok: true, data: {}, error: null })),
  msGraphWrite: vi.fn(async () => ({
    ok: true, error: null,
    data: {
      id: 'ev1', isAllDay: false,
      start: { dateTime: '2030-01-02T13:00:00.0000000', timeZone: 'UTC' },
      end: { dateTime: '2030-01-02T16:00:00.0000000', timeZone: 'UTC' },
    },
  })),
  calendarPrefix: () => 'me/',
  drivePrefix: () => 'me/drive/',
  graphFetch: vi.fn(),
}));
vi.mock('../../../microsoft/accounts.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  resolveMicrosoftAccountForTool: vi.fn(() => own),
}));
vi.mock('../../../receipts/store.js', () => ({ writeToolReceipt: vi.fn() }));

import { executeGoogleWriteTool } from '../../../google/tools-write.js';
import { executeMicrosoftWriteTool } from '../../../microsoft/tools-write.js';

describe('a moved event', () => {
  it.each([
    ['calendar_update', executeGoogleWriteTool],
    ['calendar_update_ms', executeMicrosoftWriteTool],
  ])('%s answers with the start and end the calendar returned', async (tool, run) => {
    const out = await run(tool, { event_id: 'ev1', start: '2030-01-02T13:00:00Z' }, 'agent-1', 'Agent One');
    expect(out).toContain('updated. It now runs');
    expect(out).toContain('2030-01-02T13:00:00.000Z / 2030-01-02T16:00:00.000Z');
  });
});
