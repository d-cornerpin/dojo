// An update puts a Dojo whose setup is finished in Daylight once, unless it already wears one of the two shades.
import { afterEach, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb: { current: Database.Database | null } = { current: null };
vi.mock('../connection.js', () => ({ getDb: () => mockDb.current!, closeDb: vi.fn() }));

import { runMigrations } from '../migrations.js';

afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

const theme = () => mockDb.current!.prepare("SELECT value FROM config WHERE key = 'theme'").pluck().get();

/** A database from before the two shades, then the update. */
function update(saved?: string) {
  const db = mockDb.current = new Database(':memory:');
  runMigrations();
  db.exec("DELETE FROM _migrations WHERE name LIKE '929%'; INSERT OR REPLACE INTO config (key, value) VALUES ('setup_completed', 'true')");
  if (saved) db.prepare("INSERT INTO config (key, value) VALUES ('theme', ?)").run(saved);
  runMigrations();
}

it('names no shade for a new Dojo', () => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  expect(theme()).toBeUndefined();
});

it.each([
  [undefined, 'daylight'],
  ['kiln', 'daylight'],
  ['midnight', 'midnight'],
])('takes a finished Dojo from %s to %s', (saved, shown) => {
  update(saved);
  expect(theme()).toBe(shown);
});

it('leaves a later choice alone at the next start', () => {
  update();
  mockDb.current!.exec("UPDATE config SET value = 'midnight' WHERE key = 'theme'");
  runMigrations();
  expect(theme()).toBe('midnight');
});
