// A person Outlook gave no schedule for is UNKNOWN, never free.
import { describe, it, expect, vi } from 'vitest';

const graphFetch = vi.fn();
vi.mock('../client.js', () => ({
  msGraphRead: vi.fn(),
  graphFetch: (...a: unknown[]) => graphFetch(...a),
  calendarPrefix: () => 'me/',
  drivePrefix: () => 'me/drive/',
}));
vi.mock('../auth.js', () => ({ getValidAccessTokenForAccount: async () => 'token' }));
vi.mock('../accounts.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  resolveMicrosoftAccountForTool: () => ({ account: { id: 'agent', kind: 'agent', email: 'agent@example.com', connected: true } }),
  resolveMicrosoftAccountForRead: () => ({ account: { id: 'agent', kind: 'agent', email: 'agent@example.com', connected: true } }),
}));

const { executeMicrosoftReadTool } = await import('../tools-read.js');

describe('calendar_freebusy_ms', () => {
  it('says FREE only for a person Outlook answered with an empty schedule', async () => {
    graphFetch.mockResolvedValue(new Response(JSON.stringify({ value: [
      { scheduleId: 'Free@example.com', scheduleItems: [] },
      { scheduleId: 'nolist@example.com', availabilityView: '' },
    ] })));
    const out = await executeMicrosoftReadTool('calendar_freebusy_ms', {
      attendees: ['free@example.com', 'nolist@example.com', 'missing@example.com'],
      start: '2026-03-25T10:00:00', end: '2026-03-25T11:00:00',
    }, 'agent-1', 'Agent');
    expect(out).toContain('free@example.com: FREE the entire window.');
    expect(out).toContain('nolist@example.com: availability UNKNOWN');
    expect(out).toContain('missing@example.com: availability UNKNOWN');
  });
});
