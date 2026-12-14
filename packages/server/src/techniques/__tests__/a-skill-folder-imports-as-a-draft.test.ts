// A zipped skill folder (a SKILL.md with a name in its header, plus its files) imports as an imported draft technique.
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';
import Database from 'better-sqlite3';

const env = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const fsx = require('node:fs'); const osx = require('node:os'); const px = require('node:path');
  return { db: null as unknown, home: fsx.mkdtempSync(px.join(osx.tmpdir(), 'tech-skill-')) as string };
});
vi.mock('../../db/connection.js', () => ({ getDb: () => env.db }));
vi.mock('../../home.js', () => ({ homeDir: () => env.home }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn() }));
vi.mock('../../memory/message-store.js', () => ({ insertMessage: vi.fn() }));
vi.mock('../../memory/embeddings.js', () => ({ refreshEmbedding: vi.fn() }));

import { importTechnique } from '../share-import.js';
import { TECHNIQUES_DIR } from '../store.js';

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

async function expectMySkill(buffer: Buffer): Promise<void> {
  const { techniqueId } = await importTechnique(buffer);
  expect(techniqueId).toBe('my-skill');
  const r = row(techniqueId);
  expect(r.state).toBe('draft');
  expect(r.name).toBe('My Skill');
  expect(r.description).toBe('Does a thing');
  expect(r.imported_from).toBe('skill:My Skill');
  expect(fs.readFileSync(path.join(r.directory_path, 'TECHNIQUE.md'), 'utf-8')).toBe(SKILL);
  expect(fs.readFileSync(path.join(r.directory_path, 'scripts', 'run.py'), 'utf-8')).toBe('print(1)');
  expect(fs.existsSync(path.join(r.directory_path, 'SKILL.md'))).toBe(false);
}

describe('a skill folder imports as a draft', () => {
  it('a root SKILL.md with its files arrives as an imported draft', async () => {
    await expectMySkill(await zipOf({ 'SKILL.md': SKILL, 'scripts/run.py': 'print(1)' }));
  });

  it('the same files inside one top folder arrive the same way', async () => {
    await expectMySkill(await zipOf({ 'my-skill/SKILL.md': SKILL, 'my-skill/scripts/run.py': 'print(1)' }));
  });

  it('a SKILL.md without a name is refused and leaves no folder', async () => {
    await expect(importTechnique(await zipOf({ 'SKILL.md': '---\ndescription: No name\n---\n\nSteps.' })))
      .rejects.toThrow('A skill folder needs a name in its SKILL.md header; nothing was imported.');
    expect(fs.existsSync(TECHNIQUES_DIR) ? fs.readdirSync(TECHNIQUES_DIR) : []).toEqual([]);
  });

  it('a zip with neither a manifest nor a SKILL.md gets today\'s message', async () => {
    await expect(importTechnique(await zipOf({ 'README.md': 'hello' })))
      .rejects.toThrow('Not a Dojo technique package: manifest.json missing.');
  });

  it('a Dojo package imports as before', async () => {
    const { techniqueId } = await importTechnique(await zipOf({
      'manifest.json': JSON.stringify({
        format: 'dojo-technique', version: 1,
        technique: { id: 'demo-tech', name: 'Demo', description: 'Does a demo', tags: [], version: 1, author_agent_name: null },
        exported_at: '2026-10-30T00:00:00.000Z', placeholders: [],
      }),
      'TECHNIQUE.md': '# Demo\n\nSteps.',
    }));
    expect(techniqueId).toBe('demo-tech');
    expect(row(techniqueId).imported_from).toBe('demo-tech');
    expect(row(techniqueId).state).toBe('draft');
  });
});
