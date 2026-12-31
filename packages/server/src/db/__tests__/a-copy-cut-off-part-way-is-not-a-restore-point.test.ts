// The copy taken before an upgrade takes a restore point's name only once it is whole.

import { describe, it, expect, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ensurePreChainBackup } from '../migration-backup.js';

const scratch = fs.mkdtempSync(path.join(process.env.DOJO_TEST_HOME_ROOT || os.tmpdir(), 'dojo-cut-copy-'));
const backups = path.join(scratch, 'backups');
const FILES = ['001_first.sql', '002_second.sql'];
const PENDING = ['002_second.sql'];

afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(scratch, { recursive: true, force: true });
});

describe('a copy cut off part way', () => {
  it('leaves nothing that passes for a restore point, and the next copy clears the leftover', () => {
    const db = new Database(path.join(scratch, 'dojo.db'));
    db.exec('CREATE TABLE config (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT)');
    // Half a file is on disk when the copy stops: what a killed process leaves behind.
    vi.spyOn(db, 'exec').mockImplementationOnce((sql: string) => {
      const file = /'(.*)'/.exec(sql)![1];
      fs.writeFileSync(file, 'half a database');
      fs.writeFileSync(`${file}-journal`, '');
      throw new Error('cut off');
    });

    expect(() => ensurePreChainBackup(db, FILES, PENDING)).toThrow();
    expect(fs.readdirSync(backups).filter((f) => f.endsWith('.db'))).toEqual([]);

    const whole = ensurePreChainBackup(db, FILES, PENDING);
    expect(fs.readdirSync(backups)).toEqual([path.basename(whole!)]);
    db.close();
  });
});
