// A look that waited past its six hours is dropped quietly: its changes come back on the next look, so no
// notice carries the owner's facts into the main conversation. An engine event of any other intent still posts one.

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
    getDbPath: () => p.join((process.env.DOJO_TEST_HOME_ROOT || o.tmpdir()), 'dojo-undelivered-look', 'dojo.db'),
  };
});
vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn() }));
vi.mock('../../agent/runtime.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()), getAgentRuntime: () => ({ handleMessage: vi.fn() }),
}));
vi.mock('../../agent/v2/owed.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), armOwedClock: vi.fn() }));

import { runMigrations } from '../../db/migrations.js';
import { insertEngineEventIfAbsent } from '../../memory/message-store.js';
import { clearPlatformConfigCache } from '../../config/platform.js';
import { expireExhaustedEngineEvents } from '../../agent/v2/counterparty.js';

const db = (): Database.Database => mockDb.current!;
/** The word stub scores one number per word: 1 when the text holds the word, else 0. */
const WORDS = ['permit', 'shoot', 'campaign', 'march', 'booking', 'talent', 'dentist', 'hoa', 'fence', 'lawyer'];

/** An engine event seven hours old, measured against SQLite's own clock: past the six-hour expiry. */
const expiredEvent = (originIntent: string): string => {
  const ev = insertEngineEventIfAbsent({ agentId: live.primary, content: `[SOURCE: ${originIntent.toUpperCase()}] x`, originIntent, work: null });
  expect(ev).not.toBeNull();
  db().prepare(`UPDATE messages SET created_at = (unixepoch('now') - 7 * 3600) * 1000 WHERE id = ?`).run(ev!.id);
  return ev!.id;
};
const noticeCount = (): number =>
  (db().prepare(`SELECT COUNT(*) AS n FROM messages WHERE agent_id = ? AND origin_intent = 'engine_event_expired'`)
    .get(live.primary) as { n: number }).n;

beforeEach(() => {
  const d = new Database(':memory:');
  mockDb.current = d;
  runMigrations();
  d.pragma('foreign_keys = ON');
  d.prepare(`INSERT INTO agents (id, name, status, session_started_at) VALUES (?, 'Agent', 'idle', '1970-01-01')`)
    .run(live.primary);
  d.prepare(`INSERT OR REPLACE INTO config (key, value) VALUES ('primary_agent_id', ?)`).run(live.primary);
  d.prepare("INSERT INTO config (key, value) VALUES ('embedding_config', ?)")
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

describe('an undelivered engine event', () => {
  it('a look that expired is dropped quietly: its changes come back on the next look', () => {
    const id = expiredEvent('look');
    expect(expireExhaustedEngineEvents(live.primary)).toBe(1);
    const swept = db().prepare('SELECT swept_at FROM messages WHERE id = ?').get(id) as { swept_at: string | null };
    expect(swept.swept_at).not.toBeNull();
    expect(noticeCount()).toBe(0);
  });

  it('an engine event of another intent still posts its notice', () => {
    expiredEvent('scheduler');
    expect(expireExhaustedEngineEvents(live.primary)).toBe(1);
    expect(noticeCount()).toBe(1);
  });
});
