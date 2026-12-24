// The tables the post-import checks read, with one technique that declares an install.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';

export function boxAfterAnImport(): Database.Database {
  const db = new Database(':memory:');
  db.exec(`CREATE TABLE config (key TEXT PRIMARY KEY, value TEXT);
    CREATE TABLE providers (id TEXT, name TEXT, type TEXT, auth_type TEXT);
    CREATE TABLE techniques (name TEXT, directory_path TEXT);`);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'technique-'));
  fs.writeFileSync(path.join(dir, 'dependencies.json'), JSON.stringify({ system_packages: [{ manager: 'brew', package: 'jq' }] }));
  db.prepare('INSERT INTO techniques VALUES (?, ?)').run('Sorter', dir);
  return db;
}

export const CONTENTS = {
  agents_count: 1, techniques_count: 1, vault_entries_count: 0, providers: [] as string[], ollama_models: [] as string[],
};
