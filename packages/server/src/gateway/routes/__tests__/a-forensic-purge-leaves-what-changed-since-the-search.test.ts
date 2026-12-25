// A purge deletes an item only while it still holds the searched words.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../../db/connection.js', () => ({
  getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
  getDbPath: () => ':memory:',
}));
vi.mock('../../ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

import { runMigrations } from '../../../db/migrations.js';
import { memoryRouter } from '../memory.js';

const db = (): Database.Database => mockDb.current!;
const purge = async (items = [{ kind: 'scratchpad', id: 'a1' }]) => (await memoryRouter.request('/forensic-purge', {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ q: 'old plan', items }),
})).json() as Promise<{ data: { deleted: number; results: Array<{ deleted: boolean; error?: string }> } }>;
const notes = () => (db().prepare("SELECT json_extract(config, '$.scratchpad') AS s FROM agents WHERE id = 'a1'").get() as { s: string | null }).s;
const write = (text: string) => db().prepare("UPDATE agents SET config = json_set(config, '$.scratchpad', ?) WHERE id = 'a1'").run(text);

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  db().prepare("INSERT INTO agents (id, name, status, config) VALUES ('a1', 'a1', 'idle', '{}')").run();
});
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

describe('a forensic purge', () => {
  it('clears notes that still hold the words', async () => {
    write('the OLD PLAN');
    expect((await purge()).data.results[0].deleted).toBe(true);
    expect(notes()).toBeNull();
  });

  it('leaves notes rewritten since the search, and says so', async () => {
    write('a new plan');
    expect((await purge()).data.results[0]).toMatchObject({ deleted: false, error: 'changed since the search' });
    expect(notes()).toBe('a new plan');
  });

  it('counts an earlier version that went with its correction as deleted', async () => {
    const add = db().prepare("INSERT INTO vault_entries (id, agent_id, type, content, superseded_by) VALUES (?, 'a1', 'fact', 'the old plan', ?)");
    add.run('now', null);
    add.run('before', 'now');
    const { data } = await purge([{ kind: 'vault', id: 'now' }, { kind: 'vault', id: 'before' }]);
    expect(data.deleted).toBe(2);
    expect(db().prepare('SELECT COUNT(*) FROM vault_entries').pluck().get()).toBe(0);
  });
});
