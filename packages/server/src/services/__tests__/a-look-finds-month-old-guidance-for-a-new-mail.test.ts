// What the look reads since the last one, and only that: a person's message that opened no request, a
// helper's final words that started no turn, and the memories made since, one ordered list. Rows that opened
// a request are examined once and passed, a message the owner said never to raise is left out and counted,
// and no call examines more than its window. The last block is the page's related lines: what the new mails
// find of the owner's own guidance, in one pass for all of them.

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
    getDbPath: () => p.join((process.env.DOJO_TEST_HOME_ROOT || o.tmpdir()), 'dojo-look-changes', 'dojo.db'),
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
import { createEntry } from '../../vault/store.js';
import { clearPlatformConfigCache } from '../../config/platform.js';
import { changesSince } from '../look/changes.js';
import { readLookState } from '../look/state.js';
import { kickLook, lookDue, relatedLines, settleLook, writeLook } from '../look/look.js';
import { getPendingEngineEvent } from '../../agent/v2/counterparty.js';
import { getRecentOutbound, renderRecentOutboundBlock } from '../../agent/v2/outbound-ledger.js';
import { armOwedClock } from '../../agent/v2/owed.js';
import { runBackfill } from '../../memory/backfill.js';
import { vectorSearchMany } from '../../memory/vector-search.js';
import { renderInstant } from '../../memory/message-stamp.js';
import { recordMail } from '../mail-record.js';
import type { Cursors } from '../look/state.js';
import type { MailAccountView, MailItem } from '../mail-watcher.js';

const FRESH: Cursors = {
  msgSeq: 0, vaultAt: '', vaultId: '', calendarKeys: null,
  workClosedAt: 0, workId: '', contactAt: '', contactId: '',
};
const db = (): Database.Database => mockDb.current!;
/** An unapproved mail: a sender the Dojo does not know, recorded but owed no request. */
const mail = (subject: string, snippet: string, sender = 'neighbour@example.com') =>
  insertMessage({
    agentId: live.primary, role: 'user', channel: 'email', senderId: sender, authorized: false,
    content: '[SOURCE: GMAIL NOTIFICATION] notice',
    inboundMeta: JSON.stringify({ channel: 'email', accountKind: 'user', authorized: false, sender, emailSubject: subject, emailSnippet: snippet }),
  });
/** The owner at the dashboard, and a contact on the iMessage box: each one opens a request of its own. */
const ownerRow = () => insertMessage({
  agentId: live.primary, role: 'user', content: 'hello there, a normal message', channel: 'dashboard',
  senderId: 'owner', authorized: true,
  inboundMeta: JSON.stringify({ channel: 'dashboard', accountKind: 'agent', authorized: true, relation: 'owner' }),
});
const contactRow = () => insertMessage({
  agentId: live.primary, role: 'user', content: 'is the pickup still on for noon', channel: 'imessage',
  senderId: '+16065550144', authorized: true,
  inboundMeta: JSON.stringify({ channel: 'imessage', accountKind: 'user', authorized: true }),
});
const helperWords = () => insertMessage({
  agentId: live.primary, role: 'user', lane: 'a2a', sourceAgentId: 'helper-1', a2aThreadId: 'thread-1',
  a2aIntent: 'ANSWER', content: 'The permit form is filed.',
});
/** A known neighbour's mail: authorized, so it opened a request of its own and is no change of a look. */
const knownMail = (sender = 'neighbour@example.com') => insertMessage({
  agentId: live.primary, role: 'user', channel: 'email', senderId: sender, authorized: true,
  content: 'Could you forward the invoice when it lands.',
  inboundMeta: JSON.stringify({ channel: 'email', accountKind: 'user', authorized: true, sender }),
});
/** A time SQLite reports in its own text form: the faked JS clock does not reach SQLite's `now`. */
const sqlTime = (mods: string): string => (db().prepare(`SELECT datetime('now', ?) AS t`).get(mods) as { t: string }).t;
/** Every ask the store opened for these rows, as a set of the message ids that opened one. */
const askOpenedFor = (ids: string[]): Set<string> =>
  new Set((db().prepare(`SELECT root_id FROM work WHERE root_kind = 'ask' AND root_id IN (${ids.map(() => '?').join(',')})`)
    .all(...ids) as Array<{ root_id: string }>).map((r) => r.root_id));
/** The word stub scores one number per word: 1 when the text holds the word, else 0.
 *  The cap01..cap21 tags give the cap case 21 mutually orthogonal dimensions, zero-padded so none is a substring of another. */
const WORDS = ['permit', 'shoot', 'campaign', 'march', 'booking', 'talent', 'dentist', 'hoa', 'fence', 'lawyer',
  ...Array.from({ length: 21 }, (_, i) => `cap${String(i + 1).padStart(2, '0')}`)];
/** When the owner's guidance was written: a month before the fake clock's own day, the gap the look reads across. */
const GUIDANCE_AT = live.at - 30 * 86_400_000;
/** The owner's switch, written the way the dashboard writes it. */
const setInitiative = (value: 'on' | 'off'): void => {
  db().prepare(`INSERT OR REPLACE INTO config (key, value) VALUES ('initiative', ?)`).run(value);
};
/** The owner's dashboard row, dated at the fake clock's own T0. */
const ownerAtT0 = (): void => {
  const r = ownerRow();
  db().prepare(`UPDATE messages SET created_at = ?, sent_at = ? WHERE id = ?`).run(live.at, live.at, r.id);
};
/** The owner's mailbox the watcher reads: a user kind never answers for the human. */
const VIEW: MailAccountView = { id: 'ms-owner', kind: 'user', email: 'owner@example.com', enabled: true, connected: true, watchEmail: true, services: { gmail: true } };
/** One inbound mail through the real record: the row is the provider's notice, the meta comes from its shape. */
const mailArrives = async (fromAddr: string, subject: string, snippet: string): Promise<{ id: string; seq: number }> => {
  const mail: MailItem = {
    id: `mail-${subject.length}`, threadRoot: `thread-${subject.length}`, from: `${subject} <${fromAddr}>`, fromAddr, subject,
    date: '2026-11-01', snippet, receivedAt: Date.now(), automatic: null, replyTo: [],
    addressing: { to: [{ address: VIEW.email }], cc: [], placement: 'to', authenticationResults: [] } as never,
    owner: async () => ({ state: 'none' }) as const,
  };
  expect(await recordMail({ name: 'gmail', company: 'Google' }, VIEW, mail)).toBe('waits');
  return db().prepare(`SELECT id, seq FROM messages WHERE external_message_id = ?`).get(mail.id) as { id: string; seq: number };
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

/** The bed the related-line cases share: the owner's guidance a month back and 200 filler rows of hers across that
 *  month, embedded by the backfill, then the two unapproved mails a look reads, recorded the way the watcher records them. */
const seedGuidance = async () => {
  ownerAtT0();   // the owner wrote at T0
  const guidance = insertMessage({
    agentId: live.primary, role: 'user', content: 'Our lawyer says for the HOA fence fine we should send a certified letter citing bylaws section 4.2.',
    channel: 'dashboard', senderId: 'owner', authorized: true,
    inboundMeta: JSON.stringify({ channel: 'dashboard', accountKind: 'agent', authorized: true, relation: 'owner' }),
  });
  db().prepare(`UPDATE messages SET created_at = ?, sent_at = ? WHERE id = ?`).run(GUIDANCE_AT, GUIDANCE_AT, guidance.id);
  // The month between then and the clock, one row per slot: words the stub cannot score, so nothing ties with the guidance.
  for (let i = 0; i < 200; i += 1) {
    const row = insertMessage({
      agentId: live.primary, role: 'user', content: `Routine note ${i} the owner wrote for herself.`,
      channel: 'dashboard', senderId: 'owner', authorized: true,
      inboundMeta: JSON.stringify({ channel: 'dashboard', accountKind: 'agent', authorized: true, relation: 'owner' }),
    });
    const at = GUIDANCE_AT + (i * 30 * 86_400_000) / 200;
    db().prepare(`UPDATE messages SET created_at = ?, sent_at = ? WHERE id = ?`).run(at, at, row.id);
  }
  await runBackfill();
  const neighbour = await mailArrives('neighbour@example.com', 'HOA fine', 'Got a $250 fine from the HOA about my fence.');
  const club = await mailArrives('club@example.com', 'Newsletter', 'Weekly news from the club.');
  await runBackfill();   // the mails carry a vector now, so the exclusion is what keeps them off the page
  vi.mocked(vectorSearchMany).mockClear();
  return { guidance, neighbour, club };
};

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
  vi.mocked(armOwedClock).mockClear();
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

describe('what a look reads since the last one', () => {
  it('one unapproved mail is one change, its words fenced and named', async () => {
    const m = mail('HOA fine', 'Got a $250 fine from the HOA about my fence.');
    const r = await changesSince(FRESH);
    expect(r.leftOut).toBe(0);
    expect(r.changes).toHaveLength(1);
    expect(r.changes[0].label).toBe('c1');
    expect(r.changes[0].ref).toBe(`msg:${m.id}`);
    expect(r.changes[0].line).toContain('[c1]');
    expect(r.changes[0].line).toContain('by email from neighbour@example.com');
    expect(r.changes[0].line).toContain('Got a $250 fine from the HOA about my fence.');
    expect(r.changes[0].query.startsWith('From: neighbour@example.com')).toBe(true);
  });

  it('a row that opened a request is not a change: it opened one at the insert', async () => {
    const owner = ownerRow();
    const contact = contactRow();
    expect(askOpenedFor([owner.id, contact.id]), 'each insert opened its own ask').toEqual(new Set([owner.id, contact.id]));
    expect((await changesSince(FRESH)).changes).toEqual([]);
  });

  it('a mail past the limit waits for the next look and comes first then', async () => {
    for (let i = 0; i < 26; i += 1) mail(`Notice ${i}`, `Snippet ${i}`);
    const first = await changesSince(FRESH);
    expect(first.changes).toHaveLength(25);
    expect(first.changes.map((c) => c.label)).toEqual(Array.from({ length: 25 }, (_, i) => `c${i + 1}`));
    const second = await changesSince(first.cursors);
    expect(second.changes).toHaveLength(1);
    expect(second.changes[0].query).toContain('Subject: Notice 25');
  });

  it("people's messages and a helper's result are one list in seq order", async () => {
    for (let i = 0; i < 24; i += 1) mail(`Notice ${i}`, `Snippet ${i}`);
    const helper = helperWords();
    for (let i = 0; i < 2; i += 1) mail(`Notice late ${i}`, `Snippet late ${i}`);
    const first = await changesSince(FRESH);
    expect(first.changes).toHaveLength(25);
    expect(first.changes[24].ref).toBe(`msg:${helper.id}`);
    expect(first.changes[24].line).toContain("a helper's result");
    expect(first.changes[24].line).toContain('The permit form is filed.');
    const second = await changesSince(first.cursors);
    expect(second.changes).toHaveLength(2);
    expect(second.changes[0].query).toContain('Subject: Notice late 0');
    expect(second.changes[1].query).toContain('Subject: Notice late 1');
  });

  it('rows that opened a request are examined once and passed', async () => {
    const rows = Array.from({ length: 30 }, () => ownerRow());
    const r = await changesSince(FRESH);
    expect(r.changes).toEqual([]);
    expect(r.cursors.msgSeq).toBe(rows[rows.length - 1].seq);
  });

  it('at most 500 rows are examined per call', async () => {
    const rows = Array.from({ length: 600 }, () => ownerRow());
    const first = await changesSince(FRESH);
    expect(first.changes).toEqual([]);
    expect(first.cursors.msgSeq).toBe(rows[499].seq);
    const m = mail('HOA fine', 'Got a $250 fine from the HOA about my fence.');
    const second = await changesSince(first.cursors);
    expect(second.changes).toHaveLength(1);
    expect(second.changes[0].ref).toBe(`msg:${m.id}`);
  });
});

describe('what the look finds of the memories made since', () => {
  it('a memory created now is a change', async () => {
    const m = await createEntry({ agentId: live.primary, type: 'fact', content: 'The library card renews every two years.' });
    const r = await changesSince(FRESH);
    expect(r.changes).toHaveLength(1);
    expect(r.changes[0].ref).toBe(`vault:${m.id}`);
    expect(r.changes[0].line).toContain('new memory [fact]');
    expect(r.changes[0].line).toContain('The library card renews every two years.');
  });

  it('a replaced memory is shown once, from its new row, beside the words it replaced', async () => {
    const older = await createEntry({ agentId: live.primary, type: 'fact', content: 'The shoot permit is for March 20.' });
    db().prepare('UPDATE vault_entries SET created_at = ? WHERE id = ?').run(sqlTime('-2 days'), older.id);
    const newer = await createEntry({ agentId: live.primary, type: 'fact', content: 'The shoot permit is for March 12.' });
    db().prepare('UPDATE vault_entries SET is_obsolete = 1, superseded_by = ? WHERE id = ?').run(newer.id, older.id);
    const r = await changesSince({ ...FRESH, vaultAt: sqlTime('-1 day') });
    expect(r.changes.map((c) => c.ref)).toEqual([`vault:${newer.id}`]);
    expect(r.changes[0].line).toContain('a memory was replaced: The shoot permit is for March 20.');
    expect(r.changes[0].line).toContain('now: The shoot permit is for March 12.');
  });

  it('two replaced memories in one call each carry their own old and new words, from one lookup', async () => {
    const olderOne = await createEntry({ agentId: live.primary, type: 'fact', content: 'The dentist is on Tuesday.' });
    const olderTwo = await createEntry({ agentId: live.primary, type: 'fact', content: 'The HOA meeting was last week.' });
    for (const id of [olderOne.id, olderTwo.id]) {
      db().prepare('UPDATE vault_entries SET created_at = ? WHERE id = ?').run(sqlTime('-2 days'), id);
    }
    const newerOne = await createEntry({ agentId: live.primary, type: 'fact', content: 'The dentist is on Friday.' });
    const newerTwo = await createEntry({ agentId: live.primary, type: 'fact', content: 'The HOA meeting is next week.' });
    for (const [newer, older] of [[newerOne, olderOne], [newerTwo, olderTwo]] as const) {
      db().prepare('UPDATE vault_entries SET is_obsolete = 1, superseded_by = ? WHERE id = ?').run(newer.id, older.id);
    }
    const prepares = vi.spyOn(db(), 'prepare');
    const r = await changesSince({ ...FRESH, vaultAt: sqlTime('-1 day') });
    expect(prepares.mock.calls.filter((c) => String(c[0]).includes('superseded_by IN ('))).toHaveLength(1);
    const lines = new Map(r.changes.map((c) => [c.ref, c.line]));
    expect([...lines.keys()].sort()).toEqual([`vault:${newerOne.id}`, `vault:${newerTwo.id}`].sort());
    expect(lines.get(`vault:${newerOne.id}`)).toContain('a memory was replaced: The dentist is on Tuesday.');
    expect(lines.get(`vault:${newerOne.id}`)).toContain('now: The dentist is on Friday.');
    expect(lines.get(`vault:${newerTwo.id}`)).toContain('a memory was replaced: The HOA meeting was last week.');
    expect(lines.get(`vault:${newerTwo.id}`)).toContain('now: The HOA meeting is next week.');
  });

  it('two memories sharing one second split across calls on their ids', async () => {
    for (let i = 0; i < 24; i += 1) mail(`Notice ${i}`, `Snippet ${i}`);
    const one = await createEntry({ agentId: live.primary, type: 'fact', content: 'The fence was painted brown last spring.' });
    const two = await createEntry({ agentId: live.primary, type: 'fact', content: 'The lawyer keeps the deed papers.' });
    for (const id of [one.id, two.id]) {
      db().prepare(`UPDATE vault_entries SET created_at = '2026-12-10 12:00:00' WHERE id = ?`).run(id);
    }
    const first = await changesSince(FRESH);
    expect(first.changes).toHaveLength(25);
    expect(first.changes[24].ref).toMatch(/^vault:/);
    const second = await changesSince(first.cursors);
    expect(second.changes).toHaveLength(1);
    expect([`vault:${one.id}`, `vault:${two.id}`]).toContain(second.changes[0].ref);
    expect(second.changes[0].ref).not.toBe(first.changes[24].ref);
  });

  it('a window of hidden memories shows nothing and moves the cursor past five hundred', async () => {
    const hiddenAt = sqlTime('-1 hour');
    const insert = db().prepare('INSERT INTO vault_entries (id, agent_id, content, is_obsolete, created_at) VALUES (?, ?, ?, 1, ?)');
    for (let i = 1; i <= 520; i += 1) {
      insert.run(`hidden-${String(i).padStart(3, '0')}`, live.primary, `A memory hidden for other reasons ${i}.`, hiddenAt);
    }
    const kept = await createEntry({ agentId: live.primary, type: 'fact', content: 'The dentist appointment moved to Thursday.' });
    const first = await changesSince({ ...FRESH, vaultAt: sqlTime('-2 hour') });
    expect(first.changes).toEqual([]);
    expect(first.cursors.vaultAt).toBe(hiddenAt);
    expect(first.cursors.vaultId).toBe('hidden-500');
    const second = await changesSince(first.cursors);
    expect(second.changes).toHaveLength(1);
    expect(second.changes[0].ref).toBe(`vault:${kept.id}`);
    expect(second.changes[0].line).toContain('new memory [fact]');
  });
});

describe("what the look leaves out of the owner's 'do not raise this'", () => {
  it('a covered mail is left out and counted, the rest are labelled from c1, and it is never examined again', async () => {
    const known = knownMail();
    db().prepare(`INSERT INTO raises (id, agent_id, topic, refs, state, why) VALUES ('never-1', ?, 'x', ?, 'never', 'stop')`)
      .run(live.primary, JSON.stringify([`msg:${known.id}`]));
    mail('Another letter', 'The neighbour writes again about the fence.');
    const club = mail('Newsletter', 'Weekly news from the club.', 'club@example.com');
    const first = await changesSince(FRESH);
    expect(first.leftOut).toBe(1);
    expect(first.changes.map((c) => c.ref)).toEqual([`msg:${club.id}`]);
    expect(first.changes[0].label).toBe('c1');
    expect(first.changes[0].line).toContain('[c1]');
    const second = await changesSince(first.cursors);
    expect(second.changes).toEqual([]);
    expect(second.leftOut).toBe(0);
  });
});

describe("what the new mails find of the owner's own guidance", () => {
  it('the first line is the guidance, in the change order, and the label names its message', async () => {
    const { guidance } = await seedGuidance();
    const { changes } = await changesSince(FRESH);
    const { lines, labels } = await relatedLines(live.primary, changes);
    const first = lines[0];
    expect(first, `no related lines: ${JSON.stringify(lines)}`).toBeDefined();
    expect(first).toContain('[m1] (for c1)');
    expect(first).toContain('certified letter');
    expect(first).toContain(renderInstant(GUIDANCE_AT) ?? '');
    expect(labels.m1).toBe(`msg:${guidance.id}`);
  });

  it('one pass served both changes: one search, with two question vectors', async () => {
    await seedGuidance();
    const { changes } = await changesSince(FRESH);
    expect(changes).toHaveLength(2);
    await relatedLines(live.primary, changes);
    expect(vi.mocked(vectorSearchMany)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(vectorSearchMany).mock.calls[0][0]).toHaveLength(2);
  });

  it('no line names the mails themselves, and there are at most 20 lines', async () => {
    const { neighbour, club } = await seedGuidance();
    // 21 owner rows, each with its own tag and an unapproved mail twin: enough distinct hits to exceed the cap.
    for (let i = 1; i <= 21; i += 1) {
      const tag = `cap${String(i).padStart(2, '0')}`;
      insertMessage({
        agentId: live.primary, role: 'user', content: `${tag} note the owner wrote for later.`,
        channel: 'dashboard', senderId: 'owner', authorized: true,
        inboundMeta: JSON.stringify({ channel: 'dashboard', accountKind: 'agent', authorized: true, relation: 'owner' }),
      });
      mail(tag, `${tag} note the owner wrote for later.`, `${tag}@example.com`);
    }
    await runBackfill();
    const { changes } = await changesSince(FRESH);
    const { lines, labels } = await relatedLines(live.primary, changes);
    const named = Object.values(labels);
    expect(named).not.toContain(`msg:${neighbour.id}`);
    expect(named).not.toContain(`msg:${club.id}`);
    const joined = lines.join('\n');
    expect(joined).not.toContain('Got a $250 fine from the HOA about my fence.');
    expect(joined).not.toContain('Weekly news from the club.');
    expect(lines).toHaveLength(20);
  });
});

describe('the page a look writes', () => {
  /** The switch on and the state armed at T0, before a change exists: the first look never replays history. */
  const armed = async (): Promise<void> => {
    setInitiative('on');
    expect(await lookDue(live.at), 'the arming call is never due').toBe(false);
  };
  const lookRows = (): Array<{ content: string }> =>
    db().prepare(`SELECT content FROM messages WHERE agent_id = ? AND origin_intent = 'look'`).all(live.primary) as Array<{ content: string }>;

  it('the page names whose look it is, what changed and what the changes brought back', async () => {
    await armed();
    await seedGuidance();
    nothingOwed();
    vi.setSystemTime(live.at + 50 * 60_000);
    await kickLook();
    const rows = lookRows();
    expect(rows).toHaveLength(1);
    expect(rows[0].content.startsWith('[SOURCE: LOOK, your own look at what changed; not a message from')).toBe(true);
    expect(rows[0].content).toContain('[c1]');
    expect(rows[0].content).toContain('neighbour@example.com');
    expect(rows[0].content).toContain('[m1] (for c1)');
    expect(rows[0].content).toContain('certified letter');
    expect(rows[0].content).toContain('Acting on your own: on.');
  });

  it('the state keeps its own cursors, carries the new ones in flight, and says when the look was', async () => {
    await armed();
    const before = readLookState();
    const { guidance, neighbour, club } = await seedGuidance();
    nothingOwed();
    vi.setSystemTime(live.at + 50 * 60_000);
    await kickLook();
    const after = readLookState();
    expect(after.inFlight?.labels.c1).toBe(`msg:${neighbour.id}`);
    expect(after.inFlight?.labels.m1).toBe(`msg:${guidance.id}`);
    expect(after.inFlight?.cursors.msgSeq).toBe(club.seq);
    expect(after.cursors).toEqual(before.cursors);
    expect(after.lastLookAt).toBe(live.at + 50 * 60_000);
  });

  it('one page wakes the agent once', async () => {
    await armed();
    await seedGuidance();
    nothingOwed();
    vi.setSystemTime(live.at + 50 * 60_000);
    await kickLook();
    expect(vi.mocked(armOwedClock)).toHaveBeenCalledTimes(1);
  });

  it('a second kick right after the first writes nothing', async () => {
    await armed();
    await seedGuidance();
    nothingOwed();
    vi.setSystemTime(live.at + 50 * 60_000);
    await kickLook();
    await kickLook();
    expect(lookRows()).toHaveLength(1);
  });

  it('twenty-six mails bring a page of twenty-five changes', async () => {
    await armed();
    ownerAtT0();
    for (let i = 0; i < 26; i += 1) mail(`Notice ${i}`, `Snippet ${i}`);
    nothingOwed();
    vi.setSystemTime(live.at + 50 * 60_000);
    await kickLook();
    const rows = lookRows();
    expect(rows).toHaveLength(1);
    expect(rows[0].content).toContain('[c25]');
    expect(rows[0].content).not.toContain('[c26]');
  });

  it('nothing changed since the arming: no page, no wake, no state moved', async () => {
    await armed();
    expect(await writeLook(live.at + 50 * 60_000)).toBe(false);
    expect(lookRows()).toEqual([]);
    expect(readLookState().inFlight).toBeNull();
    expect(readLookState().lastLookAt).toBe(live.at);
    expect(vi.mocked(armOwedClock)).not.toHaveBeenCalled();
  });
});

describe('the settle of a look\'s turn', () => {
  /** The bed for one settled look turn: the switch on and the state armed at T0, the caller's changes
   *  seeded, one look written at T0 + 50 min, and the look's own turn recorded: its turns row and
   *  the assistant row that answered it. */
  const bed = async (exitReason: string, seed: () => Promise<void> | void): Promise<{ lookId: string; answerId: string; inFlightMsgSeq: number }> => {
    setInitiative('on');
    expect(await lookDue(live.at), 'the arming call is never due').toBe(false);
    await seed();
    nothingOwed();
    vi.setSystemTime(live.at + 50 * 60_000);
    await kickLook();
    const lookId = (db().prepare(`SELECT id FROM messages WHERE agent_id = ? AND origin_intent = 'look'`).get(live.primary) as { id: string }).id;
    db().prepare(`INSERT INTO turns (agent_id, turn_number, exit_reason, ended_at, answered) VALUES (?, 12, ?, datetime('now'), 0)`).run(live.primary, exitReason);
    const answerId = insertMessage({ agentId: live.primary, role: 'assistant', content: 'All taken care of.', turnNumber: 12 }).id;
    const inFlight = readLookState().inFlight;
    expect(inFlight, 'the look is in flight').not.toBeNull();
    return { lookId, answerId, inFlightMsgSeq: inFlight!.cursors.msgSeq };
  };
  /** The origin_intent of one message row: null when the row carries none. */
  const intentOf = (id: string): string | null =>
    (db().prepare(`SELECT origin_intent FROM messages WHERE id = ?`).get(id) as { origin_intent: string | null } | undefined)?.origin_intent ?? null;

  for (const exitReason of ['no_reply_intended', 'park', 'handoff'] as const) {
    it(`the ending '${exitReason}' promotes the cursors once and leaves the turn's rows out of the main view`, async () => {
      let clubSeq = 0;
      const { lookId, answerId, inFlightMsgSeq } = await bed(exitReason, async () => {
        clubSeq = (await seedGuidance()).club.seq;
      });
      expect(inFlightMsgSeq, 'what was in flight is the second mail').toBe(clubSeq);
      settleLook(live.primary, 12, lookId);
      const after = readLookState();
      expect(after.cursors.msgSeq).toBe(clubSeq);
      expect(after.lastLookAt, 'the settle never touches the last look').toBe(live.at + 50 * 60_000);
      expect(after.inFlight).toBeNull();
      expect(intentOf(lookId)).toBe('look_work');
      expect(intentOf(answerId)).toBe('look_work');
      expect((await changesSince(after.cursors)).changes).toEqual([]);
    });
  }

  it('a preempted look stands its cursors, marks the turn\'s rows and retires its event', async () => {
    let clubSeq = 0;
    const { lookId, answerId, inFlightMsgSeq } = await bed('preempt', async () => {
      clubSeq = (await seedGuidance()).club.seq;
    });
    const before = readLookState();
    settleLook(live.primary, 12, lookId);
    const after = readLookState();
    expect(after.cursors).toEqual(before.cursors);
    expect(after.cursors.msgSeq, 'the standing cursors never moved').toBe(0);
    expect(inFlightMsgSeq, 'what was in flight went un-promoted').toBe(clubSeq);
    expect(after.inFlight).toBeNull();
    expect(intentOf(lookId)).toBe('look_work');
    expect(intentOf(answerId)).toBe('look_work');
    expect((db().prepare(`SELECT swept_at FROM messages WHERE id = ?`).get(lookId) as { swept_at: number | null }).swept_at).not.toBeNull();
  });

  it('a look cut short is never retried as an ordinary engine event', async () => {
    const { lookId } = await bed('provider_error', () => {
      ownerAtT0();
      mail('HOA fine', 'Got a $250 fine from the HOA about my fence.');
    });
    // The hand-back the teardown does: the event row is live again, unclaimed.
    db().prepare(`UPDATE messages SET created_at = unixepoch('now') * 1000 WHERE id = ?`).run(lookId);
    expect(getPendingEngineEvent(live.primary, { pure: true }), 'the cut-short look is deliverable before the settle').not.toBeNull();
    settleLook(live.primary, 12, lookId);
    expect(getPendingEngineEvent(live.primary, { pure: true })).toBeNull();
    expect(db().prepare(
      `SELECT COUNT(*) AS n FROM messages WHERE agent_id = ? AND lane = 'events' AND origin_intent = 'look_work' AND served_by_turn IS NULL AND swept_at IS NULL`,
    ).get(live.primary)).toEqual({ n: 0 });
  });

  for (const exitReason of ['budget', 'provider_error'] as const) {
    it(`a '${exitReason}' ending cut the look short: the next one still waits the gap`, async () => {
      const { lookId } = await bed(exitReason, () => {
        ownerAtT0();
        mail('HOA fine', 'Got a $250 fine from the HOA about my fence.');
      });
      settleLook(live.primary, 12, lookId);
      expect(await lookDue(live.at + 55 * 60_000)).toBe(false);
      expect(await lookDue(live.at + 105 * 60_000)).toBe(true);
    });
  }

  it('a rider of the look\'s turn keeps its intent', async () => {
    const { lookId } = await bed('no_reply_intended', () => {
      ownerAtT0();
      mail('HOA fine', 'Got a $250 fine from the HOA about my fence.');
    });
    const rider = insertMessage({
      agentId: live.primary, role: 'user', content: 'a rider of the turn', lane: 'events', originIntent: 'thrash_gate', turnNumber: 12,
    });
    settleLook(live.primary, 12, lookId);
    expect(intentOf(rider.id)).toBe('thrash_gate');
    expect(intentOf(lookId)).toBe('look_work');
  });

  it('the turn that told the owner on the dashboard keeps its answer row in the main view', async () => {
    const { lookId, answerId } = await bed('no_reply_intended', () => {
      ownerAtT0();
      mail('HOA fine', 'Got a $250 fine from the HOA about my fence.');
    });
    db().prepare(`INSERT INTO raises (id, agent_id, topic, refs, state, channel, why, turn_number)
      VALUES ('r1', ?, 'x', '[]', 'told', 'dashboard', 'the fence fine', 12)`).run(live.primary);
    db().prepare(`UPDATE turns SET answer_message_id = ? WHERE agent_id = ? AND turn_number = 12`).run(answerId, live.primary);
    settleLook(live.primary, 12, lookId);
    expect(intentOf(answerId)).toBeNull();
    expect(intentOf(lookId)).toBe('look_work');
  });

  it('what the look sent stays readable in the outbound ledger after the settle', async () => {
    const { lookId } = await bed('no_reply_intended', () => {
      ownerAtT0();
      mail('HOA fine', 'Got a $250 fine from the HOA about my fence.');
    });
    db().prepare(`INSERT INTO tool_receipts (id, agent_id, tool, tier, verified, basis, sent_text, turn_number)
      VALUES ('rc-1', ?, 'imessage_send', 1, 1, 'provider-id', 'Shoot moved up, OK?', 12)`).run(live.primary);
    settleLook(live.primary, 12, lookId);
    // The rendered block is routing facts only (no sent text by design): the text stays readable on the rows.
    expect(getRecentOutbound(live.primary, 24, 5).some((d) => d.sentText === 'Shoot moved up, OK?')).toBe(true);
    expect(renderRecentOutboundBlock(getRecentOutbound(live.primary, 24, 5)), 'the ledger still names the send').toContain('iMessage');
  });

  it('twenty-six mails: after the settle, the next look starts at the twenty-sixth', async () => {
    const { lookId, inFlightMsgSeq } = await bed('no_reply_intended', () => {
      ownerAtT0();
      for (let i = 0; i < 26; i += 1) mail(`Notice ${i}`, `Snippet ${i}`);
    });
    settleLook(live.primary, 12, lookId);
    const after = readLookState();
    expect(after.cursors.msgSeq).toBe(inFlightMsgSeq);
    const next = await changesSince(after.cursors);
    expect(next.changes).toHaveLength(1);
    expect(next.changes[0].query).toContain('Subject: Notice 25');
  });
});
