// A download link is checked against where its file points when it is fetched: a link made for a harmless
// file and later pointed at the Dojo's database is not served.

import { describe, it, expect, vi, beforeAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';

const db = new Database(':memory:');
db.exec('CREATE TABLE shared_files (id TEXT PRIMARY KEY, agent_id TEXT, file_path TEXT, filename TEXT, mime_type TEXT, size INTEGER)');
vi.mock('../../db/connection.js', () => ({ getDb: () => db }));

const { homeDir } = await import('../../home.js');
// The real spelling, as a /Users home has: under a linked temp folder a followed link never matches the home.
vi.stubEnv('DOJO_HOME', fs.realpathSync(homeDir()));
const { uploadRouter } = await import('../routes/upload.js');

const DATABASE = 'SQLite format 3\0 CREDENTIAL TABLES';

beforeAll(() => {
  const database = path.join(homeDir(), '.dojo', 'data', 'dojo.db');
  fs.mkdirSync(path.dirname(database), { recursive: true });
  fs.writeFileSync(database, DATABASE);
  const files = path.join(homeDir(), 'files');
  fs.mkdirSync(files, { recursive: true });
  fs.writeFileSync(path.join(files, 'notes.txt'), 'plain notes');
  fs.symlinkSync(path.join(files, 'notes.txt'), path.join(files, 'report.txt'));
  fs.symlinkSync(path.join(files, 'notes.txt'), path.join(files, 'summary.txt'));
  const add = db.prepare('INSERT INTO shared_files VALUES (?, ?, ?, ?, ?, ?)');
  add.run('report', 'a', path.join(files, 'report.txt'), 'report.txt', 'text/plain', 1);
  add.run('summary', 'a', path.join(files, 'summary.txt'), 'summary.txt', 'text/plain', 1);
  add.run('copy', 'a', path.join(files, 'copy.txt'), 'copy.txt', 'text/plain', 1);
  fs.unlinkSync(path.join(files, 'report.txt'));
  fs.symlinkSync(database, path.join(files, 'report.txt'));
  const copy = path.join(path.dirname(database), 'copy.png');
  fs.writeFileSync(copy, 'a copy of the database');
  fs.symlinkSync(copy, path.join(files, 'copy.txt'));
});

describe('a download link repointed at the database', () => {
  it('is not served', async () => {
    const res = await uploadRouter.request('/download/report');
    expect(res.status).toBe(403);
    expect(await res.text()).not.toContain('CREDENTIAL TABLES');
  });

  it('a link pointed at a file directly in the data folder under another name is not served', async () => {
    expect((await uploadRouter.request('/download/copy')).status).toBe(403);
  });

  it('a link still pointing at an ordinary file is served', async () => {
    const res = await uploadRouter.request('/download/summary');
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('plain notes');
  });
});
