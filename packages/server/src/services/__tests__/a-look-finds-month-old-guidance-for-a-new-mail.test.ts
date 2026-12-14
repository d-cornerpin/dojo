// What the look reads since the last one, and only that: a person's message that opened no request, and a
// helper's final words that started no turn, one list in seq order. Rows that opened a request are examined
// once and passed, and no call examines more than its window. The last block is the page's related lines:
// what the new mails find of the owner's own guidance, in one pass for all of them.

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
import { clearPlatformConfigCache } from '../../config/platform.js';
import { changesSince } from '../look/changes.js';
import { relatedLines } from '../look/look.js';
import { runBackfill } from '../../memory/backfill.js';
import { vectorSearchMany } from '../../memory/vector-search.js';
import { renderInstant } from '../../memory/message-stamp.js';
import type { Cursors } from '../look/state.js';

const FRESH: Cursors = { msgSeq: 0, vaultAt: '', vaultId: '' };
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
/** Every ask the store opened for these rows, as a set of the message ids that opened one. */
const askOpenedFor = (ids: string[]): Set<string> =>
  new Set((db().prepare(`SELECT root_id FROM work WHERE root_kind = 'ask' AND root_id IN (${ids.map(() => '?').join(',')})`)
    .all(...ids) as Array<{ root_id: string }>).map((r) => r.root_id));
/** The word stub scores one number per word: 1 when the text holds the word, else 0.
 *  The cap01..cap21 tags give the cap case 21 mutually orthogonal dimensions, zero-padded so none is a substring of another. */
const WORDS = ['permit', 'shoot', 'campaign', 'march', 'booking', 'talent', 'dentist', 'hoa', 'fence', 'lawyer',
  ...Array.from({ length: 21 }, (_, i) => `cap${String(i + 1).padStart(2, '0')}`)];
/** When the owner's guidance was written: the bed dates it past the fake clock's own day. */
const GUIDANCE_AT = Date.parse('2026-11-10T09:00:00.000Z');

/** The bed the related-line cases share: the owner's guidance and five filler rows of her own, embedded by the
 *  backfill, then the two unapproved mails a look reads. The spy is cleared once the bed is seeded. */
const seedGuidance = async () => {
  ownerRow();   // the owner wrote at T0
  const guidance = insertMessage({
    agentId: live.primary, role: 'user', content: 'Our lawyer says for the HOA fence fine we should send a certified letter citing bylaws section 4.2.',
    channel: 'dashboard', senderId: 'owner', authorized: true,
    inboundMeta: JSON.stringify({ channel: 'dashboard', accountKind: 'agent', authorized: true, relation: 'owner' }),
  });
  db().prepare(`UPDATE messages SET created_at = ?, sent_at = ? WHERE id = ?`).run(GUIDANCE_AT, GUIDANCE_AT, guidance.id);
  const fillerAt = live.at - 3_600_000;
  for (const content of [
    'Remind me to water the garden plants.',
    'What time is the dentist on Friday?',
    'Order more printer paper for the office.',
    'Book a table for dinner on Saturday.',
    'Send the quarterly numbers to the accountant.',
  ]) {
    const row = insertMessage({
      agentId: live.primary, role: 'user', content, channel: 'dashboard', senderId: 'owner', authorized: true,
      inboundMeta: JSON.stringify({ channel: 'dashboard', accountKind: 'agent', authorized: true, relation: 'owner' }),
    });
    db().prepare(`UPDATE messages SET created_at = ?, sent_at = ? WHERE id = ?`).run(fillerAt, fillerAt, row.id);
  }
  await runBackfill();
  const neighbour = mail('HOA fine', 'Got a $250 fine from the HOA about my fence.');
  const club = mail('Newsletter', 'Weekly news from the club.', 'club@example.com');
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
