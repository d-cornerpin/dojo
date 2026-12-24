// A helper with no squad cannot load an unpublished technique, and its list leaves out one switched off.

import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest';
import Database from 'better-sqlite3';

const env = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const fsx = require('node:fs'); const osx = require('node:os'); const px = require('node:path');
  return { db: null as unknown, home: fsx.mkdtempSync(px.join(osx.tmpdir(), 'tech-offered-')) as string, events: [] as Array<{ type: string; data: Record<string, unknown> }> };
});
vi.mock('../../db/connection.js', () => ({ getDb: () => env.db, getDbPath: () => ':memory:', closeDb: vi.fn() }));
vi.mock('../../home.js', () => ({ homeDir: () => env.home }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: (e: { type: string; data: Record<string, unknown> }) => env.events.push(e) }));
vi.mock('../../memory/embeddings.js', () => ({ refreshEmbedding: vi.fn() }));
// The effects facade refuses a path outside an authorized tool call, which a handler called here is not.
vi.mock('../../agent/effects/fs.js', async () => ({ ...(await import('node:fs')) }));

import { runMigrations } from '../../db/migrations.js';
import { clearPlatformConfigCache } from '../../config/platform.js';
import { TECHNIQUES_DIR, createTechnique, updateTechnique } from '../store.js';
import { techniqueHandlers } from '../../agent/tools/cat/techniques.js';

beforeEach(() => {
  fs.rmSync(path.join(env.home, '.dojo'), { recursive: true, force: true });
  env.db = new Database(':memory:');
  runMigrations(env.db as Database.Database);
  const db = env.db as Database.Database;
  db.prepare("INSERT INTO agents (id, name, status, config, classification) VALUES ('agent-main', 'main', 'idle', '{}', 'sensei')").run();
  db.prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('primary_agent_id', 'agent-main')").run();
  db.prepare("INSERT INTO agents (id, name, status, config, classification) VALUES ('agent-helper', 'helper', 'idle', '{}', 'apprentice')").run();
  clearPlatformConfigCache();
  fs.mkdirSync(TECHNIQUES_DIR, { recursive: true });
  env.events.length = 0;
});
afterEach(() => { (env.db as Database.Database).close(); });
afterAll(() => { fs.rmSync(env.home, { recursive: true, force: true }); });

const make = (name: string, extra: Partial<Parameters<typeof createTechnique>[0]> = {}) =>
  createTechnique({ name, displayName: name, description: 'd', instructions: `# ${name}\n\nSteps.`, validateReferences: false, ...extra });
const call = (agentId: string, name: keyof typeof techniqueHandlers, args: Record<string, unknown>) =>
  techniqueHandlers[name]!({ agentId, args } as never) as Promise<{ content: string; isError: boolean }>;

describe('an agent is offered only what it may use', () => {
  it('a helper in no squad cannot load a draft that no squad is building', async () => {
    const { id } = make('unpublished');
    const res = await call('agent-helper', 'use_technique', { name: id });
    expect(res.isError).toBe(true);
    expect(res.content).toContain('is not available (state: draft)');
  });

  it('a technique switched off is listed to the main agent and not to the helper', async () => {
    const { id } = make('switched-off', { publish: true });
    updateTechnique(id, { enabled: false });
    expect((await call('agent-helper', 'list_techniques', {})).content).toBe('No techniques available. Try include_drafts=true to see drafts (Sensei only).');
    expect((await call('agent-main', 'list_techniques', {})).content).toContain(id);
  });
});
