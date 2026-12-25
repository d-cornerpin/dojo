// What the look sees of the owner's calendar since the last look, read from the stored read alone. The first
// read of a calendar only records it; after that an event that left it and an event that joined it are each a
// change, a read too old, disconnected or failed says nothing and moves nothing, an event that ran out its
// time is nothing at all, and a calendar change crowded out by the 25 waits for the next look instead of
// being lost. Closed work and touched contacts join the same 25: a closure past the cursor is a change once,
// a result that already reached the owner says so, and a cut between two calls drops nothing.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb: { current: Database.Database | null } = { current: null };
const live = vi.hoisted(() => ({ primary: 'primary', at: Date.parse('2026-12-10T16:00:00.000Z') }));

vi.mock('../../db/connection.js', async () => {
  const p = await import('node:path');
  const o = await import('node:os');
  return {
    getDb: () => {
      if (!mockDb.current) throw new Error('test DB not initialized');
      return mockDb.current;
    },
    closeDb: vi.fn(),
    getDbPath: () => p.join((process.env.DOJO_TEST_HOME_ROOT || o.tmpdir()), 'dojo-look-calendar', 'dojo.db'),
  };
});
vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn() }));
vi.mock('../../agent/runtime.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()), getAgentRuntime: () => ({ handleMessage: vi.fn() }),
}));
vi.mock('../../agent/v2/owed.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), armOwedClock: vi.fn() }));
vi.mock('../../memory/vector-search.js', async (orig) => { const m = await orig<typeof import('../../memory/vector-search.js')>(); return { ...m, vectorSearchMany: vi.fn(m.vectorSearchMany) }; });

import { runMigrations } from '../../db/migrations.js';
import { insertMessage } from '../../memory/message-store.js';
import { clearPlatformConfigCache, getOwnerName } from '../../config/platform.js';
import { changesSince } from '../look/changes.js';
import type { Cursors } from '../look/state.js';

const FRESH: Cursors = {
  msgSeq: 0, vaultAt: '', vaultId: '', calendarKeys: null,
  workClosedAt: 0, workId: '', contactAt: '', contactId: '',
};
/** The same start, with the keys of these events already recorded. */
const holding = (...calendarKeys: string[]): Cursors => ({ ...FRESH, calendarKeys });

const db = (): Database.Database => mockDb.current!;
/** A stored calendar event: the key is the title's stored form, a `|`, then the instant it starts. */
interface CalEvent { key: string; title: string; startISO: string }
/** The owner's calendar read, stored by hand the way the reaper stores it: `ageMs` old, and `failed` when an
 *  account could not be read this pass. A read that failed says nothing about what is missing from it. */
const DAY = 86_400_000;
const storeSnapshot = (items: CalEvent[], ageMs = 0, failed = false): void => {
  db().prepare(`INSERT OR REPLACE INTO config (key, value) VALUES ('owner_calendar', ?)`).run(
    JSON.stringify({
      readAt: live.at - ageMs, until: live.at - ageMs + 7 * DAY, connected: true, failed,
      items: items.map((it) => ({ ...it, endISO: it.startISO, allDay: false })),
    }),
  );
};
/** The calendar change among what a look returned, and whether any change touched the calendar at all. */
const calChanges = (changes: Array<{ ref: string }>): Array<{ ref: string }> =>
  changes.filter((c) => c.ref.startsWith('cal:'));
/** An unapproved mail: a sender the Dojo does not know, recorded but owed no request. */
const mail = (subject: string, snippet: string): void => {
  insertMessage({
    agentId: live.primary, role: 'user', channel: 'email', senderId: 'neighbour@example.com', authorized: false,
    content: '[SOURCE: GMAIL NOTIFICATION] notice',
    inboundMeta: JSON.stringify({
      channel: 'email', accountKind: 'user', authorized: false,
      sender: 'neighbour@example.com', emailSubject: subject, emailSnippet: snippet,
    }),
  });
};

/** A `done` row must name the delivery it closed with, as the spine's own CHECK demands; the delivery rides
 *  the `dashboard` channel, so a closed task reads as a result the owner was already told about. */
const seedDelivery = (id: string): void => {
  db().prepare(`INSERT INTO deliveries (id, agent_id, tool, channel, outcome, created_at)
                VALUES (?, ?, 'chat', 'dashboard', 'delivered', datetime('now'))`).run(id, live.primary);
};
/** A closed task of the main agent with its own title; `done` rides a delivery, `failed` rides none. */
const seedTask = (id: string, state: 'done' | 'failed', closedAt: number): void => {
  const delivery = state === 'done' ? `del-${id}` : null;
  if (delivery !== null) seedDelivery(delivery);
  db().prepare(`
    INSERT INTO work (id, kind, agent_id, requester, root_kind, root_id, state, intent,
                      wakes, closes_thread, title, opened_at, closed_at, updated_at,
                      result_delivery_id, provenance)
    VALUES (?, 'task', ?, 'owner', 'ask', ?, ?, 'ask', 1, 0, ?, ?, ?, ?, ?, 'live')
  `).run(id, live.primary, `root-${id}`, state, `File the ${id} papers`, closedAt - 60_000, closedAt, closedAt, delivery);
};
/** The finished-work and new-contact changes among what a look returned. */
const workChanges = (changes: Array<{ ref: string; line: string }>): Array<{ ref: string; line: string }> =>
  changes.filter((c) => c.ref.startsWith('work:'));
const contactChanges = (changes: Array<{ ref: string; line: string }>): Array<{ ref: string; line: string }> =>
  changes.filter((c) => c.ref.startsWith('contact:'));

/** Three events a day or more ahead of the clock, one that started that morning and is over with, and one that
 *  started that morning and is still under way. */
const DENTIST: CalEvent = { key: 'dentist|2026-12-11T09:00:00.000Z', title: 'Dentist', startISO: '2026-12-11T09:00:00.000Z' };
const GYM: CalEvent = { key: 'gym|2026-12-12T18:00:00.000Z', title: 'Gym', startISO: '2026-12-12T18:00:00.000Z' };
const PICKUP: CalEvent = { key: 'pickup|2026-12-13T07:30:00.000Z', title: 'Pickup', startISO: '2026-12-13T07:30:00.000Z' };
const STANDUP: CalEvent = { key: 'standup|2026-12-10T09:00:00.000Z', title: 'Standup', startISO: '2026-12-10T09:00:00.000Z' };
const HOLIDAY: CalEvent = { key: 'holiday|2026-12-10T00:00:00.000Z', title: 'Holiday', startISO: '2026-12-10T00:00:00.000Z' };

beforeEach(() => {
  const d = new Database(':memory:');
  mockDb.current = d;
  runMigrations();
  d.pragma('foreign_keys = ON');
  d.prepare(`INSERT INTO agents (id, name, status, session_started_at) VALUES (?, 'Agent', 'idle', '1970-01-01')`)
    .run(live.primary);
  d.prepare(`INSERT OR REPLACE INTO config (key, value) VALUES ('primary_agent_id', ?)`).run(live.primary);
  clearPlatformConfigCache();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(live.at);
});

afterEach(() => {
  vi.useRealTimers();
  mockDb.current?.close();
  mockDb.current = null;
  clearPlatformConfigCache();
});

describe('what a look sees of the owner\'s calendar', () => {
  it('the first read of a calendar records it and shows nothing', async () => {
    storeSnapshot([DENTIST, GYM]);
    const r = await changesSince(FRESH);
    expect(calChanges(r.changes)).toEqual([]);
    expect(r.cursors.calendarKeys).toEqual([DENTIST.key, GYM.key]);
  });

  it('an event that left the read and one that joined it are each a change', async () => {
    storeSnapshot([GYM, PICKUP]);
    const r = await changesSince(holding(DENTIST.key, GYM.key));
    expect(r.changes).toHaveLength(2);
    const [joined, left] = r.changes;
    expect(joined.label).toBe('c1');
    expect(joined.ref).toBe(`cal:${PICKUP.key}`);
    expect(joined.line).toContain('[c1] ');
    expect(joined.line).toContain('new on the calendar');
    expect(joined.line).toContain('Pickup');
    expect(joined.query).toBe('Pickup');
    expect(left.label).toBe('c2');
    expect(left.ref).toBe(`cal:${DENTIST.key}`);
    expect(left.line).toContain('[c2] ');
    expect(left.line).toContain('gone from the calendar at that time, cancelled or moved');
    expect(left.line).toContain('dentist');
    expect(left.query).toBe('dentist');
    expect(r.cursors.calendarKeys).toEqual([GYM.key, PICKUP.key]);
  });

  it('an event that ran out its time is no change, and its key leaves the record', async () => {
    storeSnapshot([GYM]);
    const r = await changesSince(holding(STANDUP.key, GYM.key));
    expect(calChanges(r.changes)).toEqual([]);
    expect(r.cursors.calendarKeys).toEqual([GYM.key]);
  });

  it('an event that started earlier the same day is not new again on the next look', async () => {
    storeSnapshot([HOLIDAY, GYM]);
    const first = await changesSince(holding(HOLIDAY.key, GYM.key));
    expect(calChanges(first.changes)).toEqual([]);
    const second = await changesSince(first.cursors);
    expect(calChanges(second.changes)).toEqual([]);
    expect(second.cursors.calendarKeys).toEqual([HOLIDAY.key, GYM.key]);
  });

  it('a read three hours old says nothing and moves nothing', async () => {
    storeSnapshot([DENTIST, GYM], 3 * 3_600_000);
    const r = await changesSince(holding(DENTIST.key, GYM.key));
    expect(calChanges(r.changes)).toEqual([]);
    expect(r.cursors.calendarKeys).toEqual([DENTIST.key, GYM.key]);
  });

  it('a read that could not reach an account is no proof an event was cancelled', async () => {
    storeSnapshot([GYM], 0, true);
    const r = await changesSince(holding(DENTIST.key, GYM.key));
    expect(calChanges(r.changes)).toEqual([]);
    expect(r.cursors.calendarKeys).toEqual([DENTIST.key, GYM.key]);
  });

  it('a calendar change crowded out by the 25 waits for the next look', async () => {
    storeSnapshot([GYM, PICKUP]);
    for (let i = 0; i < 25; i += 1) mail(`Notice ${i}`, 'A notice that needs nothing.');
    const first = await changesSince(holding(DENTIST.key, GYM.key));
    expect(first.changes).toHaveLength(25);
    expect(calChanges(first.changes)).toEqual([]);
    expect(first.cursors.calendarKeys).toEqual([DENTIST.key, GYM.key]);
    const second = await changesSince(first.cursors);
    expect(calChanges(second.changes).map((c) => c.ref))
      .toEqual([`cal:${PICKUP.key}`, `cal:${DENTIST.key}`]);
    expect(second.cursors.calendarKeys).toEqual([GYM.key, PICKUP.key]);
  });

  const inDays = (days: number, title: string): CalEvent => {
    const startISO = new Date(live.at + days * DAY).toISOString();
    return { key: `${title.toLowerCase()}|${startISO}`, title, startISO };
  };
  const reaching = (calendarKeys: string[]): Cursors => ({ ...FRESH, calendarKeys, calendarUntil: live.at + 6 * DAY });

  it('an event that only came inside the seven days is recorded, not shown as new', async () => {
    const weekly = inDays(7, 'Weekly review');
    storeSnapshot([DENTIST, GYM, weekly]);
    const r = await changesSince(reaching([DENTIST.key, GYM.key]));
    expect(calChanges(r.changes)).toEqual([]);
    expect(r.cursors.calendarKeys).toContain(weekly.key);
    expect(r.cursors.calendarUntil).toBe(live.at + 7 * DAY);
  });

  it('an event inside the reach the last look saw is new', async () => {
    const soon = inDays(2, 'Soon');
    storeSnapshot([DENTIST, GYM, soon]);
    const r = await changesSince(reaching([DENTIST.key, GYM.key]));
    expect(calChanges(r.changes).map((c) => c.ref)).toEqual([`cal:${soon.key}`]);
  });

  it('the first read records how far it reaches', async () => {
    storeSnapshot([DENTIST, GYM]);
    expect((await changesSince(FRESH)).cursors.calendarUntil).toBe(live.at + 7 * DAY);
  });
});

describe('what a look sees of finished work and new contacts', () => {
  it('a task closed past the cursor is a change; one closed before it is not', async () => {
    seedTask('old', 'done', live.at - 60_000);
    seedTask('new', 'done', live.at);
    const r = await changesSince({ ...FRESH, workClosedAt: live.at - 30_000 });
    const tasks = workChanges(r.changes);
    expect(tasks).toHaveLength(1);
    expect(tasks[0].ref).toBe('work:new');
    expect(tasks[0].line).toContain('task done:');
    expect(tasks[0].line).toContain('File the new papers');
    expect(tasks[0].line.endsWith(`(already reported to ${getOwnerName()})`)).toBe(true);
  });

  it('a failed task that reached no one is a change that says nothing was reported', async () => {
    seedTask('bad', 'failed', live.at);
    const r = await changesSince(FRESH);
    const [task] = workChanges(r.changes);
    expect(task.ref).toBe('work:bad');
    expect(task.line).toContain('task failed:');
    expect(task.line).toContain('File the bad papers');
    expect(task.line).not.toContain('already reported');
  });

  it('a contact the Dojo never held is a new contact', async () => {
    db().prepare(`INSERT INTO contacts (id, display_name, company) VALUES ('ct-1', 'New Person', 'Film Office')`).run();
    const r = await changesSince(FRESH);
    const [contact] = contactChanges(r.changes);
    expect(contact.ref).toBe('contact:ct-1');
    expect(contact.line).toContain('contact new: New Person, Film Office');
  });

  it('a contact touched after it was made is a changed contact, listed once', async () => {
    db().prepare(`INSERT INTO contacts (id, display_name, created_at, updated_at)
                  VALUES ('ct-2', 'Known Person', '2026-12-01 09:00:00', '2026-12-09 09:00:00')`).run();
    const first = await changesSince(FRESH);
    expect(contactChanges(first.changes).map((c) => c.line)).toEqual([expect.stringContaining('contact changed: Known Person')]);
    expect(contactChanges((await changesSince(first.cursors)).changes)).toHaveLength(0);
  });

  it('thirty closed tasks drain across two calls with nothing lost', async () => {
    for (let i = 0; i < 30; i += 1) seedTask(`t${i}`, 'done', live.at - 30_000 + i * 1000);
    const first = await changesSince(FRESH);
    expect(first.changes).toHaveLength(25);
    const second = await changesSince(first.cursors);
    expect(second.changes).toHaveLength(5);
  });

  it('tasks that share a stamp are not lost at the cut', async () => {
    for (let i = 0; i < 24; i += 1) mail(`Notice ${i}`, 'A notice that needs nothing.');
    for (const id of ['ta', 'tb', 'tc']) seedTask(id, 'done', live.at - 10_000);
    const first = await changesSince(FRESH);
    expect(workChanges(first.changes).map((c) => c.ref)).toEqual(['work:ta']);
    const second = await changesSince(first.cursors);
    expect(workChanges(second.changes).map((c) => c.ref)).toEqual(['work:tb', 'work:tc']);
  });
});
