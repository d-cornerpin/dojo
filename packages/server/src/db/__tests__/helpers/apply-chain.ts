// A body stopped part way through the migration chain, recorded the way `runMigrations` records it.

import type Database from 'better-sqlite3';
import { createBaseSchema, migrationFileNames, readMigrationFile } from '../../migrations.js';

export function applyChainUpTo(db: Database.Database, upTo: string): void {
  db.pragma('foreign_keys = OFF');
  createBaseSchema(db);
  db.exec(`CREATE TABLE IF NOT EXISTS _migrations (
    name TEXT PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT (datetime('now')))`);
  for (const f of migrationFileNames()) {
    if (f > upTo) break;
    const sql = readMigrationFile(f);
    db.transaction(() => {
      if (f !== '019_agent_sdk_auth.sql') db.exec(sql);
      db.prepare('INSERT INTO _migrations (name) VALUES (?)').run(f);
    })();
  }
}
