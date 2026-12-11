// A page served for the canvas (`/download/:id?inline=1`) that names files in the Dojo's data folder never carries
// the database, its write-ahead file, or any other file of that folder.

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
  fs.writeFileSync(path.join(data, '..', 'view.html'), '<p>Quarterly view</p>\n<img src="data/dojo.db">\n<img src="data/dojo.db-wal">\n<img src="data/chart.png">');
  db.prepare('INSERT INTO shared_files VALUES (?, ?, ?, ?, ?, ?)').run('v1', 'a', path.join(data, '..', 'view.html'), 'view.html', 'text/html', 1);
});

describe('a canvas page naming the database', () => {
  it('does not inline the database', async () => {
    const res = await uploadRouter.request('/download/v1?inline=1');
    const page = await res.text();
    expect(res.status).toBe(200);
    expect(page).toContain('Quarterly view');
    for (const s of ['SQLite format 3 MAIN', 'WAL PAGES', 'OWN-PIC']) expect(page).not.toContain(b64(s));
  });
});
