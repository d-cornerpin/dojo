// A folder as an export stages it: the database every export holds, plus the given files.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';

/** The two tables an import reads and writes. */
export function emptyDatabase(): Buffer {
  const db = new Database(':memory:');
  db.exec('CREATE TABLE _migrations (name TEXT); CREATE TABLE config (key TEXT PRIMARY KEY, value TEXT)');
  const bytes = db.serialize();
  db.close();
  return bytes;
}

export function stagedExport(files: Record<string, string> = {}): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'staged-'));
  fs.mkdirSync(path.join(dir, 'data'));
  fs.writeFileSync(path.join(dir, 'data', 'dojo.db'), emptyDatabase());
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), text);
  }
  return dir;
}
