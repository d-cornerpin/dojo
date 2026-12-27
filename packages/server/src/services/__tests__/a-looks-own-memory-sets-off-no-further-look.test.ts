// What the agent saves during a look is no change for the next one: quiet days give one look, not a chain.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb: { current: Database.Database | null } = { current: null };

vi.mock('../../db/connection.js', async () => {
  const p = await import('node:path');
  const o = await import('node:os');
  return {
    getDb: () => mockDb.current!,
    closeDb: vi.fn(),
    getDbPath: () => p.join((process.env.DOJO_TEST_HOME_ROOT || o.tmpdir()), 'dojo-look-own-notes', 'dojo.db'),
  };
});
vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn() }));
vi.mock('../../agent/runtime.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()), getAgentRuntime: () => ({ handleMessage: vi.fn() }),
}));
vi.mock('../../agent/v2/owed.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), armOwedClock: vi.fn() }));

import { runMigrations } from '../../db/migrations.js';
import { clearPlatformConfigCache } from '../../config/platform.js';
import { createEntry } from '../../vault/store.js';
import { lookDue, settleLook, writeLook } from '../look/look.js';

const T0 = Date.parse('2026-11-01T09:00:00.000Z');
const HOUR = 3_600_000;
const db = (): Database.Database => mockDb.current!;
/** SQLite's own clock does not follow the faked one, so a memory and a turn are stamped by hand. */
const stamp = (ms: number): string => new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
const remember = async (content: string, ms: number): Promise<void> => {
  const m = await createEntry({ agentId: 'primary', type: 'fact', content });
  db().prepare('UPDATE vault_entries SET created_at = ? WHERE id = ?').run(stamp(ms), m.id);
};

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  db().prepare(`INSERT INTO agents (id, name, status, session_started_at) VALUES ('primary', 'Agent', 'idle', '1970-01-01')`).run();
  db().prepare(`INSERT OR REPLACE INTO config (key, value) VALUES ('primary_agent_id', 'primary')`).run();
  db().prepare(`INSERT OR REPLACE INTO config (key, value) VALUES ('initiative', 'on')`).run();
  clearPlatformConfigCache();
  vi.stubGlobal('fetch', async () => ({ ok: false, status: 500, json: async () => ({}), text: async () => '' }) as unknown as Response);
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

describe('a look that saves a memory', () => {
  it('does not set off the next one in 48 quiet hours', async () => {
    expect(await lookDue(T0)).toBe(false);
    await remember('The shoot permit is for March 12.', T0 + HOUR);
    let looks = 0;
    for (let now = T0 + 7 * HOUR; now <= T0 + 48 * HOUR; now += HOUR) {
      vi.setSystemTime(now);
      if (!(await lookDue(now)) || !(await writeLook(now))) continue;
      looks += 1;
      const page = db().prepare(`SELECT id FROM messages WHERE origin_intent = 'look'`).get() as { id: string };
      db().prepare('UPDATE messages SET served_by_turn = ? WHERE id = ?').run(looks, page.id);
      await remember(`Looked at the permit, note ${looks}.`, now + 1000);
      db().prepare(`INSERT INTO turns (agent_id, turn_number, started_at, ended_at, exit_reason, answered)
        VALUES ('primary', ?, ?, ?, 'no_reply_intended', 0)`).run(looks, stamp(now), stamp(now + 2000));
      settleLook('primary', looks, page.id);
    }
    expect(looks).toBe(1);
  });
});
