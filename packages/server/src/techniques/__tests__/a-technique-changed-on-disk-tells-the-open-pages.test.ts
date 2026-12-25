// Every change to a technique's files, and its deletion, reaches the open pages; a refused update writes nothing.

import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest';
import Database from 'better-sqlite3';
import { Hono } from 'hono';

const env = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const fsx = require('node:fs'); const osx = require('node:os'); const px = require('node:path');
  return { db: null as unknown, home: fsx.mkdtempSync(px.join(osx.tmpdir(), 'tech-events-')) as string, events: [] as Array<{ type: string; data: Record<string, unknown> }> };
});
vi.mock('../../db/connection.js', () => ({ getDb: () => env.db, getDbPath: () => ':memory:', closeDb: vi.fn() }));
vi.mock('../../home.js', () => ({ homeDir: () => env.home }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: (e: { type: string; data: Record<string, unknown> }) => env.events.push(e) }));
vi.mock('../../memory/embeddings.js', () => ({ refreshEmbedding: vi.fn() }));
// The effects facade refuses a path outside an authorized tool call, which a handler called here is not.
vi.mock('../../agent/effects/fs.js', async () => ({ ...(await import('node:fs')) }));

import { runMigrations } from '../../db/migrations.js';
import { clearPlatformConfigCache } from '../../config/platform.js';
import { TECHNIQUES_DIR, createTechnique, getTechnique, getTechniqueDetail } from '../store.js';
import { techniquesRouter } from '../../gateway/routes/techniques.js';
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

const sent = (type: string) => env.events.filter((e) => e.type === type).map((e) => e.data);

describe('a technique changed on disk tells the open pages', () => {
  it('a files-only update dates the technique and sends the update event', async () => {
    const { id } = make('files-only');
    (env.db as Database.Database).prepare("UPDATE techniques SET updated_at = '2000-01-01 00:00:00'").run();
    env.events.length = 0;
    await call('agent-main', 'update_technique', { name: id, files: [{ path: 'a.sh', content: 'x' }] });
    expect(sent('technique:updated')).toEqual([{ id, name: 'files-only', version: 1 }]);
    expect(getTechnique(id)!.updatedAt).not.toBe('2000-01-01 00:00:00');
  });

  it('a file saved from the dashboard does the same', async () => {
    const { id } = make('from-page');
    (env.db as Database.Database).prepare("UPDATE techniques SET updated_at = '2000-01-01 00:00:00'").run();
    env.events.length = 0;
    const res = await new Hono().route('/techniques', techniquesRouter).request(`/techniques/${id}/files/a.sh`, { method: 'PUT', body: JSON.stringify({ content: 'x' }) });
    expect(res.status).toBe(200);
    expect(sent('technique:updated')).toEqual([{ id, name: 'from-page', version: 1 }]);
    expect(getTechnique(id)!.updatedAt).not.toBe('2000-01-01 00:00:00');
  });

  it('the file list hides only the top metadata.json, not one in a sub-folder', () => {
    const { id } = make('nested', { files: [{ path: 'data/metadata.json', content: '{}' }] });
    expect(getTechniqueDetail(id)!.files.map((f) => f.path).filter((p) => p.endsWith('metadata.json'))).toEqual(['data/metadata.json']);
  });

  it('a refused update changes no file and no name', async () => {
    const { id, directoryPath } = make('refused');
    const res = await call('agent-main', 'update_technique', { name: id, display_name: 'New', instructions: '[run](./missing.py)', files: [{ path: 'a.sh', content: 'x' }] });
    expect(res.isError).toBe(true);
    expect(fs.existsSync(path.join(directoryPath, 'a.sh'))).toBe(false);
    expect(getTechnique(id)!.name).toBe('refused');
  });

  it('a download is swapped in the manifest, the instructions and a script in one call', async () => {
    const asset = (destination: string) => ({ version: 1 as const, system_packages: [], language_packages: [], repos: [], models_or_assets: [{ url: 'https://example.com/m', destination }], manual_steps: [] });
    const { id, directoryPath } = make('swap', { instructions: '[model](./old.bin)', dependencies: asset('old.bin') });
    const res = await call('agent-main', 'update_technique', { name: id, instructions: '[model](./new.bin) [run](./run.py)', dependencies: asset('new.bin'), files: [{ path: 'run.py', content: 'x' }] });
    expect(res.isError).toBe(false);
    expect(fs.readFileSync(path.join(directoryPath, 'TECHNIQUE.md'), 'utf-8')).toContain('new.bin');
  });

  it('dependencies sent as null count as not sent', async () => {
    const { id, directoryPath } = make('none');
    const res = await call('agent-main', 'update_technique', { name: id, instructions: '# New steps', dependencies: null });
    expect(res.isError).toBe(false);
    expect(fs.readFileSync(path.join(directoryPath, 'TECHNIQUE.md'), 'utf-8')).toBe('# New steps');
  });

  it.each([
    ['a file without content', { files: [{ path: 'a.sh', content: 'new' }, { path: 'b.sh' }] }],
    ['dependencies that are only a word', { dependencies: 'none' }],
    ['a dependency list that is only a word', { dependencies: { models_or_assets: 'none' } }],
  ])('%s is refused and changes nothing', async (_what, half) => {
    const { id, directoryPath } = make('half', { files: [{ path: 'a.sh', content: 'old' }] });
    const onDisk = () => ['a.sh', 'TECHNIQUE.md', 'dependencies.json'].map((f) => fs.readFileSync(path.join(directoryPath, f), 'utf-8'));
    const before = onDisk();
    const res = await call('agent-main', 'update_technique', { name: id, display_name: 'New', instructions: '# New steps', files: [{ path: 'a.sh', content: 'new' }], ...half });
    expect(res.isError).toBe(true);
    expect(res.content).toMatch(/^Error: /);
    expect(onDisk()).toEqual(before);
    expect(getTechnique(id)!.name).toBe('half');
  });

  it('the instructions sent as a supporting file are refused', async () => {
    const { id, directoryPath } = make('twice');
    const res = await call('agent-main', 'update_technique', { name: id, files: [{ path: './technique.md', content: 'x' }] });
    expect(res.isError).toBe(true);
    expect(fs.readFileSync(path.join(directoryPath, 'TECHNIQUE.md'), 'utf-8')).toContain('Steps.');
  });

  it('a filled placeholder sends the update event', async () => {
    const { id, directoryPath } = make('imported');
    fs.writeFileSync(path.join(directoryPath, 'TECHNIQUE.md'), 'Call {{NEEDS_FROM_USER:HOST}}');
    fs.writeFileSync(path.join(directoryPath, 'IMPORT_MANIFEST.json'), JSON.stringify({ placeholders: [{ label: 'HOST', files: ['TECHNIQUE.md'] }] }));
    env.events.length = 0;
    await call('agent-main', 'technique_set_placeholder', { technique: id, label: 'HOST', value: 'example.com' });
    expect(sent('technique:updated')).toEqual([{ id, name: 'imported', version: 1 }]);
  });

  it('a deleted technique sends its state as deleted', async () => {
    const { id } = make('gone');
    await call('agent-main', 'delete_technique', { name: id });
    expect(sent('technique:state_changed')).toEqual([{ id, name: 'gone', oldState: 'draft', newState: 'deleted' }]);
  });
});
