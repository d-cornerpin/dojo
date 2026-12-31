// Reading a draft to check it leaves its use count alone; the read is still on record, and the published one counts.

import fs from 'node:fs';
import { it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest';
import Database from 'better-sqlite3';

const env = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const fsx = require('node:fs'); const osx = require('node:os'); const px = require('node:path');
  return { db: null as unknown, home: fsx.mkdtempSync(px.join(osx.tmpdir(), 'draft-read-')) as string };
});
vi.mock('../../db/connection.js', () => ({ getDb: () => env.db, getDbPath: () => ':memory:', closeDb: vi.fn() }));
vi.mock('../../home.js', () => ({ homeDir: () => env.home }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn() }));
vi.mock('../../memory/embeddings.js', () => ({ refreshEmbedding: vi.fn() }));
// The effects facade refuses a path outside an authorized tool call, which a handler called here is not.
vi.mock('../../agent/effects/fs.js', async () => ({ ...(await import('node:fs')) }));

import { runMigrations } from '../../db/migrations.js';
import { clearPlatformConfigCache } from '../../config/platform.js';
import { TECHNIQUES_DIR, createTechnique, publishTechnique } from '../store.js';
import { techniquesRouter } from '../../gateway/routes/techniques.js';
import { techniqueHandlers } from '../../agent/tools/cat/techniques.js';

const db = () => env.db as Database.Database;

beforeEach(() => {
  env.db = new Database(':memory:');
  runMigrations(db());
  db().prepare("INSERT INTO agents (id, name, status, config, classification) VALUES ('agent-main', 'main', 'idle', '{}', 'sensei')").run();
  db().prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('primary_agent_id', 'agent-main')").run();
  clearPlatformConfigCache();
  fs.mkdirSync(TECHNIQUES_DIR, { recursive: true });
});
afterEach(() => { db().close(); });
afterAll(() => { fs.rmSync(env.home, { recursive: true, force: true }); });

it('a read of a draft is recorded but neither counted nor listed as a use; a read of the published one is both', async () => {
  const { id } = createTechnique({ name: 'summary', displayName: 'summary', description: 'd', instructions: '# summary\n\nSteps.', validateReferences: false });
  const read = () => techniqueHandlers.technique_read!({ agentId: 'agent-main', args: { name: id } } as never);
  const listed = async () => ((await (await techniquesRouter.request(`/${id}/usage`)).json()) as { data: { uses: unknown[] } }).data.uses.length;
  const counted = () => db().prepare('SELECT usage_count AS n, last_used_at AS last FROM techniques WHERE id = ?').get(id);

  await read();
  expect(counted()).toEqual({ n: 0, last: null });
  expect(db().prepare('SELECT COUNT(*) AS n FROM technique_usage WHERE technique_id = ?').get(id)).toEqual({ n: 1 });
  expect(await listed()).toBe(0);
  db().prepare("UPDATE technique_usage SET used_at = datetime('now', '-1 hour')").run();

  publishTechnique(id);
  await read();
  expect(counted()).toEqual({ n: 1, last: expect.any(String) });
  expect(await listed()).toBe(1);
});
