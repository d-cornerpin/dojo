// The repair of the message index waits for the write lock. A message saved while it waits is in the index it builds.
import { describe, it, expect, afterAll, vi } from 'vitest';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const h = vi.hoisted(() => ({ db: null as unknown, file: '' }));
vi.mock('../../db/connection.js', () => ({ getDb: () => h.db, getDbPath: () => h.file, closeDb: () => {} }));

import { runMigrations } from '../../db/migrations.js';
import { runFtsRepair } from '../fts-health.js';

const dir = fs.mkdtempSync(path.join(process.env.DOJO_TEST_HOME_ROOT || os.tmpdir(), 'fts-late-row-'));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('a message written as the index repair starts', () => {
  it('is indexed', async () => {
    h.file = path.join(dir, 'dojo.db');
    const db = new Database(h.file);
    h.db = db;
    db.pragma('journal_mode = WAL');
    runMigrations();
    db.prepare("INSERT INTO agents (id, name) VALUES ('a', 'Helper')").run();
    const add = db.prepare("INSERT INTO messages (id, agent_id, lane, role, content, created_at, sent_at) VALUES (?, 'a', 'owner', 'user', ?, 1700000000000, 1700000000000)");
    add.run('m-1', 'the first note');
    db.exec('BEGIN IMMEDIATE');
    add.run('m-2', 'the zebrafish note');
    const repair = runFtsRepair('rebuild', { dbPath: h.file });
    await new Promise((r) => setTimeout(r, 1500));   // the worker is now waiting on the lock
    db.exec('COMMIT');
    expect(await repair).toMatchObject({ ok: true, indexedRows: 2, tableRows: 2 });
    db.close();
  });
});
