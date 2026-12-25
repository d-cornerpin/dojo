// A technique export carries only the technique's own folder. A file its text names elsewhere on the Mac, private or
// not, becomes a setup step, is named to the owner, is not in the package and is never given to the reviewing model.
// Driven through exportTechnique, what the dashboard's Export button calls, with fake files in a scratch home.

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import unzipper from 'unzipper';

const mockDb = vi.hoisted(() => ({ current: null as unknown }));
vi.mock('../../db/connection.js', () => ({ getDb: () => mockDb.current, getDbPath: () => ':memory:', closeDb: vi.fn() }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn() }));
vi.mock('../../memory/embeddings.js', () => ({ refreshEmbedding: vi.fn() }));
vi.mock('../../agent/model.js', () => ({ callModel: vi.fn().mockRejectedValue(new Error('no model in tests')) }));
vi.mock('../../config/platform.js', () => ({ getTrainerAgentId: () => 'trainer' }));

const home = fs.mkdtempSync(path.join(process.env.DOJO_TEST_HOME_ROOT || os.tmpdir(), 'technique-bundle-'));
vi.stubEnv('DOJO_HOME', home);
const { runMigrations } = await import('../../db/migrations.js');
const { createTechnique } = await import('../store.js');
const { exportTechnique } = await import('../share-export.js');
const { callModel } = await import('../../agent/model.js');

const at = (rel: string): string => path.join(home, rel);
/** Files the technique names and must not carry, with the text that would show it got out. */
const HELD_BACK: Array<[string, string]> = [
  ['.dojo/data/dojo.db', 'MARK-DATABASE'],
  ['.dojo/secrets.yaml', 'MARK-KEYS'],
  ['Documents/client.pdf', 'MARK-CLIENT'],
  ['Projects/notes.txt', 'MARK-ORDINARY'],
];

let left: string[] = [];
let inPackage = '';
let givenToModel = '';

beforeAll(async () => {
  for (const [rel, mark] of HELD_BACK) {
    fs.mkdirSync(path.dirname(at(rel)), { recursive: true });
    fs.writeFileSync(at(rel), mark);
  }
  mockDb.current = new Database(path.join(home, 'engine.db'));
  runMigrations();
  const seed = mockDb.current as Database.Database;
  seed.prepare(`INSERT INTO providers (id, name, type, base_url, auth_type, is_validated, created_at, updated_at)
    VALUES ('local', 'Local', 'openai-compatible', 'http://127.0.0.1:1/v1', 'none', 1, datetime('now'), datetime('now'))`).run();
  seed.prepare(`INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window, is_enabled, created_at, updated_at)
    VALUES ('test-model', 'local', 'Test', 'test', '["text"]', 128000, 1, datetime('now'), datetime('now'))`).run();
  seed.prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('trainer_agent_model', 'test-model')").run();
  const named = HELD_BACK.map(([rel]) => `Read \`${at(rel)}\` first.`);
  const technique = createTechnique({
    name: 'names-files', displayName: 'Names files', description: 'd', instructions: `# T\n${named.join('\n')}\n`, validateReferences: false,
  } as never);
  const out = await exportTechnique(technique.id);
  const chunks: Buffer[] = [];
  for await (const c of out.stream) chunks.push(Buffer.from(c));
  const zip = await unzipper.Open.buffer(Buffer.concat(chunks));
  inPackage = (await Promise.all(zip.files.map(async (f) => `${f.path}\n${(await f.buffer()).toString('utf-8')}`))).join('\n');
  left = out.missingFiles;
  givenToModel = JSON.stringify(vi.mocked(callModel).mock.calls);
});
afterAll(() => {
  (mockDb.current as Database.Database).close();
  vi.unstubAllEnvs();
  fs.rmSync(home, { recursive: true, force: true });
});

describe('a technique export never copies a file from outside its folder', () => {
  it.each(HELD_BACK)('%s becomes a setup step, is named, is not in the package and is not given to the model', (rel, mark) => {
    expect(left).toContain(at(rel));
    expect(inPackage).toContain(`Provide \\"~/${rel}\\"`);
    expect(inPackage).not.toContain(mark);
    expect(givenToModel).not.toContain(mark);
  });
});
