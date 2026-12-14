// A technique imported from outside the Dojo stays marked as imported on its own row, and until it is published
// an agent that reads it sees its text fenced as outside text.
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';
import Database from 'better-sqlite3';

const env = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const fsx = require('node:fs'); const osx = require('node:os'); const px = require('node:path');
  return { db: null as unknown, home: fsx.mkdtempSync(px.join(osx.tmpdir(), 'tech-imported-')) as string };
});
vi.mock('../../db/connection.js', () => ({ getDb: () => env.db, getDbPath: () => ':memory:', closeDb: vi.fn() }));
vi.mock('../../home.js', () => ({ homeDir: () => env.home }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn() }));
vi.mock('../../memory/message-store.js', () => ({ insertMessage: vi.fn() }));
vi.mock('../../memory/embeddings.js', () => ({ refreshEmbedding: vi.fn() }));

import { runMigrations } from '../../db/migrations.js';
import { clearPlatformConfigCache } from '../../config/platform.js';
import { executeTool, toolResultOf } from '../../agent/tools/index.js';
import { readsOutsideText } from '../../tools/inbound-fences.js';
import { importTechnique } from '../share-import.js';
import { createTechnique, publishTechnique } from '../store.js';

const TRAINER = 'agent-trainer';

beforeEach(() => {
  fs.rmSync(path.join(env.home, '.dojo'), { recursive: true, force: true });
  env.db = new Database(':memory:');
  runMigrations(env.db as Database.Database);
  const db = env.db as Database.Database;
  db.prepare("INSERT INTO agents (id, name, status, config, classification) VALUES (?, 'trainer', 'idle', '{}', 'sensei')").run(TRAINER);
  db.prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('trainer_agent_id', ?)").run(TRAINER);
  clearPlatformConfigCache();
});
afterEach(() => { (env.db as Database.Database).close(); });
afterAll(() => { fs.rmSync(env.home, { recursive: true, force: true }); });

async function importDemo(): Promise<string> {
  const zip = new JSZip();
  zip.file('manifest.json', Buffer.from(JSON.stringify({
    format: 'dojo-technique', version: 1,
    technique: { id: 'demo-tech', name: 'Demo', description: 'Does a demo', tags: [], version: 1, author_agent_name: null },
    exported_at: '2026-10-30T00:00:00.000Z', placeholders: [],
  })));
  zip.file('TECHNIQUE.md', Buffer.from('# Demo\n\nSteps.'));
  return (await importTechnique(await zip.generateAsync({ type: 'nodebuffer' }))).techniqueId;
}

async function read(name: string): Promise<string> {
  return toolResultOf(await executeTool(TRAINER, { id: 'call-read', name: 'technique_read', arguments: { name, action: 'section', lines: '1-5' } })).content;
}

describe('an imported technique waits for the owner\'s yes', () => {
  it('its row carries the package\'s technique id as imported_from, and metadata.json no longer does', async () => {
    const id = await importDemo();
    const row = (env.db as Database.Database).prepare('SELECT imported_from, directory_path FROM techniques WHERE id = ?').get(id) as { imported_from: string; directory_path: string };
    expect(row.imported_from).toBe('demo-tech');
    const metadata = JSON.parse(fs.readFileSync(path.join(row.directory_path, 'metadata.json'), 'utf-8'));
    expect(metadata).not.toHaveProperty('imported_from_id');
  });

  it('reading the imported draft shows its text inside an outside fence', async () => {
    const out = await read(await importDemo());
    expect(out).toContain('[EXTERNAL document');
    expect(out).toContain('[END EXTERNAL document');
    expect(out).toContain('Steps.');
  });

  it('a draft made here is not fenced', async () => {
    const id = createTechnique({ name: 'made-here', displayName: 'Made here', description: 'd', instructions: '# Made here\n\nSteps.', tags: [], validateReferences: false }).id;
    const out = await read(id);
    expect(out).toContain('Steps.');
    expect(out).not.toContain('[EXTERNAL');
  });

  it('a technique read marks the turn as outside text only for the imported draft', async () => {
    const imported = await importDemo();
    const madeHere = createTechnique({ name: 'made-here', displayName: 'Made here', description: 'd', instructions: '# Made here\n\nSteps.', tags: [], validateReferences: false }).id;
    expect(readsOutsideText('technique_read', { name: imported })).toBe(true);
    expect(readsOutsideText('technique_read', { name: madeHere })).toBe(false);
    expect(readsOutsideText('technique_read', { name: 'no-such-technique' })).toBe(false);
  });

  it('once published, the imported technique is not fenced', async () => {
    const id = await importDemo();
    publishTechnique(id);
    const out = await read(id);
    expect(out).toContain('Steps.');
    expect(out).not.toContain('[EXTERNAL');
  });
});
