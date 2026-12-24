// A technique export copies a file its text names into the package only when that file may leave the Mac. The
// database, a backup, a copy the Dojo set aside, the keys file (by name or through a link), a .env and anything in
// ~/.ssh become a manual step instead, are not in the package and are never given to the model that reviews it.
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
/** Each file a technique may name and must not carry, with the text that would show it got out. */
const HELD_BACK: Array<[string, string]> = [
  ['.dojo/data/dojo.db', 'MARK-DATABASE'],
  ['.dojo/data/backups/dojo-pre-a.db', 'MARK-DATA-BACKUP'],
  ['.dojo/backups/x.db', 'MARK-BACKUP'],
  ['.dojo-backup-20261201/data/dojo.db', 'MARK-SET-ASIDE'],
  ['.dojo/secrets.yaml', 'MARK-KEYS'],
  ['.ssh/id_ed25519.pub', 'MARK-PUBLIC-KEY'],
  ['Projects/.env', 'MARK-ENV'],
];
/** A link to the keys file under a harmless name: its text is the keys file's text. */
const LINK: [string, string] = ['notes.yaml', 'MARK-KEYS'];
const ORDINARY: [string, string] = ['Projects/notes.txt', 'MARK-ORDINARY'];

let resolved: Array<{ reference: { raw: string }; action: string }> = [];
let inPackage = '';
let givenToModel = '';
const actionFor = (rel: string) => resolved.find((r) => r.reference.raw === at(rel))?.action;

beforeAll(async () => {
  for (const [rel, mark] of [...HELD_BACK, ORDINARY]) {
    fs.mkdirSync(path.dirname(at(rel)), { recursive: true });
    fs.writeFileSync(at(rel), mark);
  }
  fs.symlinkSync(at('.dojo/secrets.yaml'), at(LINK[0]));
  mockDb.current = new Database(path.join(home, 'engine.db'));
  runMigrations();
  const seed = mockDb.current as Database.Database;
  seed.prepare(`INSERT INTO providers (id, name, type, base_url, auth_type, is_validated, created_at, updated_at)
    VALUES ('local', 'Local', 'openai-compatible', 'http://127.0.0.1:1/v1', 'none', 1, datetime('now'), datetime('now'))`).run();
  seed.prepare(`INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window, is_enabled, created_at, updated_at)
    VALUES ('test-model', 'local', 'Test', 'test', '["text"]', 128000, 1, datetime('now'), datetime('now'))`).run();
  seed.prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('trainer_agent_model', 'test-model')").run();
  const named = [...HELD_BACK, LINK, ORDINARY].map(([rel]) => `Read \`${at(rel)}\` first.`);
  const technique = createTechnique({
    name: 'names-files', displayName: 'Names files', description: 'd', instructions: `# T\n${named.join('\n')}\n`, validateReferences: false,
  } as never);
  const out = await exportTechnique(technique.id);
  const chunks: Buffer[] = [];
  for await (const c of out.stream) chunks.push(Buffer.from(c));
  const zip = await unzipper.Open.buffer(Buffer.concat(chunks));
  inPackage = (await Promise.all(zip.files.map(async (f) => `${f.path}\n${(await f.buffer()).toString('utf-8')}`))).join('\n');
  resolved = out.autoResolutions;
  givenToModel = JSON.stringify(vi.mocked(callModel).mock.calls);
});
afterAll(() => {
  (mockDb.current as Database.Database).close();
  vi.unstubAllEnvs();
  fs.rmSync(home, { recursive: true, force: true });
});

describe('a technique export never bundles a sensitive file', () => {
  it.each([...HELD_BACK, LINK])('%s becomes a manual step, is not in the package and is not given to the model', (rel, mark) => {
    expect(actionFor(rel)).toBe('declared_as_manual_step');
    expect(inPackage).not.toContain(mark);
    expect(givenToModel).not.toContain(mark);
  });

  it('an ordinary file is bundled and the model reviews it', () => {
    expect(actionFor(ORDINARY[0])).toBe('bundled');
    expect(inPackage).toContain(ORDINARY[1]);
    expect(givenToModel).toContain(ORDINARY[1]);
  });
});
