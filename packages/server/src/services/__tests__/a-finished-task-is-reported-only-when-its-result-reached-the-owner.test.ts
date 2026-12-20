// The finished-work line of a look marks a task `already reported to <owner>` only when the delivery that
// closed it actually reached him. A task closed on a reply to a contact, or on a helper's `a2a` delivery to
// the main agent, told him nothing, and the line must say nothing about a report he never made.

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
    getDbPath: () => p.join((process.env.DOJO_TEST_HOME_ROOT || o.tmpdir()), 'dojo-look-report', 'dojo.db'),
  };
});
vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn() }));
vi.mock('../../agent/runtime.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()), getAgentRuntime: () => ({ handleMessage: vi.fn() }),
}));
vi.mock('../../agent/v2/owed.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), armOwedClock: vi.fn() }));
vi.mock('../../memory/vector-search.js', async (orig) => { const m = await orig<typeof import('../../memory/vector-search.js')>(); return { ...m, vectorSearchMany: vi.fn(m.vectorSearchMany) }; });

import { runMigrations } from '../../db/migrations.js';
import { clearPlatformConfigCache, getOwnerName } from '../../config/platform.js';
import { changesSince } from '../look/changes.js';
import type { Cursors } from '../look/state.js';

const FRESH: Cursors = {
  msgSeq: 0, vaultAt: '', vaultId: '', calendarKeys: null,
  workClosedAt: 0, workId: '', contactAt: '', contactId: '',
};

const db = (): Database.Database => mockDb.current!;

/** The delivery a closed task names: any channel and recipient, as the ledger records them. */
const seedDelivery = (id: string, channel: string, recipient: string | null): void => {
  db().prepare(`INSERT INTO deliveries (id, agent_id, tool, channel, recipient_id, outcome, created_at)
                VALUES (?, ?, 'chat', ?, ?, 'delivered', datetime('now'))`).run(id, live.primary, channel, recipient);
};
/** A done task of the main agent, closed on a delivery of this channel to this recipient. */
const seedTask = (id: string, channel: string, recipient: string | null): void => {
  seedDelivery(`del-${id}`, channel, recipient);
  db().prepare(`
    INSERT INTO work (id, kind, agent_id, requester, root_kind, root_id, state, intent,
                      wakes, closes_thread, title, opened_at, closed_at, updated_at,
                      result_delivery_id, provenance)
    VALUES (?, 'task', ?, 'owner', 'ask', ?, 'done', 'ask', 1, 0, ?, ?, ?, ?, ?, 'live')
  `).run(id, live.primary, `root-${id}`, `File the ${id} papers`, live.at - 60_000, live.at, live.at, `del-${id}`);
};
/** The work line among what a look returned. */
const workLine = (changes: Array<{ ref: string; line: string }>): string =>
  changes.filter((c) => c.ref.startsWith('work:'))[0].line;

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

describe('a finished task is reported only when its result reached the owner', () => {
  it('a task closed on a dashboard delivery says the owner was already told', async () => {
    seedTask('dash', 'dashboard', null);
    const r = await changesSince(FRESH);
    const line = workLine(r.changes);
    expect(line).toContain('task done: File the dash papers');
    expect(line.endsWith(`(already reported to ${getOwnerName()})`)).toBe(true);
  });

  it('a task closed on an imessage to the owner\'s own number says the owner was already told', async () => {
    db().prepare(`INSERT OR REPLACE INTO config (key, value) VALUES ('imessage_approved_senders', ?)`)
      .run(JSON.stringify([{ address: '+15550100', name: 'Owner', is_primary: true }]));
    seedTask('mine', 'imessage', '+15550100');
    const line = workLine((await changesSince(FRESH)).changes);
    expect(line.endsWith(`(already reported to ${getOwnerName()})`)).toBe(true);
  });

  it('a task closed on an imessage to a contact number says nothing was reported', async () => {
    seedTask('text', 'imessage', '+15550142');
    const r = await changesSince(FRESH);
    const line = workLine(r.changes);
    expect(line).toContain('task done: File the text papers');
    expect(line).not.toContain('already reported');
  });

  it('a task closed on an a2a delivery says nothing was reported', async () => {
    seedTask('helper', 'a2a', live.primary);
    const r = await changesSince(FRESH);
    const line = workLine(r.changes);
    expect(line).toContain('task done: File the helper papers');
    expect(line).not.toContain('already reported');
  });
});
