// A technique read reports a failure as one and points back by id, pages an over-long line, and lists no engine snapshots as files.

import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest';
import Database from 'better-sqlite3';

const env = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const fsx = require('node:fs'); const osx = require('node:os'); const px = require('node:path');
  return { db: null as unknown, home: fsx.mkdtempSync(px.join(osx.tmpdir(), 'tech-read-')) as string, events: [] as Array<{ type: string; data: Record<string, unknown> }> };
});
vi.mock('../../db/connection.js', () => ({ getDb: () => env.db, getDbPath: () => ':memory:', closeDb: vi.fn() }));
vi.mock('../../home.js', () => ({ homeDir: () => env.home }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: (e: { type: string; data: Record<string, unknown> }) => env.events.push(e) }));
vi.mock('../../memory/embeddings.js', () => ({ refreshEmbedding: vi.fn() }));
// The effects facade refuses a path outside an authorized tool call, which a handler called here is not.
vi.mock('../../agent/effects/fs.js', async () => ({ ...(await import('node:fs')) }));

import { runMigrations } from '../../db/migrations.js';
import { clearPlatformConfigCache } from '../../config/platform.js';
import { TECHNIQUES_DIR, createTechnique, recordTechniqueUse } from '../store.js';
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

describe('a technique read says what is there', () => {
  it('a section that is not there is an error, with no technique banner and no use counted', async () => {
    const { id } = make('plain');
    const res = await call('agent-main', 'technique_read', { name: id, action: 'section', section_name: 'nowhere' });
    expect(res.isError).toBe(true);
    expect(res.content.startsWith('Error: section "nowhere" not found')).toBe(true);
    expect((env.db as Database.Database).prepare('SELECT usage_count AS n FROM techniques WHERE id = ?').get(id)).toEqual({ n: 0 });
  });

  it('a learned technique says so in its banner, whatever part is read; the owner\'s own does not', async () => {
    const learned = make('learned', { learnedFrom: 'batch-1' }), own = make('own');
    for (const args of [{}, { action: 'section', section_name: 'learned' }, { action: 'list_files' }]) {
      const res = await call('agent-main', 'technique_read', { name: learned.id, ...args });
      expect(res.content.split('\n')[0]).toMatch(/The Dojo learned this technique from past work\. It yields to .+ own techniques: where they differ, those come first\.$/);
    }
    expect((await call('agent-main', 'technique_read', { name: own.id })).content).not.toMatch(/learned/);
  });

  it('the help after a missing section names the technique by its id, not a name two can share', async () => {
    const { id } = make('plain', { displayName: 'Shared name' });
    const res = await call('agent-main', 'technique_read', { name: id, action: 'section', section_name: 'nowhere' });
    expect(res.content.match(new RegExp(`technique_read\\(name="${id}"`, 'g'))).toHaveLength(3);
  });

  it('one line over the cap gives its head and how to read the rest, not the same line again', async () => {
    const { id } = make('minified', { files: [{ path: 'min.js', content: 'x'.repeat(13000) }] });
    const res = await call('agent-main', 'technique_read', { name: id, action: 'read_file', file: 'min.js' });
    expect(res.isError).toBe(false);
    expect(res.content).toContain('x'.repeat(12000));
    expect(res.content).toContain('cut -c12001-24000');
    expect(res.content).not.toContain('lines="1-1"');
  });

  it('lists no version snapshots, and keeps a deeper folder of the same name', async () => {
    const { id } = make('snapshots', { files: [{ path: 'docs/versions/api.md', content: 'v' }] });
    const res = await call('agent-main', 'technique_read', { name: id, action: 'list_files' });
    expect(res.content).toContain('docs/versions/api.md');
    expect(res.content).not.toContain('TECHNIQUE_v1');
  });

  it("the search reads an author's own metadata.json in a sub-folder", async () => {
    const { id } = make('nested', { files: [{ path: 'data/metadata.json', content: '{"color": "teal"}' }] });
    const res = await call('agent-main', 'technique_read', { name: id, action: 'search', query: 'teal' });
    expect(res.content).toContain('data/metadata.json:L1');
  });
});
