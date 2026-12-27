// An all-day event stands on its own day in a look, west of Greenwich too, and one cancelled the evening before is told.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb: { current: Database.Database | null } = { current: null };

vi.mock('../../db/connection.js', async () => {
  const p = await import('node:path');
  const o = await import('node:os');
  return {
    getDb: () => mockDb.current!,
    closeDb: vi.fn(),
    getDbPath: () => p.join((process.env.DOJO_TEST_HOME_ROOT || o.tmpdir()), 'dojo-look-all-day', 'dojo.db'),
  };
});
vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn() }));
/** The connected Google accounts and what every one of them holds. */
const google = vi.hoisted(() => ({ accounts: [] as string[], events: {} as Record<string, unknown[]> }));
vi.mock('../../google/accounts.js', () => ({
  listGoogleAccounts: (kind: string) => (kind === 'user'
    ? google.accounts.map((id) => ({ id, email: `${id}@example.com`, connected: true, enabledServices: null }))
    : []),
}));
vi.mock('../../microsoft/accounts.js', () => ({ listMicrosoftAccounts: () => [] }));
vi.mock('../../agent/access/workspace.js', () => ({ accountRefusal: () => null, serviceEnabled: () => true }));
vi.mock('../../google/tools-read.js', () => ({
  fetchAgendaItemsForAccount: async (id: string) => ({ ok: true, calendars: ['Home'], unread: [], items: google.events[id] ?? [] }),
}));

import { runMigrations } from '../../db/migrations.js';
import { clearPlatformConfigCache } from '../../config/platform.js';
import { refreshOwnerSnapshot } from '../owner-now.js';
import { changesSince } from '../look/changes.js';
import type { Cursors } from '../look/state.js';

const FRESH: Cursors = {
  msgSeq: 0, vaultAt: '', vaultId: '', calendarKeys: null,
  workClosedAt: 0, workId: '', contactAt: '', contactId: '',
};
/** One look at the calendar as the reaper last stored it. */
const look = async (cursors: Cursors) => {
  await refreshOwnerSnapshot();
  return changesSince(cursors);
};

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  mockDb.current.prepare(`INSERT INTO agents (id, name, status, session_started_at) VALUES ('primary', 'Agent', 'idle', '1970-01-01')`).run();
  mockDb.current.prepare(`INSERT OR REPLACE INTO config (key, value) VALUES ('primary_agent_id', 'primary')`).run();
  clearPlatformConfigCache();
  vi.useFakeTimers({ toFake: ['Date'] });
});

afterEach(() => {
  vi.useRealTimers();
  mockDb.current?.close();
  mockDb.current = null;
  clearPlatformConfigCache();
});

const day = (title: string, start: string, end: string) =>
  ({ id: title, title, start: new Date(start), end: new Date(end), rawStart: start, rawEnd: end, allDay: true });

describe('an all-day event on a look', () => {
  const zone = process.env.TZ;
  beforeEach(() => {
    process.env.TZ = 'America/Los_Angeles';
    google.accounts = ['home'];
    google.events = { home: [] };
  });
  afterEach(() => {
    if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone;
  });

  it('is new on its own date, and gone when cancelled the evening before', async () => {
    vi.setSystemTime(new Date('2026-12-12T12:00:00'));
    const armed = await look(FRESH);
    google.events = { home: [day('School closed', '2026-12-14', '2026-12-15')] };
    const added = await look(armed.cursors);
    expect(added.changes.map((c) => c.line)).toEqual(['[c1] 2026-12-14, all day, new on the calendar: School closed']);
    vi.setSystemTime(new Date('2026-12-13T18:00:00'));
    google.events = { home: [] };
    const cancelled = await look(added.cursors);
    expect(cancelled.changes.map((c) => c.line)).toEqual([expect.stringContaining('school closed (was 2026-12-14, all day)')]);
  });
});
