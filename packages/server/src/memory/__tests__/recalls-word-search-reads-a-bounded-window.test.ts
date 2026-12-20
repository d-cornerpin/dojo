// When the embedder does not answer, recall's word search ranks only the agent's newest rows (above the floor),
// like the other word searches, never the whole history.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => {
    if (!mockDb.current) throw new Error('test DB not initialized');
    return mockDb.current;
  },
  getDbPath: () => ':memory:',
  closeDb: vi.fn(),
}));
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => undefined }));
const floor = { value: 0 };
vi.mock('../search-bounds.js', async (orig) => ({
  ...(await orig<typeof import('../search-bounds.js')>()),
  agentMessagesFloor: () => floor.value,
}));

import { runMigrations } from '../../db/migrations.js';
import { retrieveByMeaning } from '../recall-lane.js';

const AGENT = 'agent-words';
let tmpDir: string;
const db = (): Database.Database => mockDb.current!;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join((process.env.DOJO_TEST_HOME_ROOT || os.tmpdir()), 'dojo-fts-window-'));
  mockDb.current = new Database(path.join(tmpDir, 'dojo.db'));
  mockDb.current.pragma('foreign_keys = ON');
  runMigrations();
  db().prepare("INSERT INTO agents (id, name, status) VALUES (?, 'Desk', 'idle')").run(AGENT);
  const insert = db().prepare('INSERT INTO messages (id, agent_id, role, lane, content, created_at) VALUES (?, ?, ?, ?, ?, ?)');
  insert.run('msg-older', AGENT, 'user', 'owner', 'The harbor permit is filed.', Date.now() - 2 * 86_400_000);
  insert.run('msg-newer', AGENT, 'user', 'owner', 'The harbor permit was renewed.', Date.now() - 86_400_000);
});

afterEach(() => {
  mockDb.current?.close();
  mockDb.current = null;
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

const wordHits = async (): Promise<string[]> =>
  (await retrieveByMeaning(AGENT, [{ text: 'harbor permit', embedding: null }], {
    kinds: ['message'], includeVault: false, excludeIds: new Set(), perQuery: { message: 8, summary: 2, vault: 6 },
  }))[0].msgHits.map((h) => h.sourceId).sort();

describe("recall's word search reads a bounded window", () => {
  it('rows at or under the floor are never ranked', async () => {
    floor.value = (db().prepare("SELECT seq FROM messages WHERE id = 'msg-older'").get() as { seq: number }).seq;
    expect(await wordHits()).toEqual(['msg-newer']);
  });

  it('with a floor of 0 every matching row is found', async () => {
    floor.value = 0;
    expect(await wordHits()).toEqual(['msg-newer', 'msg-older']);
  });
});
