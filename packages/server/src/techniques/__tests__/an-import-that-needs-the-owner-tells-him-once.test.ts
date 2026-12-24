// An import that needs the owner says so truthfully: the Trainer is told to write in its own chat (it cannot message him)
// and to hand a ready import to the main agent, never to publish it; the owner gets one card that stands until it is
// published or deleted, whether or not a Trainer is there to take the hand-off.
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';
import Database from 'better-sqlite3';

const env = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const fsx = require('node:fs'); const osx = require('node:os'); const px = require('node:path');
  return { db: null as unknown, home: fsx.mkdtempSync(px.join(osx.tmpdir(), 'tech-import-owner-')) as string };
});
vi.mock('../../db/connection.js', () => ({ getDb: () => env.db, getDbPath: () => ':memory:', closeDb: vi.fn() }));
vi.mock('../../home.js', () => ({ homeDir: () => env.home }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn(), stampPersistedRow: (e: unknown) => e }));
vi.mock('../../memory/embeddings.js', () => ({ refreshEmbedding: vi.fn() }));
vi.mock('../../agent/runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: vi.fn(async () => undefined) }) }));

import { runMigrations } from '../../db/migrations.js';
import { clearPlatformConfigCache, getOwnerName } from '../../config/platform.js';
import { importTechnique } from '../share-import.js';
import { publishTechnique } from '../store.js';
import { servedOwnerNotices } from '../../healer/owner-notice-kinds.js';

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

async function importWith(manualSteps: string[] | null): Promise<string> {
  const zip = new JSZip();
  zip.file('manifest.json', Buffer.from(JSON.stringify({
    format: 'dojo-technique', version: 1,
    technique: { id: 'demo-tech', name: 'Demo', description: 'Does a demo', tags: [], version: 1, author_agent_name: null },
    exported_at: '2026-10-30T00:00:00.000Z', placeholders: [],
  })));
  zip.file('TECHNIQUE.md', Buffer.from('# Demo\n\nSteps.'));
  if (manualSteps) zip.file('dependencies.json', Buffer.from(JSON.stringify({ version: 1, manual_steps: manualSteps })));
  return (await importTechnique(await zip.generateAsync({ type: 'nodebuffer' }))).techniqueId;
}

const setupCards = (): string[] => servedOwnerNotices().map((c) => c.cardKey).filter((k) => k.startsWith('techniquesetup:'));

async function handOff(): Promise<string> {
  const db = env.db as Database.Database;
  return vi.waitFor(() => {
    const row = db.prepare('SELECT content FROM messages WHERE agent_id = ?').get(TRAINER) as { content: string } | undefined;
    if (!row) throw new Error('no hand-off yet');
    return row.content;
  });
}

describe('an import that needs the owner tells him once', () => {
  it('the hand-off sends the Trainer to its own chat and the main agent, never to message him or publish', async () => {
    await importWith(['Sign in to the demo service once.']);
    const text = await handOff();
    expect(text).not.toContain(`message ${getOwnerName()}`);
    expect(text).not.toContain('publish_technique');
    expect(text).toContain('send_to_agent');
    expect(text).not.toContain('\u2014');
  });

  it('a draft import with no dependency file asks for neither a finalize nor that file', async () => {
    await importWith(null);
    const text = await handOff();
    expect(text).not.toContain('technique_finalize');
    expect(text).not.toContain('dependencies.json and');
    expect(text).not.toContain('and dependencies.json');
    expect(text).toContain('already a draft');
  });

  it('one manual step gives one card that stands until the technique is published', async () => {
    const id = await importWith(['Sign in to the demo service once.']);
    await handOff();
    expect(setupCards()).toEqual([`techniquesetup:${id}`]);
    expect(setupCards()).toEqual([`techniquesetup:${id}`]);
    publishTechnique(id);
    expect(setupCards()).toEqual([]);
  });

  it('an import with no manual step and no placeholder makes no card', async () => {
    await importWith([]);
    await handOff();
    expect(setupCards()).toEqual([]);
  });

  it.each([
    ['no Trainer row at all', (db: Database.Database) => { db.prepare('DELETE FROM agents').run(); db.prepare("DELETE FROM config WHERE key = 'trainer_agent_id'").run(); }],
    ['a terminated Trainer', (db: Database.Database) => {
      db.prepare('DELETE FROM agents').run(); db.prepare("DELETE FROM config WHERE key = 'trainer_agent_id'").run();
      db.prepare("INSERT INTO agents (id, name, status, config, classification) VALUES ('trainer', 'trainer', 'terminated', '{}', 'sensei')").run();
    }],
  ])('with %s the card is still raised', async (_label, setUp) => {
    setUp(env.db as Database.Database);
    clearPlatformConfigCache();
    const id = await importWith(['Sign in to the demo service once.']);
    await vi.waitFor(() => expect(setupCards()).toEqual([`techniquesetup:${id}`]));
  });
});
