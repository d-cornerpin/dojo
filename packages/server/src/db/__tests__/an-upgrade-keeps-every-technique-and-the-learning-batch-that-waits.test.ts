// A Dojo at the state before learned drafts, with techniques and a nightly batch the Trainer has not served yet.
import { it, expect, vi } from 'vitest';
import Database from 'better-sqlite3';
const held = { db: null as Database.Database | null };
vi.mock('../connection.js', () => ({ getDb: () => held.db, getDbPath: () => ':memory:' }));
import { runMigrations, migrationFileNames } from '../migrations.js';

const FILE = '931_technique_learning.sql';
const COLUMNS = "SELECT name, type FROM pragma_table_info(?) ORDER BY name";
const shape = (db: Database.Database) => ['techniques', 'technique_learning_batches'].map((t) => db.prepare(COLUMNS).all(t));

/** Every file before 931 applied by the real runner, 931 and later still owed. */
function dojoBefore(): Database.Database {
  const db = (held.db = new Database(':memory:'));
  db.exec("CREATE TABLE _migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT (datetime('now')))");
  const owed = migrationFileNames().filter((f) => f >= FILE);
  for (const f of owed) db.prepare('INSERT INTO _migrations (name) VALUES (?)').run(f);
  runMigrations();
  for (const f of owed) db.prepare('DELETE FROM _migrations WHERE name = ?').run(f);
  return db;
}

it('keeps every technique as it was, still knows the batch that waits, and ends as a fresh Dojo does', () => {
  const db = dojoBefore();
  db.prepare("INSERT INTO agents (id, name, status) VALUES ('t', 't', 'idle')").run();
  db.prepare("INSERT INTO techniques (id, name, state, directory_path, pinned, imported_from) VALUES ('mine', 'Mine', 'published', '/x', 1, NULL), ('got', 'Got', 'draft', '/y', 0, 'pkg')").run();
  const before = db.prepare('SELECT * FROM techniques').all();
  db.prepare("INSERT INTO messages (id, agent_id, role, content, created_at, source_agent_id, a2a_thread_id) VALUES ('m1', 't', 'user', 'batch', 5, 'system', 'th1')").run();
  db.prepare("INSERT INTO config (key, value) VALUES ('trainer.nightly_batch', ?)").run(JSON.stringify({ messageId: 'm1', lessonsUpTo: null }));
  runMigrations();
  expect(db.prepare('SELECT * FROM techniques').all()).toEqual(before.map((r) => ({ ...(r as object), learned_from: null })));
  expect(db.prepare('SELECT thread_id, items FROM technique_learning_batches').all()).toEqual([{ thread_id: 'th1', items: '[]' }]);
  expect(db.pragma('integrity_check', { simple: true })).toBe('ok');

  const upgraded = shape(db);
  const fresh = (held.db = new Database(':memory:'));
  runMigrations();
  expect(fresh.prepare('SELECT count(*) FROM technique_learning_batches').pluck().get()).toBe(0);
  expect(shape(fresh)).toEqual(upgraded);
});
