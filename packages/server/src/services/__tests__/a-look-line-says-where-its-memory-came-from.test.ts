// Where a look line says what its memory came from: a memory saved after reading outside text names that on
// the plain line and the same-matter line, a re-read line says it too, and a memory the agent saved itself
// keeps the bytes it has always had.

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
    getDbPath: () => p.join((process.env.DOJO_TEST_HOME_ROOT || o.tmpdir()), 'dojo-look-origin', 'dojo.db'),
  };
});
vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn() }));
vi.mock('../../agent/runtime.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()), getAgentRuntime: () => ({ handleMessage: vi.fn() }),
}));
vi.mock('../../agent/v2/owed.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), armOwedClock: vi.fn() }));

import { runMigrations } from '../../db/migrations.js';
import { insertMessage } from '../../memory/message-store.js';
import { createEntry } from '../../vault/store.js';
import { clearPlatformConfigCache } from '../../config/platform.js';
import { changesSince } from '../look/changes.js';
import { readLookState } from '../look/state.js';
import { kickLook, lookDue, relatedLines } from '../look/look.js';
import type { Cursors } from '../look/state.js';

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
/** The owner at the dashboard: this opens a request of its own. */
const ownerRow = () => insertMessage({
  agentId: live.primary, role: 'user', content: 'hello there, a normal message', channel: 'dashboard',
  senderId: 'owner', authorized: true,
  inboundMeta: JSON.stringify({ channel: 'dashboard', accountKind: 'agent', authorized: true, relation: 'owner' }),
});
// T0 shifted inside SQLite: a memory must age against the fake clock's T0, since the arming call reads the
// vault cursor from that same clock, and a date after it would put the memory on the changed section too.
const shiftT0 = (mods: string): string =>
  (db().prepare(`SELECT datetime(?, ?) AS t`).get(new Date(live.at).toISOString().slice(0, 19).replace('T', ' '), mods) as { t: string }).t;
/** The word stub scores one number per word: 1 when the text holds the word, else 0. */
const WORDS = ['permit', 'shoot', 'campaign', 'march', 'booking', 'talent', 'dentist', 'hoa', 'fence', 'lawyer'];
/** The owner's switch, written the way the dashboard writes it. */
const setInitiative = (value: 'on' | 'off'): void => {
  db().prepare(`INSERT OR REPLACE INTO config (key, value) VALUES ('initiative', ?)`).run(value);
};
/** The owner's dashboard row, dated at the fake clock's own T0. */
const ownerAtT0 = (): void => {
  const r = ownerRow();
  db().prepare(`UPDATE messages SET created_at = ?, sent_at = ? WHERE id = ?`).run(live.at, live.at, r.id);
};
/** Every ask the bed opened is closed on a delivered answer of its own; a look waits until the agent owes nothing. */
const nothingOwed = (): void => {
  const asks = db().prepare(`SELECT id FROM work WHERE agent_id = ? AND state <> 'done'`).all(live.primary) as Array<{ id: string }>;
  for (const a of asks) {
    db().prepare(`INSERT INTO deliveries (id, agent_id, turn_number, tool, channel, outcome, created_at)
        VALUES (?, ?, NULL, 'dashboard', 'dashboard', 'delivered', datetime('now'))`).run(`del:${a.id}`, live.primary);
    db().prepare(`UPDATE work SET state = 'done', closed_at = datetime('now'), updated_at = datetime('now'),
        result_delivery_id = ? WHERE id = ?`).run(`del:${a.id}`, a.id);
  }
};
/** The switch on and the state armed at T0, before a change exists. */
const armed = async (): Promise<void> => {
  setInitiative('on');
  expect(await lookDue(live.at), 'the arming call is never due').toBe(false);
};
const lookRows = (): Array<{ content: string }> =>
  db().prepare(`SELECT content FROM messages WHERE agent_id = ? AND origin_intent = 'look'`).all(live.primary) as Array<{ content: string }>;

// The memories the lines are read from. The plain one and its matter mate carry outside words and share one
// matter tag; the agent's own shares no scored word with either, so its line can only come from its own query.
const OUTSIDE_PLAIN = 'Our lawyer says to send a certified letter about the HOA fence fine.';
const OUTSIDE_MATE = 'The permit was countersigned.';
const AGENT_OWN = 'The dentist keeps the receipt folder.';
/** An older outside memory for the re-read: one word the mail's own line carries. */
const OUTSIDE_REREAD = 'The fence gate needs the countersigned repair.';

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

describe('the origin words on a look line', () => {
  it('an outside memory names its origin on the plain line and the same-matter line, an agent memory does not', async () => {
    mail('HOA fine', 'A letter arrived about the case.');
    const outside = await createEntry({
      agentId: live.primary, type: 'fact', content: OUTSIDE_PLAIN, source: 'outside', tags: ['matter:permit-line'],
    });
    const mate = await createEntry({
      agentId: live.primary, type: 'fact', content: OUTSIDE_MATE, source: 'outside', tags: ['matter:permit-line'],
    });
    const own = await createEntry({ agentId: live.primary, type: 'fact', content: AGENT_OWN, source: 'agent' });
    const { changes } = await changesSince(FRESH);
    const { lines, labels } = await relatedLines(live.primary, changes);
    expect(labels.m1, `no plain line: ${JSON.stringify(lines)}`).toBe(`vault:${outside.id}`);
    expect(lines[0]).toContain('[m1]');
    expect(lines[0]).toContain('memory [fact, saved after reading outside text] of');
    expect(lines[0]).toContain(OUTSIDE_PLAIN);
    expect(labels.m2).toBe(`vault:${mate.id}`);
    expect(lines[1]).toContain('[m2]');
    expect(lines[1]).toContain(`(same matter: permit-line, saved after reading outside text) ${OUTSIDE_MATE}`);
    expect(labels.m3).toBe(`vault:${own.id}`);
    expect(lines[2]).toContain('[m3]');
    expect(lines[2]).toContain('memory [fact] of');
    expect(lines[2]).toContain(AGENT_OWN);
    expect(lines[2]).not.toContain('saved after reading outside text');
  });

  it("a re-read line names the origin of an outside memory and keeps an agent memory's bytes", async () => {
    const outside = await createEntry({ agentId: live.primary, type: 'fact', content: OUTSIDE_PLAIN, source: 'outside' });
    const reread = await createEntry({ agentId: live.primary, type: 'fact', content: OUTSIDE_REREAD, source: 'outside' });
    const own = await createEntry({ agentId: live.primary, type: 'fact', content: AGENT_OWN, source: 'agent' });
    for (const e of [outside, reread, own]) {
      db().prepare(`UPDATE vault_entries SET created_at = ? WHERE id = ?`).run(shiftT0('-20 days'), e.id);
    }
    await armed();
    ownerAtT0();
    mail('HOA fine', 'Got a fine from the dentist about the fence.');
    nothingOwed();
    vi.setSystemTime(live.at + 50 * 60_000);
    await kickLook();
    const rows = lookRows();
    expect(rows).toHaveLength(1);
    const lineOf = (words: string): string =>
      rows[0].content.split('\n').find((l) => l.includes(words)) ?? `no line for ${words}`;
    const plain = lineOf(OUTSIDE_PLAIN);
    expect(plain.startsWith('[r')).toBe(true);
    expect(plain).toContain('memory [fact, saved after reading outside text] of');
    const older = lineOf(OUTSIDE_REREAD);
    expect(older.startsWith('[r')).toBe(true);
    expect(older).toContain('memory [fact, saved after reading outside text] of');
    const agent = lineOf(AGENT_OWN);
    expect(agent.startsWith('[r')).toBe(true);
    expect(agent).toContain('memory [fact] of');
    expect(agent).not.toContain('saved after reading outside text');
    const after = readLookState();
    const rLabels = Object.entries(after.inFlight!.labels).filter(([k]) => k.startsWith('r')).map(([, v]) => v);
    expect(new Set(rLabels)).toEqual(new Set([`vault:${outside.id}`, `vault:${reread.id}`, `vault:${own.id}`]));
    expect(after.inFlight!.rereads).toHaveLength(3);
  });
});
