// The canvas gets the file's addresses with its time of change in them, so a changed picture is never
// the browser's kept copy.
import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { homeDir } from '../../home.js';

const db = new Database(':memory:');
db.exec('CREATE TABLE shared_files (id TEXT PRIMARY KEY, file_path TEXT, filename TEXT, mime_type TEXT)');
vi.mock('../../db/connection.js', () => ({ getDb: () => db }));

const { uploadRouter } = await import('../routes/upload.js');

const addresses = async () => {
  const res = await uploadRouter.request('/describe/p');
  const { data } = await res.json() as { data: { inlineUrl: string; downloadUrl: string } };
  return [data.inlineUrl, data.downloadUrl];
};

describe('a file changed at the same path', () => {
  it('has new addresses, and they still serve it', async () => {
    const file = path.join(homeDir(), 'plan.svg');
    fs.writeFileSync(file, '<svg>old</svg>');
    fs.utimesSync(file, new Date(1000), new Date(1000));
    db.prepare('INSERT INTO shared_files VALUES (?, ?, ?, ?)').run('p', file, 'plan.svg', 'image/svg+xml');
    const before = await addresses();
    fs.writeFileSync(file, '<svg>new</svg>');
    const after = await addresses();
    expect(after[0]).not.toBe(before[0]);
    expect(after[1]).not.toBe(before[1]);
    const served = await uploadRouter.request(after[0].replace('/api/upload', ''));
    expect(await served.text()).toBe('<svg>new</svg>');
  });
});
