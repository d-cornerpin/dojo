// Data in use from before 3.1.17 stops the start before anything changes; a first install that was cut off
// part-way stands at the same steps, holds no message yet and goes on.
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../connection.js', async () => (await import('../../work/done/__tests__/helpers/done-db.js')).connectionMock());
vi.setConfig({ testTimeout: 120_000 });

import { migrationFileNames, runMigrations } from '../migrations.js';
import { freshDoneDb, doneDb } from '../../work/done/__tests__/helpers/done-db.js';

const applied = (): number => (doneDb().prepare('SELECT COUNT(*) AS c FROM _migrations').get() as { c: number }).c;

/** Every step before 100 has run, as on a box of an old version. */
beforeEach(() => {
  freshDoneDb();
  doneDb().exec("CREATE TABLE _migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT (datetime('now')))");
  const later = migrationFileNames().filter((f) => f >= '100');
  for (const f of later) doneDb().prepare('INSERT INTO _migrations (name) VALUES (?)').run(f);
  runMigrations();
  for (const f of later) doneDb().prepare('DELETE FROM _migrations WHERE name = ?').run(f);
});

describe('data from before 3.1.17', () => {
  it('is refused with the way to go, and no step runs', () => {
    doneDb().prepare("INSERT INTO agents (id, name) VALUES ('a', 'Main')").run();
    doneDb().prepare("INSERT INTO messages (id, agent_id, role, content) VALUES ('m', 'a', 'user', 'hello')").run();
    const before = applied();
    expect(() => runMigrations()).toThrow(/too old .* Update to the latest 3\.5 release first/);
    expect(applied()).toBe(before);
  });

  it('a first install cut off at the same step goes on to the end', () => {
    runMigrations();
    expect(applied()).toBe(migrationFileNames().length);
  });
});
