// One technique_read of a short technique holds its steps; a long one gives the outline only.

import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest';
import Database from 'better-sqlite3';

const env = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const fsx = require('node:fs'); const osx = require('node:os'); const px = require('node:path');
  return { db: null as unknown, home: fsx.mkdtempSync(px.join(osx.tmpdir(), 'tech-short-')) as string };
});
vi.mock('../../db/connection.js', () => ({ getDb: () => env.db, getDbPath: () => ':memory:', closeDb: vi.fn() }));
vi.mock('../../home.js', () => ({ homeDir: () => env.home }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn() }));
vi.mock('../../memory/embeddings.js', () => ({ refreshEmbedding: vi.fn() }));
// The effects facade refuses a path outside an authorized tool call, which a handler called here is not.
vi.mock('../../agent/effects/fs.js', async () => ({ ...(await import('node:fs')) }));

import { runMigrations } from '../../db/migrations.js';
import { clearPlatformConfigCache } from '../../config/platform.js';
import { TECHNIQUES_DIR, createTechnique } from '../store.js';
import { techniqueHandlers } from '../../agent/tools/cat/techniques.js';

beforeEach(() => {
  fs.rmSync(path.join(env.home, '.dojo'), { recursive: true, force: true });
  env.db = new Database(':memory:');
  runMigrations(env.db as Database.Database);
  const db = env.db as Database.Database;
  db.prepare("INSERT INTO agents (id, name, status, config, classification) VALUES ('agent-main', 'main', 'idle', '{}', 'sensei')").run();
  db.prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('primary_agent_id', 'agent-main')").run();
  clearPlatformConfigCache();
  fs.mkdirSync(TECHNIQUES_DIR, { recursive: true });
});
afterEach(() => { (env.db as Database.Database).close(); });
afterAll(() => { fs.rmSync(env.home, { recursive: true, force: true }); });

const read = async (name: string, length: number): Promise<string> => {
  const head = `# ${name}\n\n## Steps\n\n`;
  const { id } = createTechnique({ name, displayName: name, description: 'd', instructions: head + 'x'.repeat(length - head.length), validateReferences: false });
  return ((await techniqueHandlers.technique_read!({ agentId: 'agent-main', args: { name: id } } as never)) as { content: string }).content;
};

describe('a short technique comes whole with its outline', () => {
  it('6,000 characters of steps come with the outline', async () => {
    const out = await read('short', 6000);
    expect(out).toContain('x'.repeat(5000));
    expect(out).toContain('TECHNIQUE.md, whole');
    expect(out).not.toContain('read only the sections you need');
  });

  it('one character more gives the outline only', async () => {
    const out = await read('long', 6001);
    expect(out).not.toContain('x'.repeat(100));
    expect(out).toContain('read only the sections you need');
  });
});
