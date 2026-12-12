// THE FILES LIST SHOWS EACH FILE ONCE, NEWEST FIRST.
//
// The shared-files registry holds one row per delivery, so a file sent three times would be
// listed three times, and a row whose file is gone or refused would still be offered.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { homeDir } from '../../../home.js';

const mockDb: { current: Database.Database | null } = { current: null };
vi.mock('../../../db/connection.js', async () => {
  const os = await import('node:os');
  const p = await import('node:path');
  return {
    getDb: () => {
      if (!mockDb.current) throw new Error('test DB not initialized');
      return mockDb.current;
    },
    closeDb: vi.fn(),
    getDbPath: () => p.join((process.env.DOJO_TEST_HOME_ROOT || os.tmpdir()), 'dojo-files-list', 'dojo.db'),
  };
});

import { runMigrations } from '../../../db/migrations.js';
import { filesRouter } from '../files.js';

interface ListedFile { id: string; filename: string; mimeType: string; size: number; path: string; createdAt: string }
const filesFor = async (agentId: string) => {
  const res = await filesRouter.request(`/${agentId}`);
  return { status: res.status, body: await res.json() as { ok: boolean; error?: string; data?: { files: ListedFile[] } } };
};

beforeEach(() => {
  mockDb.current?.close();
  mockDb.current = new Database(':memory:');
  runMigrations();
});
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

describe('the files list', () => {
  it('lists a path registered three times once, at its newest row', async () => {
    const dir = fs.mkdtempSync(path.join(homeDir(), 'files-'));
    const file = path.join(dir, 'report.md');
    fs.writeFileSync(file, '# report');
    mockDb.current!.prepare('INSERT INTO agents (id, name, status) VALUES (?, ?, ?)').run('main', 'Main', 'idle');
    const add = mockDb.current!.prepare(
      'INSERT INTO shared_files (id, agent_id, file_path, filename, mime_type, size, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    );
    add.run('old', 'main', file, 'report.md', 'text/markdown', 1, '2026-12-01 10:00:00');
    add.run('middle', 'main', file, 'report.md', 'text/markdown', 8, '2026-12-02 10:00:00');
    add.run('new', 'main', file, 'report.md', 'text/markdown', 9, '2026-12-03 10:00:00');

    const { status, body } = await filesFor('main');
    expect(status).toBe(200);
    expect(body.data!.files).toHaveLength(1);
    expect(body.data!.files[0].id).toBe('new');
    expect(body.data!.files[0].createdAt).toBe('2026-12-03 10:00:00');
  });

  it('leaves out a registered path whose file no longer exists', async () => {
    const dir = fs.mkdtempSync(path.join(homeDir(), 'files-'));
    const gone = path.join(dir, 'gone.txt');
    fs.writeFileSync(gone, 'gone');
    fs.unlinkSync(gone);
    mockDb.current!.prepare('INSERT INTO agents (id, name, status) VALUES (?, ?, ?)').run('main', 'Main', 'idle');
    mockDb.current!.prepare(
      'INSERT INTO shared_files (id, agent_id, file_path, filename, mime_type, size, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    ).run('g', 'main', gone, 'gone.txt', 'text/plain', 4, '2026-12-01 10:00:00');

    expect((await filesFor('main')).body.data!.files).toHaveLength(0);
  });

  it('leaves out a file the canvas may not read', async () => {
    const keys = path.join(homeDir(), '.dojo', 'secrets.yaml');
    fs.mkdirSync(path.dirname(keys), { recursive: true });
    fs.writeFileSync(keys, 'jwt_secret: fake');
    mockDb.current!.prepare('INSERT INTO agents (id, name, status) VALUES (?, ?, ?)').run('main', 'Main', 'idle');
    mockDb.current!.prepare(
      'INSERT INTO shared_files (id, agent_id, file_path, filename, mime_type, size, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    ).run('k', 'main', keys, 'secrets.yaml', 'application/octet-stream', 1, '2026-12-01 10:00:00');

    expect((await filesFor('main')).body.data!.files).toHaveLength(0);
  });

  it('lists only the asked agent and refuses an unknown one', async () => {
    const dir = fs.mkdtempSync(path.join(homeDir(), 'files-'));
    const file = path.join(dir, 'mine.txt');
    fs.writeFileSync(file, 'mine');
    mockDb.current!.prepare('INSERT INTO agents (id, name, status) VALUES (?, ?, ?)').run('main', 'Main', 'idle');
    mockDb.current!.prepare('INSERT INTO agents (id, name, status) VALUES (?, ?, ?)').run('other', 'Other', 'idle');
    const add = mockDb.current!.prepare(
      'INSERT INTO shared_files (id, agent_id, file_path, filename, mime_type, size, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    );
    add.run('one', 'main', file, 'mine.txt', 'text/plain', 4, '2026-12-01 10:00:00');
    add.run('two', 'other', file, 'theirs.txt', 'text/plain', 6, '2026-12-01 10:00:00');

    expect((await filesFor('main')).body.data!.files.map((f) => f.id)).toEqual(['one']);
    expect((await filesFor('nobody')).status).toBe(404);
  });

  it('gives the newest 200 of 201 files, newest first', async () => {
    const dir = fs.mkdtempSync(path.join(homeDir(), 'files-'));
    mockDb.current!.prepare('INSERT INTO agents (id, name, status) VALUES (?, ?, ?)').run('main', 'Main', 'idle');
    const add = mockDb.current!.prepare(
      'INSERT INTO shared_files (id, agent_id, file_path, filename, mime_type, size, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    );
    for (let i = 0; i < 201; i++) {
      const file = path.join(dir, `f${String(i).padStart(3, '0')}.txt`);
      fs.writeFileSync(file, 'x');
      // One distinct timestamp per file, so "newest first" has only one answer.
      const stamp = `2026-12-${String(1 + Math.floor(i / 60)).padStart(2, '0')} 10:${String(Math.floor(i % 60)).padStart(2, '0')}:00`;
      add.run(`f${i}`, 'main', file, `f${i}.txt`, 'text/plain', 1, stamp);
    }

    const files = (await filesFor('main')).body.data!.files;
    expect(files).toHaveLength(200);
    expect(files.map((f) => f.id)).toEqual(Array.from({ length: 200 }, (_, i) => `f${200 - i}`));
  });
});
