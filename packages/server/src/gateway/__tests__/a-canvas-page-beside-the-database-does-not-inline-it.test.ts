// A page served for the canvas (`/download/:id?inline=1`) that sits beside the Dojo's database never carries the
// database, its write-ahead file, or any other file of that folder.

import { describe, it, expect, vi, beforeAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { homeDir } from '../../home.js';

const db = new Database(':memory:');
db.exec('CREATE TABLE shared_files (id TEXT PRIMARY KEY, agent_id TEXT, file_path TEXT, filename TEXT, mime_type TEXT, size INTEGER)');
vi.mock('../../db/connection.js', () => ({ getDb: () => db }));

const { uploadRouter } = await import('../routes/upload.js');

const b64 = (s: string) => Buffer.from(s).toString('base64');

beforeAll(() => {
  const data = path.join(homeDir(), '.dojo', 'data');
  fs.mkdirSync(data, { recursive: true });
  fs.writeFileSync(path.join(data, 'dojo.db'), 'SQLite format 3 MAIN');
  fs.writeFileSync(path.join(data, 'dojo.db-wal'), 'WAL PAGES');
  fs.writeFileSync(path.join(data, 'chart.png'), 'OWN-PIC');
  fs.writeFileSync(path.join(data, 'view.html'), '<img src="dojo.db">\n<img src="dojo.db-wal">\n<img src="chart.png">');
  db.prepare('INSERT INTO shared_files VALUES (?, ?, ?, ?, ?, ?)').run('v1', 'a', path.join(data, 'view.html'), 'view.html', 'text/html', 1);
});

describe('a canvas page beside the database', () => {
  it('does not inline the database', async () => {
    const page = await (await uploadRouter.request('/download/v1?inline=1')).text();
    for (const s of ['SQLite format 3 MAIN', 'WAL PAGES', 'OWN-PIC']) expect(page).not.toContain(b64(s));
  });
});
