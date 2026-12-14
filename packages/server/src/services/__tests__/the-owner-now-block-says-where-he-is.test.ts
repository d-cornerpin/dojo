// The owner's calendar is read in the background and stored, so a turn's context never waits on the network for it.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
  getDbPath: () => ':memory:',
}));
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {} }));

const live = vi.hoisted(() => ({
  bridge: false, readable: true as boolean | null, tunnel: { status: 'inactive', url: null as string | null },
  twilio: { configured: false, enabled: false, smsEnabled: false, voiceEnabled: false, accountSid: null, defaultFromNumber: null, voiceMaxMinutesPerCall: 30, voiceUnknownCallerAction: 'reject', voiceVoicemailGreeting: '', numbers: [] as Array<{ number: string; label: string | null; isDefault: boolean; smsEnabled: boolean; voiceEnabled: boolean }> },
}));
vi.mock('../imessage-bridge.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), isIMBridgeRunning: () => live.bridge }));
vi.mock('../imessage-health.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), messagesReadNow: () => live.readable, imsgMayControl: () => true }));
vi.mock('../tunnel.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), getTunnelStatus: () => ({ enabled: true, mode: 'quick', status: live.tunnel.status, url: live.tunnel.url, error: null, startedAt: null, cloudflaredInstalled: true }), outsideBase: () => (live.tunnel.status === 'active' && live.tunnel.url ? live.tunnel.url : null) }));
vi.mock('../../twilio/auth.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), getTwilioConfig: () => live.twilio }));

const cal = vi.hoisted(() => ({ items: [] as unknown[], sources: [] as unknown[], failures: [] as unknown[] }));
vi.mock('../../tools/unified-read.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), calendarItems: async () => ({ items: cal.items, failures: cal.failures, sources: cal.sources, emptySurfaces: [] }) }));

import { runMigrations } from '../../db/migrations.js';
import { REAPER_KINDS } from '../../work/work-reaper.js';
import { refreshOwnerSnapshot } from '../owner-now.js';

interface Snapshot {
  readAt: number;
  connected: boolean;
  failed: boolean;
  items: Array<{ key: string; title: string; startISO: string; endISO?: string; allDay: boolean }>;
}

/** The stored snapshot, parsed; undefined while nothing has been stored. */
function snapshot(): Snapshot | undefined {
  const row = mockDb.current!.prepare(`SELECT value FROM config WHERE key = 'owner_calendar'`).get() as { value: string } | undefined;
  return row ? JSON.parse(row.value) as Snapshot : undefined;
}

const REVIEW = { title: 'Quarterly review', startISO: '2026-12-10T16:00:00.000Z', endISO: '2026-12-10T17:00:00.000Z', allDay: false, when: '', sources: [] };

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations(mockDb.current);
  live.bridge = false;
  live.readable = true;
  live.tunnel = { status: 'inactive', url: null };
  live.twilio = { configured: false, enabled: false, smsEnabled: false, voiceEnabled: false, accountSid: null, defaultFromNumber: null, voiceMaxMinutesPerCall: 30, voiceUnknownCallerAction: 'reject', voiceVoicemailGreeting: '', numbers: [] };
  cal.items = [];
  cal.sources = [];
  cal.failures = [];
});
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

describe('refreshOwnerSnapshot', () => {
  it('one event on a connected calendar is stored with its dedup key and its end', async () => {
    cal.sources = [{}];
    cal.items = [REVIEW];
    await refreshOwnerSnapshot();
    const s = snapshot();
    expect(s?.connected).toBe(true);
    expect(s?.failed).toBe(false);
    expect(s?.items).toEqual([{
      key: 'quarterly review|2026-12-10T16:00:00.000Z',
      title: 'Quarterly review',
      startISO: '2026-12-10T16:00:00.000Z',
      endISO: '2026-12-10T17:00:00.000Z',
      allDay: false,
    }]);
  });

  it('an account that could not be read marks the snapshot failed, so a missing event is not a cancellation', async () => {
    cal.sources = [{}];
    cal.items = [REVIEW];
    cal.failures = [{ label: 'work calendar', error: 'token expired' }];
    await refreshOwnerSnapshot();
    const s = snapshot();
    expect(s?.connected).toBe(true);
    expect(s?.failed).toBe(true);
  });

  it('no connected calendar stores a snapshot that says so, with no events', async () => {
    cal.sources = [];
    await refreshOwnerSnapshot();
    const s = snapshot();
    expect(s?.connected).toBe(false);
    expect(s?.items).toEqual([]);
  });

  it('it writes only the calendar row and nothing else', async () => {
    const keysBefore = new Set((mockDb.current!.prepare('SELECT key FROM config').all() as Array<{ key: string }>).map((r) => r.key));
    cal.sources = [{}];
    cal.items = [REVIEW];
    await refreshOwnerSnapshot();
    const added = (mockDb.current!.prepare('SELECT key FROM config').all() as Array<{ key: string }>)
      .map((r) => r.key).filter((k) => !keysBefore.has(k));
    expect(added).toEqual(['owner_calendar']);
  });

  it('the reaper runs the read every half hour, started and not awaited', () => {
    const kind = REAPER_KINDS.find((k) => k.id === 'owner-calendar');
    expect(kind?.everyMs).toBe(1_800_000);
    expect(kind?.kicked).toBe(true);
  });
});
