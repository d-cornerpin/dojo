// When a look may run at all: the one decider. It waits out the owner's own gap, waits until the agent owes
// nothing at all, and asks the one reader whether anything changed since the last look. Arming never replays
// history, and turning the switch off drops a look that never got its turn. The gap has no setting: the two
// constants inside the look are the whole of it.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb: { current: Database.Database | null } = { current: null };
const live = vi.hoisted(() => ({ primary: 'primary' }));

vi.mock('../../db/connection.js', async () => {
  const p = await import('node:path');
  const o = await import('node:os');
  return {
    getDb: () => {
      if (!mockDb.current) throw new Error('test DB not initialized');
      return mockDb.current;
    },
    closeDb: vi.fn(),
    getDbPath: () => p.join((process.env.DOJO_TEST_HOME_ROOT || o.tmpdir()), 'dojo-look-gap', 'dojo.db'),
  };
});
vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn() }));
vi.mock('../../agent/runtime.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()), getAgentRuntime: () => ({ handleMessage: vi.fn() }),
}));
vi.mock('../../agent/v2/owed.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), armOwedClock: vi.fn() }));
vi.mock('../../memory/vector-search.js', async (orig) => { const m = await orig<typeof import('../../memory/vector-search.js')>(); return { ...m, vectorSearchMany: vi.fn(m.vectorSearchMany) }; });

import { runMigrations } from '../../db/migrations.js';
import { insertMessage, insertEngineEventIfAbsent, type Persisted } from '../../memory/message-store.js';
import { askIdForMessage } from '../../work/store.js';
import { getPendingEngineEvent } from '../../agent/v2/counterparty.js';
import { clearPlatformConfigCache } from '../../config/platform.js';
import { changesSince } from '../look/changes.js';
import { readLookState } from '../look/state.js';
import { lookDue, lookGap } from '../look/look.js';

/** The minute the bed arms at, and the two ends of the gap: the owner's floor, and the longest ceiling. */
const T0 = new Date('2026-12-10T12:00:00Z').getTime();
const HOUR = 3_600_000;
const MIN = 45 * 60_000;
const MAX = 6 * HOUR;

const db = (): Database.Database => mockDb.current!;
/** A time as the turns and deliveries tables hold theirs: UTC text to the second. */
const utcText = (ms: number): string => new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
/** The switch, written the way the dashboard writes it. */
const setInitiative = (value: 'on' | 'off'): void => {
  db().prepare(`INSERT OR REPLACE INTO config (key, value) VALUES ('initiative', ?)`).run(value);
};
/** The switch on and the one call that arms: the first look never replays history, so arming is never due. */
const arm = async (): Promise<void> => {
  setInitiative('on');
  expect(await lookDue(T0), 'the arming call is never due').toBe(false);
};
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
/** A helper's final answer, and the response it asks of the agent: an unserved terminal wake, owed a turn. */
const helperWords = () => insertMessage({
  agentId: live.primary, role: 'user', lane: 'a2a', sourceAgentId: 'helper-1', a2aThreadId: 'thread-1',
  a2aIntent: 'ANSWER', a2aRequiresResponse: true, content: 'The permit form is filed.',
});
/** The owner wrote at t and was answered a second later: his dashboard row with its own time moved there, the
 *  agent's reply, and the ask his row opened closed 'done' on a delivered delivery, the way the settlement
 *  authority leaves an answered ask. An ask left open would stand as the agent owing the owner forever, and a
 *  look waits until the agent owes nothing at all, so the gap could never be watched. */
const ownerWroteAt = (t: number): void => {
  const r = ownerRow();
  db().prepare(`UPDATE messages SET created_at = ?, sent_at = ? WHERE id = ?`).run(t, t, r.id);
  const answeredAt = t + 1000;
  const reply = insertMessage({ agentId: live.primary, role: 'assistant', content: 'On it.', channel: 'dashboard' });
  db().prepare(`UPDATE messages SET created_at = ?, sent_at = ? WHERE id = ?`).run(answeredAt, answeredAt, reply.id);
  const deliveryId = `del:${r.id}`;
  db().prepare(`INSERT INTO deliveries (id, agent_id, turn_number, tool, channel, message_id, outcome, created_at)
      VALUES (?, ?, NULL, 'dashboard', 'dashboard', ?, 'delivered', ?)`)
    .run(deliveryId, live.primary, reply.id, utcText(answeredAt));
  db().prepare(`UPDATE work SET state = 'done', closed_at = ?, updated_at = ?, result_delivery_id = ? WHERE id = ?`)
    .run(answeredAt, answeredAt, deliveryId, askIdForMessage(r.id));
};
/** A change: one unapproved mail, inserted after the bed armed. */
const change = (): void => { mail('HOA fine', 'Got a $250 fine from the HOA about my fence.'); };
/** A look event on its way: the store's own insert, then its time set to SQLite's real clock, which the fake
 *  clock cannot move: an event left at the fake T0 has aged past six hours to SQLite and counts as expired. */
const liveLookEvent = (): Persisted => {
  const ev = insertEngineEventIfAbsent({ agentId: live.primary, content: '[SOURCE: LOOK] x', originIntent: 'look', work: null });
  db().prepare(`UPDATE messages SET created_at = unixepoch('now') * 1000 WHERE id = ?`).run(ev!.id);
  return ev!;
};
const eventBornAt = (id: string): number =>
  (db().prepare('SELECT created_at FROM messages WHERE id = ?').get(id) as { created_at: number }).created_at;
const sweptAtOf = (id: string): number | null =>
  (db().prepare('SELECT swept_at FROM messages WHERE id = ?').get(id) as { swept_at: number | null }).swept_at;
/** A turn of the main agent, ended or still running, as the turns table holds its times: UTC text, and a
 *  running turn has no exit reason, as its own check demands: ended_at and exit_reason stand or fall together. */
const turnRow = (turnNumber: number, startedAtMs: number, endedAtMs: number | null, exitReason: string): void => {
  db().prepare(`INSERT INTO turns (agent_id, turn_number, started_at, ended_at, exit_reason, answered) VALUES (?, ?, ?, ?, ?, 0)`)
    .run(live.primary, turnNumber, utcText(startedAtMs),
      endedAtMs === null ? null : utcText(endedAtMs), endedAtMs === null ? null : exitReason);
};
/** A promise whose time has come, and the event that was to wake the agent for it, already claimed by a turn. */
const servedPromiseDue = (dueAt: number): void => {
  db().prepare(`INSERT INTO work (id, kind, agent_id, requester, root_kind, root_id, state, intent, wakes,
      closes_thread, opened_at, updated_at, next_attempt_at, closed_at)
    VALUES ('cmt:due', 'commitment', ?, 'owner', 'none', 'none', 'open', 'promise', 0, 0, ?, ?, ?, NULL)`)
    .run(live.primary, Date.now(), Date.now(), dueAt);
  const ev = insertEngineEventIfAbsent({
    agentId: live.primary, content: '[SOURCE: PROMISE DUE] x', originIntent: 'promise_due',
    work: { taskId: 'cmt:due', runId: null, rootKind: null, rootId: null },
  })!;
  db().prepare('UPDATE messages SET served_by_turn = 1 WHERE seq = ?').run(ev.seq);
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
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(T0);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  mockDb.current?.close();
  mockDb.current = null;
  clearPlatformConfigCache();
});

describe('the look bed', () => {
  it('switched off: nothing is due at any time', async () => {
    change();
    expect(await lookDue(T0)).toBe(false);
    expect(await lookDue(T0 + 3 * HOUR)).toBe(false);
  });

  it('switched off from the start: two calls write no look state', async () => {
    expect(await lookDue(T0)).toBe(false);
    expect(await lookDue(T0 + 60_000)).toBe(false);
    expect(db().prepare(`SELECT 1 FROM config WHERE key = 'look_state'`).get(), 'never armed: nothing saved').toBeUndefined();
  });

  it('the owner wrote at the arming: not due at 44 minutes, due at 46', async () => {
    await arm();
    ownerWroteAt(T0);
    change();
    expect(await lookDue(T0 + MIN - 60_000)).toBe(false);
    expect(await lookDue(T0 + MIN + 60_000), 'the gap has passed').toBe(true);
  });

  it('no change: false at two hours', async () => {
    await arm();
    expect(await lookDue(T0 + 2 * HOUR)).toBe(false);
  });

  it('520 ordinary rows are passed, and the mail that follows them is seen', async () => {
    await arm();
    for (let i = 0; i < 520; i += 1) {
      insertMessage({ agentId: live.primary, role: 'assistant', content: `ordinary reply ${i}`, channel: 'dashboard' });
    }
    // The one read holds at most 500 rows: this first call sees no change and must still pass the rows it examined.
    expect(await lookDue(T0 + MAX + 60_000), '520 ordinary rows hold no change').toBe(false);
    change();
    expect(await lookDue(T0 + MAX + 2 * 60_000), 'the next read starts past the passed rows and sees the mail').toBe(true);
  });

  it('eight hours of silence makes a four hour gap, and that gap is the wait', async () => {
    ownerWroteAt(T0 - 8 * HOUR);
    expect(lookGap(T0)).toBe(4 * HOUR);
    await arm();
    change();
    expect(await lookDue(T0 + 5 * HOUR)).toBe(false);
    expect(await lookDue(T0 + 6 * HOUR + 60_000), 'due once the four hour gap has passed').toBe(true);
  });

  it('three days of silence still asks no more than six hours', () => {
    ownerWroteAt(T0 - 3 * 24 * HOUR);
    expect(lookGap(T0)).toBe(MAX);
  });

  it("a flood of mails does not stretch the owner's silence: the floor stands", () => {
    ownerWroteAt(T0);
    for (let i = 0; i < 40; i += 1) mail(`Notice ${i}`, `Snippet ${i}`);
    expect(lookGap(T0 + 2 * 60_000), 'half of two minutes is under the floor').toBe(MIN);
  });

  it('a person waiting outranks the gap', async () => {
    await arm();
    contactRow();
    change();
    expect(await lookDue(T0 + MAX + 60_000)).toBe(false);
  });

  it("a helper's result about to get its own turn waits for that turn", async () => {
    await arm();
    ownerWroteAt(T0);
    helperWords();
    change();
    expect(await lookDue(T0 + MIN + 60_000)).toBe(false);
  });

  it('turning the switch off drops a look that never got its turn', async () => {
    await arm();
    const ev = liveLookEvent();
    setInitiative('off');
    expect(await lookDue(T0 + 60_000)).toBe(false);
    expect(getPendingEngineEvent(live.primary, { pure: true })).toBeNull();
    expect(sweptAtOf(ev.id), 'the dropped look is swept').not.toBeNull();
  });

  it('a main agent that is not idle is not looked at', async () => {
    await arm();
    ownerWroteAt(T0);
    change();
    db().prepare(`UPDATE agents SET status = 'working' WHERE id = ?`).run(live.primary);
    expect(await lookDue(T0 + MIN + 60_000)).toBe(false);
  });

  it('a live look already waiting: no second one, even after the gap with a change', async () => {
    await arm();
    liveLookEvent();
    change();
    expect(await lookDue(T0 + 60_000)).toBe(false);
    expect(await lookDue(T0 + MAX + 60_000)).toBe(false);
  });

  it('a look event stranded by a Stop does not hold the next look', async () => {
    await arm();
    const ev = liveLookEvent();
    const born = eventBornAt(ev.id);
    turnRow(7, born, born + 60_000, 'stop');
    ownerWroteAt(T0);
    change();
    expect(await lookDue(T0 + MIN + 60_000), 'stranded by the Stop, so not live').toBe(true);
  });

  it('an expired look event does not hold the next look', async () => {
    await arm();
    const ev = liveLookEvent();
    db().prepare(`UPDATE messages SET created_at = (unixepoch('now') - 7 * 3600) * 1000 WHERE id = ?`).run(ev.id);
    change();
    expect(await lookDue(T0 + MAX + 60_000), 'past its six hours, so not live').toBe(true);
  });

  it('a look event an ended turn claimed does not hold the next look', async () => {
    await arm();
    const ev = liveLookEvent();
    db().prepare('UPDATE messages SET served_by_turn = 5 WHERE id = ?').run(ev.id);
    const born = eventBornAt(ev.id);
    turnRow(5, born, born + 60_000, 'terminated');
    change();
    expect(await lookDue(T0 + MAX + 60_000), 'the turn that claimed it has ended, so not live').toBe(true);
  });

  it('a look event a running turn has claimed waits for that turn', async () => {
    await arm();
    const ev = liveLookEvent();
    db().prepare('UPDATE messages SET served_by_turn = 5 WHERE id = ?').run(ev.id);
    turnRow(5, eventBornAt(ev.id), null, 'unknown');
    change();
    expect(await lookDue(T0 + MAX + 60_000)).toBe(false);
  });

  it('switched off and on again a day later: the mails that arrived meanwhile are not changes', async () => {
    await arm();
    setInitiative('off');
    expect(await lookDue(T0 + 60_000), 'the disarming tick').toBe(false);
    mail('Notice A', 'A note that arrived while switched off.');
    mail('Notice B', 'Another note that arrived while switched off.');
    setInitiative('on');
    expect(await lookDue(T0 + 24 * HOUR), 'the first look after re-arming never replays').toBe(false);
    expect((await changesSince(readLookState().cursors)).changes).toEqual([]);
  });

  it('a promise whose time has come waits for its own turn, not for a look', async () => {
    await arm();
    ownerWroteAt(T0);
    change();
    servedPromiseDue(T0 + 60_000);
    expect(await lookDue(T0 + 10 * 60_000)).toBe(false);
    expect(db().prepare(`SELECT seq FROM messages WHERE agent_id = ? AND origin_intent = 'look'`).all(live.primary)).toEqual([]);
  });
});
