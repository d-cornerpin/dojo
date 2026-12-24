// An ended helper's canvas file is no longer watched on the disk, while the canvas itself stays for the owner to open;
// deleting the helper for good removes that too.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import Database from 'better-sqlite3';

const mockDb: { current: Database.Database | null } = { current: null };
vi.mock('../../db/connection.js', () => ({ getDb: () => mockDb.current!, closeDb: vi.fn(), getDbPath: () => ':memory:' }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

import { runMigrations } from '../../db/migrations.js';
import { completeAgent, terminateAgent } from '../spawner.js';
import { getCurrentCanvas, setCurrentCanvas } from '../canvas-state.js';
import { purgeAgentRows } from '../purge.js';

const FILE = '/work/plan.md';
const stored = (id: string): unknown => mockDb.current!.prepare('SELECT value FROM config WHERE key = ?').pluck().get(`current_canvas:${id}`);

beforeEach(() => {
  vi.spyOn(fs, 'watchFile').mockReturnValue({} as fs.StatWatcher);
  vi.spyOn(fs, 'unwatchFile').mockReturnValue(undefined);
  mockDb.current = new Database(':memory:');
  runMigrations();
  mockDb.current.prepare("INSERT INTO agents (id, name, status, classification) VALUES ('killed', 'Killed', 'idle', 'apprentice'), ('finished', 'Finished', 'idle', 'apprentice')").run();
});
afterEach(() => { vi.restoreAllMocks(); mockDb.current?.close(); mockDb.current = null; });

describe("an ended helper's canvas file", () => {
  it.each([
    ['killed', async () => terminateAgent('killed')],
    ['finished', () => completeAgent('finished', 'complete', 'done')],
  ])('%s: the watch ends, the canvas stays until the helper is deleted', async (id, end) => {
    setCurrentCanvas(id, { kind: 'canvas', path: FILE });
    expect(fs.unwatchFile).not.toHaveBeenCalled();
    await end();
    expect(fs.unwatchFile).toHaveBeenCalledTimes(1);
    expect(getCurrentCanvas(id)?.path).toBe(FILE);
    expect(stored(id)).toContain(FILE);
    purgeAgentRows(id);
    expect(stored(id)).toBeUndefined();
  });
});
