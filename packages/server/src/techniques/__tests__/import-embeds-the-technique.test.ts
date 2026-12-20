// An imported technique must be added to the meaning-search index, like one made or edited by hand,
// so the agents can find it by asking.
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';
import Database from 'better-sqlite3';

const env = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const fsx = require('node:fs'); const osx = require('node:os'); const px = require('node:path');
  return { db: null as unknown, home: fsx.mkdtempSync(px.join(osx.tmpdir(), 'tech-import-')) as string };
});
vi.mock('../../db/connection.js', () => ({ getDb: () => env.db }));
vi.mock('../../home.js', () => ({ homeDir: () => env.home }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn() }));
vi.mock('../../memory/message-store.js', () => ({ insertMessage: vi.fn() }));
const refreshEmbedding = vi.hoisted(() => vi.fn());
vi.mock('../../memory/embeddings.js', () => ({ refreshEmbedding }));

import { runMigrations } from '../../db/migrations.js';
import { importTechnique } from '../share-import.js';

beforeEach(() => {
  fs.rmSync(path.join(env.home, '.dojo'), { recursive: true, force: true });
  const db = new Database(':memory:');
  env.db = db;
  runMigrations(db);
  refreshEmbedding.mockReset();
});
afterEach(() => { (env.db as Database.Database).close(); });
afterAll(() => { fs.rmSync(env.home, { recursive: true, force: true }); });

describe('importing a technique', () => {
  it('adds it to the search index under its new id', async () => {
    const zip = new JSZip();
    zip.file('manifest.json', Buffer.from(JSON.stringify({
      format: 'dojo-technique', version: 1,
      technique: { id: 'demo-tech', name: 'Demo', description: 'Does a demo', tags: ['sample'], version: 1, author_agent_name: null },
      exported_at: '2026-10-30T00:00:00.000Z', placeholders: [],
    })));
    zip.file('TECHNIQUE.md', Buffer.from('# Demo\n\nSteps.'));
    await importTechnique(await zip.generateAsync({ type: 'nodebuffer' }));
    expect(refreshEmbedding).toHaveBeenCalledTimes(1);
    expect(refreshEmbedding).toHaveBeenCalledWith('technique', 'demo-tech', null, expect.stringMatching(/^Demo/));
  });
});
