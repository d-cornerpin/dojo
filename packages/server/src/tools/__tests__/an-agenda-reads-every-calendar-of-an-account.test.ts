// The merged agenda reads every calendar of each account, names each event by id, and says which calendar it
// could not read.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb: { current: Database.Database | null } = { current: null };
vi.mock('../../db/connection.js', async () => {
  const os = await import('node:os');
  const path = await import('node:path');
  return {
    getDb: () => mockDb.current!,
    closeDb: vi.fn(),
    getDbPath: () => path.join((process.env.DOJO_TEST_HOME_ROOT || os.tmpdir()), 'dojo-every-calendar-test', 'dojo.db'),
  };
});
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {} }));

import { runMigrations } from '../../db/migrations.js';
import { insertGoogleAccount } from '../../google/accounts.js';
import { insertMicrosoftAccount } from '../../microsoft/accounts.js';
import { unifiedCalendarAgenda } from '../unified-read.js';

const timed = (hour: string) => ({ dateTime: `2030-01-05T${hour}:00:00Z` });
const msTimed = (hour: string) => ({ dateTime: `2030-01-05T${hour}:00:00`, timeZone: 'UTC' });
let listFails = false;
const asked: string[] = [];

function answer(url: string): { status: number; body: unknown } {
  const ok = (body: unknown) => ({ status: 200, body });
  if (url.includes('/users/me/calendarList')) {
    if (listFails) return { status: 500, body: { error: { message: 'list is down' } } };
    return ok({ items: [
      { id: 'owner@example.com', summary: 'Owner', primary: true, selected: true },
      { id: 'family@example.com', summary: 'Family', selected: true },
      { id: 'club@example.com', summary: 'Club', selected: true },
      { id: 'en.usa#holiday@example.com', summary: 'Holidays', selected: true },
      { id: 'off@example.com', summary: 'Unticked' },
    ] });
  }
  if (url.includes('/calendars/family')) return ok({ items: [{ id: 'recital1', summary: 'Recital', start: timed('15'), end: timed('16') }] });
  if (url.includes('/calendars/club')) return { status: 404, body: { error: { message: 'Not Found' } } };
  if (url.includes('/calendars/owner')) return ok({ items: [{ id: 'dentist1', summary: 'Dentist', start: timed('09'), end: timed('10') }] });
  if (url.includes('/me/calendars?')) return ok({ value: [{ id: 'main', name: 'Calendar', isDefaultCalendar: true }, { id: 'swimcal', name: 'Swim' }] });
  if (url.includes('/me/calendars/swimcal/')) return ok({ value: [{ id: 'swim1', subject: 'Swim', start: msTimed('11'), end: msTimed('12') }] });
  return ok({ value: [] });
}

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  listFails = false;
  asked.length = 0;
  const account = { email: 'owner@example.com', connected: true, accessToken: 'token', refreshToken: 'refresh', tokenExpiresAt: Date.now() + 3_600_000, enabledServices: JSON.stringify({ calendar: true }) };
  insertGoogleAccount({ id: 'user', kind: 'user', ...account });
  insertMicrosoftAccount({ id: 'agent', kind: 'agent', ...account, email: 'agent@example.com' });
  vi.stubGlobal('fetch', async (url: string) => {
    asked.push(String(url));
    const { status, body } = answer(String(url));
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  mockDb.current?.close();
});

const agenda = () => unifiedCalendarAgenda({ days: 1, start_date: '2030-01-05', timezone: 'UTC' }, 'a1', 'Agent');

describe('the merged agenda', () => {
  it('reads every calendar, gives each event its id, and names the one it could not read', async () => {
    const out = await agenda();
    expect(out).toContain('ID: dentist1');
    expect(out).toContain('ID: recital1, calendar_id: family@example.com');
    expect(out).toContain('ID: swim1, calendar_id: swimcal');
    expect(out).toContain('could not read owner Google calendar (owner@example.com) "Club": Not Found');
    expect(asked.some((u) => u.includes('holiday') || u.includes('/calendars/off'))).toBe(false);
  });

  it('a calendar list that cannot be read is a failure, not an empty day', async () => {
    listFails = true;
    const out = await agenda();
    expect(out).toContain('could not read owner Google calendar (owner@example.com): list is down');
  });
});
