// A skill folder zipped on a Mac (with a __MACOSX sidecar folder and .DS_Store files) imports like the plain folder.
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';
import Database from 'better-sqlite3';

const env = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const fsx = require('node:fs'); const osx = require('node:os'); const px = require('node:path');
  return { db: null as unknown, home: fsx.mkdtempSync(px.join(osx.tmpdir(), 'tech-maczip-')) as string };
});
vi.mock('../../db/connection.js', () => ({ getDb: () => env.db }));
vi.mock('../../home.js', () => ({ homeDir: () => env.home }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn() }));
vi.mock('../../memory/message-store.js', () => ({ insertMessage: vi.fn() }));
vi.mock('../../memory/embeddings.js', () => ({ refreshEmbedding: vi.fn() }));

import { importTechnique } from '../share-import.js';

const db = (): Database.Database => env.db as Database.Database;

beforeEach(() => {
  fs.rmSync(path.join(env.home, '.dojo'), { recursive: true, force: true });
  env.db = new Database(':memory:');
  db().exec(`
    CREATE TABLE techniques (id TEXT PRIMARY KEY, name TEXT, description TEXT, state TEXT, author_agent_id TEXT,
      author_agent_name TEXT, tags TEXT, directory_path TEXT, enabled INTEGER, version INTEGER, usage_count INTEGER,
      build_project_id TEXT, build_squad_id TEXT, created_at TEXT, updated_at TEXT, published_at TEXT, imported_from TEXT);
    CREATE TABLE technique_versions (id TEXT PRIMARY KEY, technique_id TEXT, version_number INTEGER, technique_md TEXT,
      changed_by TEXT, change_summary TEXT, files_snapshot TEXT, created_at TEXT);
  `);
});
afterEach(() => { db().close(); });
afterAll(() => { fs.rmSync(env.home, { recursive: true, force: true }); });

const SKILL = '---\nname: My Skill\ndescription: Does a thing\n---\n\n# My Skill\n\nRun the script.';

async function zipOf(files: Record<string, string>): Promise<Buffer> {
  const zip = new JSZip();
  for (const [p, text] of Object.entries(files)) zip.file(p, Buffer.from(text));
  return zip.generateAsync({ type: 'nodebuffer' });
}

type Row = { id: string; name: string; description: string | null; state: string; directory_path: string; imported_from: string };
const row = (id: string): Row => db().prepare('SELECT * FROM techniques WHERE id = ?').get(id) as Row;

async function expectMySkillWithoutMacEntries(buffer: Buffer): Promise<void> {
  const { techniqueId } = await importTechnique(buffer);
  expect(techniqueId).toBe('my-skill');
  const r = row(techniqueId);
  expect(r.state).toBe('draft');
  expect(r.name).toBe('My Skill');
  expect(fs.readFileSync(path.join(r.directory_path, 'TECHNIQUE.md'), 'utf-8')).toBe(SKILL);
  expect(fs.readFileSync(path.join(r.directory_path, 'scripts', 'run.py'), 'utf-8')).toBe('print(1)');
  // no __MACOSX folder, no .DS_Store, nothing left over: exactly what the skill itself carries
  expect(fs.readdirSync(r.directory_path).sort()).toEqual(['IMPORT_MANIFEST.json', 'TECHNIQUE.md', 'metadata.json', 'scripts']);
}

describe('a skill folder zipped on a Mac imports', () => {
  it('the one top folder wins although the Mac sidecar entries do not share it', async () => {
    await expectMySkillWithoutMacEntries(await zipOf({
      'my-skill/SKILL.md': SKILL,
      'my-skill/scripts/run.py': 'print(1)',
      '__MACOSX/my-skill/._SKILL.md': 'mac details',
      'my-skill/.DS_Store': 'finder junk',
    }));
  });

  it('a root SKILL.md stays the root one next to the Mac sidecar entries', async () => {
    await expectMySkillWithoutMacEntries(await zipOf({
      'SKILL.md': SKILL,
      'scripts/run.py': 'print(1)',
      '__MACOSX/my-skill/._SKILL.md': 'mac details',
      '.DS_Store': 'finder junk',
    }));
  });
});
