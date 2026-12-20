// The morning after the nightly report, a look with no change and nothing to re-read writes no page: it spends the
// morning-after look, so the same report is not asked about again.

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
import { sqlUtcStamp } from '../../vault/store.js';
import { clearPlatformConfigCache } from '../../config/platform.js';
import { readLookState } from '../look/state.js';
import { kickLook, lookDue } from '../look/look.js';

const db = (): Database.Database => mockDb.current!;
/** The owner at the dashboard: his row opens a request of its own. */
const ownerRow = () => insertMessage({
  agentId: live.primary, role: 'user', content: 'hello there, a normal message', channel: 'dashboard',
  senderId: 'owner', authorized: true,
  inboundMeta: JSON.stringify({ channel: 'dashboard', accountKind: 'agent', authorized: true, relation: 'owner' }),
});
/** The owner's switch, written the way the dashboard writes it. */
const setInitiative = (value: 'on' | 'off'): void => {
  db().prepare(`INSERT OR REPLACE INTO config (key, value) VALUES ('initiative', ?)`).run(value);
};
/** The owner's dashboard row, dated at the fake clock's own moment. */
const ownerAt = (ms: number): void => {
  const r = ownerRow();
  db().prepare(`UPDATE messages SET created_at = ?, sent_at = ? WHERE id = ?`).run(ms, ms, r.id);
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
/** The switch on and the state armed at T0, before a change exists: the first look never replays history. */
const armed = async (): Promise<void> => {
  setInitiative('on');
  expect(await lookDue(live.at), 'the arming call is never due').toBe(false);
};
const lookRows = (): Array<{ content: string }> =>
  db().prepare(`SELECT content FROM messages WHERE agent_id = ? AND origin_intent = 'look' ORDER BY seq`).all(live.primary) as Array<{ content: string }>;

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

describe('a morning-after look with nothing to show', () => {
  it('writes no page, spends the morning-after look, and the same report does not ask again', async () => {
    await armed();
    db().prepare(`INSERT INTO dream_reports (id, report_text, created_at) VALUES ('dream:1', 'Filed the day away.', ?)`)
      .run(sqlUtcStamp(new Date(live.at + 60_000)));
    ownerAt(live.at + 2 * 60_000);
    nothingOwed();
    vi.setSystemTime(live.at + 5 * 60_000);
    await kickLook();
    expect(lookRows()).toHaveLength(0);
    const st = readLookState();
    expect(st.lastFreshEyesAt).toBe(live.at + 5 * 60_000);
    expect(st.lastLookAt).toBe(live.at);
    expect(st.inFlight).toBeNull();
    vi.setSystemTime(live.at + 6 * 60_000);
    expect(await lookDue(Date.now())).toBe(false);
  });
});
