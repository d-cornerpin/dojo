// calendar_freebusy asks with a POST and changes nothing, so the activity log counts it as a read; a person
// Google leaves out of its answer is unknown, never free.

import { describe, it, expect, vi, afterEach } from 'vitest';

const logged = vi.fn();
vi.mock('../auth.js', () => ({ getValidAccessTokenForAccount: async () => 'fake-access-token' }));
vi.mock('../accounts.js', () => ({
  getGoogleAccount: () => ({ id: 'agent', kind: 'agent', email: 'agent@example.com' }),
  resolveGoogleAccountForRead: () => ({ account: { id: 'agent', email: 'agent@example.com' }, labelAccount: false }),
}));
vi.mock('../activity-log.js', () => ({ logGoogleActivity: (...a: unknown[]) => logged(...a) }));

const { executeGoogleReadTool } = await import('../tools-read.js');

afterEach(() => vi.unstubAllGlobals());

describe('calendar_freebusy', () => {
  it('posts its query and logs a read', async () => {
    const fetched = vi.fn(async (..._a: unknown[]) => new Response(JSON.stringify({ calendars: {} }), { headers: { 'content-type': 'application/json' } }));
    vi.stubGlobal('fetch', fetched);
    const out = await executeGoogleReadTool('calendar_freebusy', { attendees: ['a@example.com'], start: '2026-05-30T08:00:00Z', end: '2026-05-30T09:00:00Z' }, 'agent-1', 'Agent');
    expect((fetched.mock.calls[0][1] as RequestInit).method).toBe('POST');
    expect(String((fetched.mock.calls[0][1] as RequestInit).body)).toContain('a@example.com');
    expect(out).toContain('a@example.com: availability UNKNOWN');
    expect(out).not.toContain('FREE');
    expect(logged.mock.calls[0][0]).toMatchObject({ action: 'calendar_freebusy', actionType: 'read' });
  });
});
