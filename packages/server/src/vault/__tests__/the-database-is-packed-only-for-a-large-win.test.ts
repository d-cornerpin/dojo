// VACUUM stops the whole server while it rewrites the file, so the nightly reclaim runs it only when a large
// real amount of disk would come back, never for a large share of a small file.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const mockDb = { current: null as Database.Database | null };

vi.mock('../../db/connection.js', () => ({ getDb: () => mockDb.current }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn() }));
vi.mock('../../agent/agent-status.js', () => ({ busyWith: () => [] }));

import { reclaimVaultArchiveSpace } from '../disk-reclaim.js';

let dir: string;
let db: Database.Database;
const freePages = () => db.pragma('freelist_count', { simple: true }) as number;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reclaim-'));
  db = new Database(path.join(dir, 'dojo.db'));
  db.exec('CREATE TABLE t (b BLOB); INSERT INTO t VALUES (zeroblob(2000000)); DELETE FROM t;');
  mockDb.current = db;
});

afterEach(() => {
  vi.restoreAllMocks();
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('the nightly disk reclaim', () => {
  it('leaves a mostly empty but small file as it is', () => {
    const before = freePages();
    expect(before).toBeGreaterThan(400);
    reclaimVaultArchiveSpace();
    expect(freePages()).toBe(before);
  });

  it('packs when more than 500 MB would come back', () => {
    // The page counts of a 1.6 GB file with 800 MB free, reported without writing one.
    const real = db.pragma.bind(db);
    const counts: Record<string, number> = { page_count: 400_000, freelist_count: 200_000 };
    vi.spyOn(db, 'pragma').mockImplementation((sql, opts) => counts[sql] ?? real(sql, opts));
    reclaimVaultArchiveSpace();
    vi.restoreAllMocks();
    expect(freePages()).toBe(0);
  });
});
