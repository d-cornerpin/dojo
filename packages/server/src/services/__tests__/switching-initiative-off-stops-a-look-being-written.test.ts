// The switch can go off while a look is waiting on its page: no page is written and no turn is started.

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
    getDbPath: () => p.join((process.env.DOJO_TEST_HOME_ROOT || o.tmpdir()), 'dojo-look-off', 'dojo.db'),
  };
});
vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn() }));
vi.mock('../../agent/runtime.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()), getAgentRuntime: () => ({ handleMessage: vi.fn() }),
}));
vi.mock('../../agent/v2/owed.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), armOwedClock: vi.fn() }));

import { runMigrations } from '../../db/migrations.js';
import { insertMessage } from '../../memory/message-store.js';
import { clearPlatformConfigCache } from '../../config/platform.js';
import { lookDue, writeLook } from '../look/look.js';

const T0 = new Date('2026-12-10T12:00:00Z').getTime();
const HOUR = 3_600_000;
const MAX = 6 * HOUR;

const db = (): Database.Database => mockDb.current!;
/** The switch, written the way the dashboard writes it. */
const setInitiative = (value: 'on' | 'off'): void => {
  db().prepare(`INSERT OR REPLACE INTO config (key, value) VALUES ('initiative', ?)`).run(value);
};
/** The switch on and the one call that arms: the first look never replays history, so arming is never due. */
const arm = async (): Promise<void> => {
  setInitiative('on');
  expect(await lookDue(T0), 'the arming call is never due').toBe(false);
};
/** A change: one unapproved mail from a sender the Dojo does not know, inserted after the bed armed. */
const change = (): void => {
  insertMessage({
    agentId: live.primary, role: 'user', channel: 'email', senderId: 'neighbour@example.com', authorized: false,
    content: '[SOURCE: GMAIL NOTIFICATION] notice',
    inboundMeta: JSON.stringify({ channel: 'email', accountKind: 'user', authorized: false, sender: 'neighbour@example.com', emailSubject: 'HOA fine', emailSnippet: 'Got a $250 fine from the HOA about my fence.' }),
  });
};
beforeEach(() => {
  const d = new Database(':memory:');
  mockDb.current = d;
  runMigrations();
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

describe('the switch going off under a look', () => {
  it('writes no page', async () => {
    await arm();
    change();
    let asked = 0;
    vi.stubGlobal('fetch', async () => {
      asked += 1;
      setInitiative('off');   // the owner switches it off while the page's search is out
      return { ok: true, status: 200, json: async () => ({ embedding: [1, 0] }), text: async () => '' } as unknown as Response;
    });
    expect(await writeLook(T0 + MAX)).toBe(false);
    expect(asked).toBeGreaterThan(0);
    expect(db().prepare("SELECT COUNT(*) AS n FROM messages WHERE origin_intent = 'look'").get()).toEqual({ n: 0 });
  });
});
