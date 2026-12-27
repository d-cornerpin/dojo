// A calendar account taken off or put back is no news, nor is a calendar unticked in Google; an event that then really
// leaves the calendar is.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb: { current: Database.Database | null } = { current: null };

vi.mock('../../db/connection.js', async () => {
  const p = await import('node:path');
  const o = await import('node:os');
  return {
    getDb: () => mockDb.current!,
    closeDb: vi.fn(),
    getDbPath: () => p.join((process.env.DOJO_TEST_HOME_ROOT || o.tmpdir()), 'dojo-look-accounts', 'dojo.db'),
  };
});
vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn() }));
/** The connected Google accounts, what the main calendar of each holds, and a second one, `club`, ticked or not. */
const google = vi.hoisted(() => ({ accounts: [] as string[], events: {} as Record<string, unknown[]>, clubTicked: false }));
vi.mock('../../google/accounts.js', () => ({
  listGoogleAccounts: (kind: string) => (kind === 'user'
    ? google.accounts.map((id) => ({ id, email: `${id}@example.com`, connected: true, enabledServices: null }))
    : []),
}));
vi.mock('../../microsoft/accounts.js', () => ({ listMicrosoftAccounts: () => [] }));
vi.mock('../../agent/access/workspace.js', () => ({ accountRefusal: () => null, serviceEnabled: () => true }));
vi.mock('../../google/client.js', async (orig) => ({
  ...(await orig<object>()),
  googleRead: async (url: string, ...[, , , , account]: string[]) => ({
    ok: true,
    data: { items: url.includes('/calendarList')
      ? [{ id: 'main', primary: true }, { id: 'club', selected: google.clubTicked }]
      : google.events[url.includes('/club/') ? 'club' : account] ?? [] },
  }),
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

const meeting = (summary: string) => {
  const at = { dateTime: '2026-12-14T15:00:00Z' };
  return { id: summary, summary, start: at, end: at };
};

describe('another set of calendar accounts', () => {
  it('is recorded without a word, and a later cancellation is still told', async () => {
    vi.setSystemTime(new Date('2026-12-10T12:00:00Z'));
    google.accounts = ['home', 'work'];
    google.events = { home: [meeting('Dentist')], work: [meeting('Standup'), meeting('Review')] };
    const armed = await look(FRESH);
    google.accounts = ['home'];
    const off = await look(armed.cursors);
    expect(off.changes).toEqual([]);
    google.accounts = ['home', 'work'];
    const on = await look(off.cursors);
    expect(on.changes).toEqual([]);
    google.events = { ...google.events, home: [] };
    expect((await look(on.cursors)).changes.map((c) => c.line)).toEqual([expect.stringContaining('dentist')]);
  });
});

describe('a calendar unticked in Google', () => {
  it('is recorded without a word, and a later cancellation is still told', async () => {
    vi.setSystemTime(new Date('2026-12-10T12:00:00Z'));
    google.accounts = ['home'];
    google.clubTicked = true;
    google.events = { home: [meeting('Dentist')], club: [meeting('Match')] };
    const armed = await look(FRESH);
    expect(armed.cursors.calendarKeys).toHaveLength(2);
    google.clubTicked = false;
    const off = await look(armed.cursors);
    expect(off.changes).toEqual([]);
    google.events = { ...google.events, home: [] };
    expect((await look(off.cursors)).changes.map((c) => c.line)).toEqual([expect.stringContaining('dentist')]);
  });
});
