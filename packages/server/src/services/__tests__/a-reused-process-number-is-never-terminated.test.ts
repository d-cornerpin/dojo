// A `serve` the Dojo started and saw stuck is ended later only while an Ollama still holds the port under that
// number: after it exits, the Mac may give the number to any other program.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
  getDbPath: () => ':memory:',
}));
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

import { runMigrations } from '../../db/migrations.js';
import { upkeep, upkeepSettled } from '../ollama-upkeep.js';
import { upkeepRecord } from '../ollama-version.js';
import { ownerToldOf } from '../../healer/owner-notices.js';
import { ollama, startFakeOllama, stopFakeOllama, fakeMac, LATEST, useOllamaHost } from './fake-mac.js';

beforeEach(async () => {
  mockDb.current = new Database(':memory:');
  runMigrations(mockDb.current);
  const baseUrl = await startFakeOllama();
  ollama.serving = null; ollama.silent = new Set(); ollama.installed = new Set(['nomic-embed-text:latest']);
  mockDb.current.prepare("INSERT INTO providers (id, name, type, base_url, auth_type, is_validated) VALUES ('ollama-local', 'Ollama', 'ollama', ?, 'none', 1)").run(baseUrl);
});
afterEach(async () => {
  await upkeepSettled();
  useOllamaHost(null);
  await stopFakeOllama();
  mockDb.current?.close(); mockDb.current = null;
});

describe('the saved number of a stuck start', () => {
  it('is not signalled once the serve is gone, and Ollama is started again', async () => {
    const mac = fakeMac({ running: null });
    mac.cli = { path: '/usr/local/bin/ollama', version: LATEST }; mac.startMs = Infinity; mac.hasBrewInstalled = false;
    useOllamaHost(mac);
    await upkeep('repair');
    expect(upkeepRecord().starting).toBe('serve');
    mac.running = null;   // the serve exited; its number is another program's now
    mac.startMs = 0;
    await upkeep('repair');
    expect(mac.terms).toEqual([]);
    expect(mac.running).not.toBeNull();
    expect(ownerToldOf('ollama')).toBe(false);
  });
});
