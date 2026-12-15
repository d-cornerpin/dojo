// A look's second duty: beside what its changes bring back, the page re-reads a few older memories that relate
// most to what is going on now and have not been re-read in a while, lists them under their own heading, and
// records on the memory that it looked. A re-read is not a use: nothing else on the row moves.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb: { current: Database.Database | null } = { current: null };
const live = vi.hoisted(() => ({ primary: 'primary', at: Date.parse('2026-11-01T09:00:00.000Z') }));

vi.mock('../../db/connection.js', async () => {
  const p = await import('node:path');
  const o = await import('node:os');
  return {
    getDb: () => {
      if (!mockDb.current) throw new Error('test DB not initialized');
      return mockDb.current;
    },
    closeDb: vi.fn(),
    getDbPath: () => p.join((process.env.DOJO_TEST_HOME_ROOT || o.tmpdir()), 'dojo-look-rereads', 'dojo.db'),
  };
});
vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn() }));
vi.mock('../../agent/runtime.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()), getAgentRuntime: () => ({ handleMessage: vi.fn() }),
}));
vi.mock('../../agent/v2/owed.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), armOwedClock: vi.fn() }));

import { runMigrations } from '../../db/migrations.js';
import { insertMessage } from '../../memory/message-store.js';
import { createEntry, sqlUtcStamp } from '../../vault/store.js';
import { clearPlatformConfigCache } from '../../config/platform.js';
import { readLookState, saveLookState, type LookState } from '../look/state.js';
import { kickLook, lookDue, settleLook } from '../look/look.js';

const db = (): Database.Database => mockDb.current!;
/** An unapproved mail: a sender the Dojo does not know, recorded but owed no request. */
const mail = (subject: string, snippet: string, sender = 'neighbour@example.com') =>
  insertMessage({
    agentId: live.primary, role: 'user', channel: 'email', senderId: sender, authorized: false,
    content: '[SOURCE: GMAIL NOTIFICATION] notice',
    inboundMeta: JSON.stringify({ channel: 'email', accountKind: 'user', authorized: false, sender, emailSubject: subject, emailSnippet: snippet }),
  });
/** The owner at the dashboard: his row opens a request of its own. */
const ownerRow = () => insertMessage({
  agentId: live.primary, role: 'user', content: 'hello there, a normal message', channel: 'dashboard',
  senderId: 'owner', authorized: true,
  inboundMeta: JSON.stringify({ channel: 'dashboard', accountKind: 'agent', authorized: true, relation: 'owner' }),
});
/** A time SQLite reports in its own text form: the faked JS clock does not reach SQLite's `now`. */
const sqlTime = (mods: string): string => (db().prepare(`SELECT datetime('now', ?) AS t`).get(mods) as { t: string }).t;
/** The owner's switch, written the way the dashboard writes it. */
const setInitiative = (value: 'on' | 'off'): void => {
  db().prepare(`INSERT OR REPLACE INTO config (key, value) VALUES ('initiative', ?)`).run(value);
};
/** The owner's dashboard row, dated at the fake clock's own moment. */
const ownerAt = (ms: number): void => {
  const r = ownerRow();
  db().prepare(`UPDATE messages SET created_at = ?, sent_at = ? WHERE id = ?`).run(ms, ms, r.id);
};
/** The owner's dashboard row, dated at the fake clock's own T0. */
const ownerAtT0 = (): void => ownerAt(live.at);
/** Open tracker work naming today's job: what a look seeds its re-reads with when nothing changed. */
const openTask = (title: string): void => {
  db().prepare(`INSERT INTO work (id, kind, agent_id, requester, root_kind, root_id, state, intent, wakes, closes_thread, title, opened_at, updated_at)
    VALUES ('task-1', 'task', 'primary', 'owner', 'tracker', 'task-1', 'open', 'tracker', 0, 0, ?, ?, ?)`)
    .run(title, live.at, live.at);
};
/** Every ask the bed opened is closed on a delivered answer of its own. An ask left open stands as the agent
 *  owing that person forever, and a look waits until the agent owes nothing at all. */
const nothingOwed = (): void => {
  const asks = db().prepare(`SELECT id FROM work WHERE agent_id = ? AND state <> 'done'`).all(live.primary) as Array<{ id: string }>;
  for (const a of asks) {
    db().prepare(`INSERT INTO deliveries (id, agent_id, turn_number, tool, channel, outcome, created_at)
        VALUES (?, ?, NULL, 'dashboard', 'dashboard', 'delivered', datetime('now'))`).run(`del:${a.id}`, live.primary);
    db().prepare(`UPDATE work SET state = 'done', closed_at = datetime('now'), updated_at = datetime('now'),
        result_delivery_id = ? WHERE id = ?`).run(`del:${a.id}`, a.id);
  }
};
/** The origin_intent of one message row: null when the row carries none. */
const intentOf = (id: string): string | null =>
  (db().prepare(`SELECT origin_intent FROM messages WHERE id = ?`).get(id) as { origin_intent: string | null } | undefined)?.origin_intent ?? null;
/** The switch on and the state armed at T0, before a change exists: the first look never replays history. */
const armed = async (): Promise<void> => {
  setInitiative('on');
  expect(await lookDue(live.at), 'the arming call is never due').toBe(false);
};
const lookRows = (): Array<{ content: string }> =>
  db().prepare(`SELECT content FROM messages WHERE agent_id = ? AND origin_intent = 'look' ORDER BY seq`).all(live.primary) as Array<{ content: string }>;
/** The look's own turn recorded the way a running turn leaves it: the event claimed by the turn, the turns
 *  row, and the assistant row that ended it. Returns the look's id. */
const lookTurn = (exitReason: string): string => {
  const lookId = (db().prepare(`SELECT id FROM messages WHERE agent_id = ? AND origin_intent = 'look'`).get(live.primary) as { id: string }).id;
  db().prepare(`UPDATE messages SET served_by_turn = 12 WHERE id = ?`).run(lookId);
  db().prepare(`INSERT INTO turns (agent_id, turn_number, exit_reason, ended_at, answered) VALUES (?, 12, ?, datetime('now'), 0)`).run(live.primary, exitReason);
  insertMessage({ agentId: live.primary, role: 'assistant', content: 'All taken care of.', turnNumber: 12 });
  return lookId;
};
const rereadSection = (page: string): string | undefined => page.split('Taking another look:')[1];

/** The word stub scores one number per word: 1 when the text holds the word, else 0. */
const WORDS = ['permit', 'shoot', 'campaign', 'march', 'booking', 'talent', 'dentist', 'hoa', 'fence', 'lawyer'];

beforeEach(() => {
  const d = new Database(':memory:');
  mockDb.current = d;
  runMigrations();
  d.pragma('foreign_keys = ON');
  d.prepare(`INSERT INTO agents (id, name, status, session_started_at) VALUES (?, 'Agent', 'idle', '1970-01-01')`)
    .run(live.primary);
  d.prepare(`INSERT OR REPLACE INTO config (key, value) VALUES ('primary_agent_id', ?)`).run(live.primary);
  d.prepare(`INSERT OR REPLACE INTO config (key, value) VALUES ('embedding_config', ?)`)
    .run(JSON.stringify({ provider: 'ollama', model: 'old-embedder' }));
  clearPlatformConfigCache();
  vi.stubGlobal('fetch', async (_url: string, init: { body: string }) => {
    const text = String(JSON.parse(init.body).prompt).toLowerCase();
    const embedding = [...WORDS.map((w) => (text.includes(w) ? 1 : 0)), 0.01];
    return { ok: true, status: 200, json: async () => ({ embedding }), text: async () => '' } as unknown as Response;
  });
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(live.at);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  mockDb.current?.close();
  mockDb.current = null;
  clearPlatformConfigCache();
});

describe('another look re-reads the older memories that relate to now', () => {
  /** The bed: the owner wrote at T0 and owes nobody, three memories aged on SQLite's own clock (the clock the
   *  re-read filters on), an open task naming today's work, and one unapproved mail as this look's change.
   *  The vault cursor stands at SQLite's now, so the aged memories are old news to this look and not changes:
   *  the faked JS clock and SQLite's `now` do not share a day here. */
  const seed = async (): Promise<{ permit: string; budget: string }> => {
    ownerAtT0();
    nothingOwed();
    const permit = await createEntry({ agentId: live.primary, type: 'fact', content: 'Film permit for the campaign shoot is filed with the city.' });
    const door = await createEntry({ agentId: live.primary, type: 'fact', content: 'The dentist booked the March cleaning for next spring.' });
    const budget = await createEntry({ agentId: live.primary, type: 'fact', content: 'Campaign shoot budget is 40,000.' });
    const aged = db().prepare(`UPDATE vault_entries SET created_at = ? WHERE id = ?`);
    aged.run(sqlTime('-30 days'), permit.id);
    aged.run(sqlTime('-30 days'), door.id);
    aged.run(sqlTime('-2 days'), budget.id);
    const st = readLookState();
    saveLookState({ ...st, cursors: { ...st.cursors, vaultAt: sqlTime('now') } });
    openTask('Plan the campaign shoot');
    mail('Newsletter', 'Weekly news from the club.');
    return { permit: permit.id, budget: budget.id };
  };
  /** One settled look from an empty start: armed, seeded, written at T0 + 50 min, its turn recorded and settled. */
  const settledLook = async (exitReason: string): Promise<{ permit: string; budget: string; lookId: string }> => {
    await armed();
    const seeded = await seed();
    vi.setSystemTime(live.at + 50 * 60_000);
    await kickLook();
    const lookId = lookTurn(exitReason);
    settleLook(live.primary, 12, lookId);
    return { ...seeded, lookId };
  };

  it('the page lists the re-read under its own heading, not the memory that does not relate or is too young', async () => {
    await armed();
    const { permit } = await seed();
    vi.setSystemTime(live.at + 50 * 60_000);
    await kickLook();
    const rows = lookRows();
    expect(rows).toHaveLength(1);
    const page = rows[0].content;
    const brought = page.split('Taking another look:')[0];
    const rereads = rereadSection(page);
    expect(rereads, `no re-read section:\n${page}`).toBeDefined();
    expect(brought).toContain('[c1]');
    expect(brought).toContain('(for r1)');
    expect(rereads).toContain('[r1] memory [fact]');
    expect(rereads).toContain('Film permit for the campaign shoot');
    expect(rereads).not.toContain('[r2]');
    expect(page, 'the memory that relates to nothing was never re-read').not.toContain('dentist booked');
    expect(rereads, 'a two-day-old memory is too young to re-read').not.toContain('Campaign shoot budget');
    const st = readLookState();
    expect(st.inFlight?.rereads).toEqual([permit]);
    expect(st.inFlight?.labels.r1).toBe(`vault:${permit}`);
  });

  it('a finished look stamps looked_at on the memory and moves nothing else on its row', async () => {
    await armed();
    const { permit } = await seed();
    vi.setSystemTime(live.at + 50 * 60_000);
    await kickLook();
    const row = () => (db().prepare(`SELECT looked_at, updated_at, retrieval_count FROM vault_entries WHERE id = ?`)
      .get(permit) as { looked_at: string | null; updated_at: string; retrieval_count: number });
    const before = row();
    expect(before.looked_at).toBeNull();
    const lookId = lookTurn('no_reply_intended');
    settleLook(live.primary, 12, lookId);
    const after = row();
    expect(after.looked_at, 'the look recorded that it re-read this').not.toBeNull();
    expect(after.updated_at, 'a re-read is not a use').toBe(before.updated_at);
    expect(after.retrieval_count, 'a re-read is not a use').toBe(before.retrieval_count);
  });

  it('the next look leaves a memory it re-read an hour ago alone', async () => {
    await settledLook('no_reply_intended');
    mail('Parking notice', 'The club lot is closed on Sunday.');
    vi.setSystemTime(live.at + 110 * 60_000);
    await kickLook();
    const rows = lookRows();
    expect(rows, 'the settled look left the main view; only the new one stands').toHaveLength(1);
    const second = rows[0].content;
    const rereads = rereadSection(second);
    expect(rereads, `no re-read section:\n${second}`).toBeDefined();
    expect(rereads?.trim()).toBe('(nothing)');
    expect(second.split('Taking another look:')[0]).not.toContain('Film permit for the campaign shoot');
    expect(readLookState().inFlight?.rereads).toEqual([]);
  });

  it('a look cut short never stamps the memory it meant to re-read', async () => {
    const { permit } = await settledLook('preempt');
    const looked = (db().prepare(`SELECT looked_at FROM vault_entries WHERE id = ?`).get(permit) as { looked_at: string | null }).looked_at;
    expect(looked, 'nothing was re-read').toBeNull();
  });

  it('an in-flight state saved by an older build re-reads nothing and still settles', async () => {
    await armed();
    await seed();
    vi.setSystemTime(live.at + 50 * 60_000);
    await kickLook();
    const st = readLookState();
    const inFlight = st.inFlight!;
    // What a build before re-reads wrote: the same flight, its inFlight holding no re-read list at all.
    saveLookState({ ...st, inFlight: { cursors: inFlight.cursors, labels: inFlight.labels } as unknown as LookState['inFlight'] });
    expect(readLookState().inFlight?.rereads).toEqual([]);
    const lookId = lookTurn('no_reply_intended');
    settleLook(live.primary, 12, lookId);
    expect(intentOf(lookId)).toBe('look_work');
    expect(readLookState().inFlight).toBeNull();
  });
});

// The morning after the nightly keeper files its report: the biggest look of the day starts on its own once the
// owner writes again, with no change and without waiting for the gap, and it re-reads eight memories instead of
// three. The report alone at 3 a.m. starts nothing, and one look per report: the moment the look is written marks
// the report spent, so a look whose turn was cut short is not written again.

describe('a fresh-eyes look the morning after the nightly report', () => {
  /** The nightly report, filed by hand the way the keeper files it: `created_at` as UTC text. */
  const report = (createdAtUtc: string): void => {
    db().prepare(`INSERT INTO dream_reports (id, report_text, created_at) VALUES (?, 'Filed the day away.', ?)`)
      .run(`dream:${createdAtUtc}`, createdAtUtc);
  };
  /** Ten memories about today's job, each carrying a word the others do not so none supersedes another, all
   *  aged past the two-week wait. The vault cursor stands at SQLite's own now, so none of them is a change. */
  const agedNotes = async (): Promise<void> => {
    const extraWords = ['permit', 'march', 'booking', 'talent', 'dentist', 'hoa', 'fence', 'lawyer', 'permit march', ''];
    for (const [i, extra] of extraWords.entries()) {
      await createEntry({
        agentId: live.primary, type: 'fact', distinct: true,
        content: `Campaign shoot note ${i + 1}${extra === '' ? '' : `: ${extra}`}`,
      });
    }
    db().prepare(`UPDATE vault_entries SET created_at = ? WHERE agent_id = ?`).run(sqlTime('-30 days'), live.primary);
    const st = readLookState();
    saveLookState({ ...st, cursors: { ...st.cursors, vaultAt: sqlTime('now') } });
  };
  /** The fresh-eyes bed: armed at T0, the report filed at T0 + 1 minute, the owner writing to the main agent at
   *  T0 + 2 minutes and answered, today's open task, ten aged memories, and no change since the arming. */
  const freshEyesBed = async (): Promise<void> => {
    await armed();
    report(sqlUtcStamp(new Date(live.at + 60_000)));
    ownerAt(live.at + 2 * 60_000);
    nothingOwed();
    openTask('Plan the campaign shoot');
    await agedNotes();
  };

  it('no change, five minutes since the arming: the look is due and its page re-reads eight memories', async () => {
    await freshEyesBed();
    vi.setSystemTime(live.at + 5 * 60_000);
    expect(await lookDue(Date.now())).toBe(true);
    await kickLook();
    const rows = lookRows();
    expect(rows).toHaveLength(1);
    const page = rows[0].content;
    expect(page).toContain('What changed since your last look:\n(nothing)');
    const rereads = rereadSection(page);
    expect(rereads, `no re-read section:\n${page}`).toBeDefined();
    expect(rereads!.match(/^\[r\d+\]/gm) ?? []).toHaveLength(8);
    const st = readLookState();
    expect(st.inFlight?.rereads).toHaveLength(8);
    expect(st.inFlight?.freshEyes).toBe(true);
    expect(st.lastFreshEyesAt).toBe(live.at + 5 * 60_000);
  });

  it('once that look ends, the same report does not start another', async () => {
    await freshEyesBed();
    vi.setSystemTime(live.at + 5 * 60_000);
    await kickLook();
    const lookId = lookTurn('answered');
    settleLook(live.primary, 12, lookId);
    vi.setSystemTime(live.at + 10 * 60_000);
    expect(await lookDue(Date.now())).toBe(false);
  });

  it('a report older than the arming never starts a fresh-eyes look', async () => {
    await armed();
    report(sqlUtcStamp(new Date(live.at - 60_000)));
    ownerAt(live.at + 2 * 60_000);
    nothingOwed();
    vi.setSystemTime(live.at + 5 * 60_000);
    expect(await lookDue(Date.now())).toBe(false);
  });

  it('the 3 a.m. report waits for the owner to write, and starts the look the minute he does', async () => {
    await armed();
    report('2026-11-02 03:00:00');
    vi.setSystemTime(Date.parse('2026-11-02T03:05:00.000Z'));
    expect(await lookDue(Date.now())).toBe(false);
    vi.setSystemTime(Date.parse('2026-11-02T07:00:00.000Z'));
    expect(await lookDue(Date.now())).toBe(false);
    ownerAt(Date.parse('2026-11-02T07:30:00.000Z'));
    nothingOwed();
    vi.setSystemTime(Date.parse('2026-11-02T07:31:00.000Z'));
    expect(await lookDue(Date.now())).toBe(true);
  });

  it('a fresh-eyes look cut short is not written again before the next report', async () => {
    await freshEyesBed();
    vi.setSystemTime(live.at + 5 * 60_000);
    await kickLook();
    const lookId = lookTurn('preempt');
    settleLook(live.primary, 12, lookId);
    vi.setSystemTime(live.at + 6 * 60_000);
    expect(await lookDue(Date.now())).toBe(false);
  });
});
