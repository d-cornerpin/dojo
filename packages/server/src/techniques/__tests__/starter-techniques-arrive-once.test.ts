// The three starter techniques arrive once on every Dojo: installed published under the name Dojo, never
// reinstated after a deletion, and never overwriting one the owner already has under the same id.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest';
import Database from 'better-sqlite3';

const env = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const fsx = require('node:fs'); const osx = require('node:os'); const px = require('node:path');
  return { db: null as unknown, home: fsx.mkdtempSync(px.join(osx.tmpdir(), 'dojo-starters-')) as string };
});
vi.mock('../../db/connection.js', () => ({ getDb: () => env.db, getDbPath: () => ':memory:', closeDb: vi.fn() }));
vi.mock('../../home.js', () => ({ homeDir: () => env.home }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn() }));
vi.mock('../../memory/embeddings.js', () => ({ refreshEmbedding: vi.fn() }));
vi.mock('../../prompt/assembler.js', async (orig) => ({ ...(await orig<typeof import('../../prompt/assembler.js')>()), readPlatformTemplate: vi.fn() }));

import { runMigrations } from '../../db/migrations.js';
import { readPlatformTemplate } from '../../prompt/assembler.js';
import { installStarterTechniquesOnce, STARTER_TECHNIQUES } from '../starters.js';
import { createTechnique, deleteTechnique, getTechnique, getTechniqueDetail } from '../store.js';

const db = (): Database.Database => env.db as Database.Database;
const rows = (table: string) => db().prepare(`SELECT * FROM ${table}`).all();
const starterKeys = () =>
  db().prepare("SELECT key FROM config WHERE key LIKE 'starter_technique.%'").all() as Array<{ key: string }>;

beforeEach(() => {
  fs.rmSync(path.join(env.home, '.dojo'), { recursive: true, force: true });
  env.db = new Database(':memory:');
  runMigrations();
  vi.mocked(readPlatformTemplate).mockImplementation(() => '# Steps\n1. Do the thing.\n');
});
afterEach(() => { db().close(); });
afterAll(() => { fs.rmSync(env.home, { recursive: true, force: true }); });

describe('the starter techniques', () => {
  it('the first run makes the three listed techniques, each published, author Dojo', () => {
    installStarterTechniquesOnce();
    expect(STARTER_TECHNIQUES.map((s) => s.id)).toEqual(['daily-brief', 'fill-in-a-form', 'spending-tracker']);
    for (const starter of STARTER_TECHNIQUES) {
      const t = getTechnique(starter.id);
      expect(t, starter.id).not.toBeNull();
      expect(t!.state).toBe('published');
      expect(t!.authorAgentName).toBe('Dojo');
      expect(t!.name).toBe(starter.displayName);
    }
  });

  it('a second run adds nothing and changes nothing', () => {
    installStarterTechniquesOnce();
    const before = { techniques: rows('techniques'), config: rows('config') };
    installStarterTechniquesOnce();
    expect({ techniques: rows('techniques'), config: rows('config') }).toEqual(before);
  });

  it('after deleting one and running again, it stays deleted', () => {
    installStarterTechniquesOnce();
    expect(deleteTechnique('daily-brief')).toBe(true);
    installStarterTechniquesOnce();
    expect(getTechnique('daily-brief')).toBeNull();
    expect(getTechnique('fill-in-a-form')).not.toBeNull();
  });

  it('a technique the owner already has with id daily-brief is left untouched', () => {
    createTechnique({
      name: 'daily-brief', displayName: 'My brief', description: 'mine',
      instructions: '# Mine\n1. My step.\n', publish: false, authorAgentName: 'Owner',
    });
    installStarterTechniquesOnce();
    const t = getTechnique('daily-brief')!;
    expect(t.name).toBe('My brief');
    expect(t.state).toBe('draft');
    expect(getTechniqueDetail('daily-brief')!.instructions).toBe('# Mine\n1. My step.\n');
  });

  // A rollback puts the older database back and leaves the technique folders as they are.
  const rolledBackDatabase = (): void => { db().close(); env.db = new Database(':memory:'); runMigrations(); };
  const folder = path.join(env.home, '.dojo', 'techniques', 'daily-brief');

  it('after a rollback and a new update, the untouched starters come back', () => {
    installStarterTechniquesOnce();
    rolledBackDatabase();
    installStarterTechniquesOnce();
    for (const starter of STARTER_TECHNIQUES) expect(getTechnique(starter.id)?.state, starter.id).toBe('published');
  });

  it.each([
    ['edited steps', 'TECHNIQUE.md', '# Steps\n1. My own step.\n'],
    ['an added file', 'notes.txt', 'mine'],
    ['edited dependencies', 'dependencies.json', '{"manual_steps":["mine"]}'],
  ])('a folder with %s is left alone', (_what, file, content) => {
    installStarterTechniquesOnce();
    fs.writeFileSync(path.join(folder, file), content);
    rolledBackDatabase();
    installStarterTechniquesOnce();
    expect(fs.readFileSync(path.join(folder, file), 'utf-8')).toBe(content);
  });

  it('when every file is missing, nothing is made and no starter_technique. key is set', () => {
    vi.mocked(readPlatformTemplate).mockImplementation(() => null);
    installStarterTechniquesOnce();
    expect(rows('techniques')).toEqual([]);
    expect(starterKeys()).toEqual([]);
  });

  it('the shipped daily-brief file installs, published', async () => {
    const real = await vi.importActual<typeof import('../../prompt/assembler.js')>('../../prompt/assembler.js');
    vi.mocked(readPlatformTemplate).mockImplementation(real.readPlatformTemplate);
    installStarterTechniquesOnce();
    const t = getTechnique('daily-brief');
    expect(t).not.toBeNull();
    expect(t!.state).toBe('published');
    expect(t!.authorAgentName).toBe('Dojo');
    expect(t!.name).toBe('Daily brief');
    expect(t!.tags).toEqual(['brief', 'routine']);
    const shipped = fs.readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../../templates/TECHNIQUE-daily-brief.md'), 'utf-8');
    expect(fs.readFileSync(path.join(t!.directoryPath, 'TECHNIQUE.md'), 'utf-8')).toBe(shipped);
    for (const s of ['Daily brief', 'calendar_agenda_ms', 'voice_call']) expect(shipped).toContain(s);
    expect(shipped).not.toContain('\u2014');
    expect(shipped).not.toContain('~');
    expect(shipped).not.toContain('/Users/');
  });

  it('the shipped fill-in-a-form file installs, published', async () => {
    const real = await vi.importActual<typeof import('../../prompt/assembler.js')>('../../prompt/assembler.js');
    vi.mocked(readPlatformTemplate).mockImplementation(real.readPlatformTemplate);
    installStarterTechniquesOnce();
    const t = getTechnique('fill-in-a-form');
    expect(t).not.toBeNull();
    expect(t!.state).toBe('published');
    expect(t!.authorAgentName).toBe('Dojo');
    expect(t!.name).toBe('Fill in a form from an email');
    expect(t!.tags).toEqual(['forms', 'pdf', 'email']);
    const shipped = fs.readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../../templates/TECHNIQUE-fill-in-a-form.md'), 'utf-8');
    expect(fs.readFileSync(path.join(t!.directoryPath, 'TECHNIQUE.md'), 'utf-8')).toBe(shipped);
    for (const s of ['Fill in a form from an email', 'pdf_fill_form', 'outlook_reply']) expect(shipped).toContain(s);
    expect(shipped).not.toContain('\u2014');
    expect(shipped).not.toContain('~');
    expect(shipped).not.toContain('/Users/');
  });

  it('the shipped spending-tracker file installs, published', async () => {
    const real = await vi.importActual<typeof import('../../prompt/assembler.js')>('../../prompt/assembler.js');
    vi.mocked(readPlatformTemplate).mockImplementation(real.readPlatformTemplate);
    installStarterTechniquesOnce();
    const t = getTechnique('spending-tracker');
    expect(t).not.toBeNull();
    expect(t!.state).toBe('published');
    expect(t!.authorAgentName).toBe('Dojo');
    expect(t!.name).toBe('Spending tracker from a bank export');
    expect(t!.tags).toEqual(['money', 'spreadsheet']);
    const shipped = fs.readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../../templates/TECHNIQUE-spending-tracker.md'), 'utf-8');
    expect(fs.readFileSync(path.join(t!.directoryPath, 'TECHNIQUE.md'), 'utf-8')).toBe(shipped);
    for (const s of ['Spending tracker from a bank export', 'office_append_spreadsheet_rows', 'One tracker']) expect(shipped).toContain(s);
    expect(shipped).not.toContain('\u2014');
    expect(shipped).not.toContain('~');
    expect(shipped).not.toContain('/Users/');
  });
});
