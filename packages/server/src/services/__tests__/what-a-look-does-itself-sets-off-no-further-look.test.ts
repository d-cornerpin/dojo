// What the agent does during a look is no change for the next one: quiet days give one look, not a chain. What the
// owner does in the same minute is one.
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
import { createContact, updateContact } from '../../contacts/store.js';
import { createProject } from '../../tracker/schema.js';
import { transition } from '../../work/store.js';
import { settleProject } from '../../work/done/project-state.js';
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

/** How many looks 48 quiet hours after one piece of news give, `during` being done inside each. */
const looksGiven = async (during: (look: number, ms: number) => void | Promise<void>): Promise<number> => {
  let looks = 0;
  expect(await lookDue(T0)).toBe(false);
  await remember('The shoot permit is for March 12.', T0 + HOUR);
  for (let now = T0 + 7 * HOUR; now <= T0 + 48 * HOUR; now += HOUR) {
    vi.setSystemTime(now);
    if (!(await lookDue(now)) || !(await writeLook(now))) continue;
    looks += 1;
    const page = db().prepare(`SELECT id FROM messages WHERE origin_intent = 'look'`).get() as { id: string };
    db().prepare('UPDATE messages SET served_by_turn = ? WHERE id = ?').run(looks, page.id);
    vi.setSystemTime(now + 1000);
    await during(looks, now + 1000);
    db().prepare(`INSERT INTO turns (agent_id, turn_number, started_at, ended_at, exit_reason, answered)
      VALUES ('primary', ?, ?, ?, 'no_reply_intended', 0)`).run(looks, stamp(now), stamp(now + 2000));
    settleLook('primary', looks, page.id);
  }
  return looks;
};

/** A contact edited by `by`; its stamp is set by hand, as a memory's is. */
const editContact = (by: string | null, look: number, ms: number): void => {
  updateContact('c1', { notes: `Note ${look}` }, by);
  db().prepare(`UPDATE contacts SET updated_at = ? WHERE id = 'c1'`).run(`${stamp(ms)}.400`);
};
const knowContact = (): void => {
  const c = createContact({ displayName: 'Film Office' }, null);
  db().prepare(`UPDATE contacts SET id = 'c1', created_at = ?, updated_at = ? WHERE id = ?`).run(stamp(T0 - HOUR), stamp(T0 - HOUR), c.id);
};
/** A project of the agent's with one task, opened now. */
const project = (n: number): { projectId: string; taskIds: string[] } => createProject({
  title: `Permit ${n}`, level: 1, createdBy: 'primary', tasks: [{ title: `Ask about the permit ${n}`, assignedTo: 'primary' }],
  origin: { kind: null, sourceMessageId: null, turn: null, convKey: null },
});
const callOff = (id: string, by: 'agent' | 'owner'): void => {
  expect(transition(id, { to: 'abandoned', by, actorId: by === 'owner' ? 'user' : 'primary', claim: 'decided', reason: 'no longer needed' }).kind).toBe('applied');
};

describe('what a look does itself sets off no further look in 48 quiet hours', () => {
  it('a memory it saved', async () => {
    expect(await looksGiven((n, ms) => remember(`Looked at the permit, note ${n}.`, ms))).toBe(1);
  });
  it('a contact it edited', async () => {
    knowContact();
    expect(await looksGiven((n, ms) => editContact('primary', n, ms))).toBe(1);
  });
  it('a task it closed, and the project that ended with it', async () => {
    expect(await looksGiven((n) => {
      const { projectId, taskIds } = project(n);
      callOff(taskIds[0], 'agent');
      expect(settleProject(projectId)).toBe(true);
    })).toBe(1);
  });
});

describe('what the owner does while a look runs sets off the next one', () => {
  it('a contact he edited', async () => {
    knowContact();
    expect(await looksGiven((n, ms) => { if (n === 1) editContact(null, n, ms); })).toBe(2);
  });
  it('a task he called off', async () => {
    expect(await looksGiven((n) => { if (n === 1) callOff(project(n).taskIds[0], 'owner'); })).toBe(2);
  });
});
