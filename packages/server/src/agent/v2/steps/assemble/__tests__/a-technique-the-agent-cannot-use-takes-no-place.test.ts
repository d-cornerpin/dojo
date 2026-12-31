// The suggestion made at the start of a turn, through the real injector and the real vector search; only the embedding service is faked.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../../../../db/connection.js', () => ({ getDb: () => mockDb.current!, getDbPath: () => ':memory:' }));
vi.mock('../../../../../gateway/ws.js', () => ({ broadcast: vi.fn() }));
vi.mock('../../../../../memory/integration-status-lane.js', async (original) => ({
  ...(await original<typeof import('../../../../../memory/integration-status-lane.js')>()), usableIntegrationFamilies: async () => new Set(['google']),
}));
import { runMigrations } from '../../../../../db/migrations.js';
import { embeddingModelKey } from '../../../../../memory/embedding-model.js';
import { deriveLegacyGrants } from '../../../../access/derive.js';
import { forgetAccessGrants } from '../../../../access/read.js';
import { advance, initState } from '../../../state.js';
import { injectTechniqueAndGapHints } from '../technique-hints.js';

const AGENT = 'helper';
let root = '';
const db = () => mockDb.current!;
/** `near` is the similarity the search gives it. */
function technique(id: string, near: number, md = '# Steps\nDo the plain steps.\n'): void {
  const dir = path.join(root, id); fs.mkdirSync(dir); fs.writeFileSync(path.join(dir, 'TECHNIQUE.md'), md);
  db().prepare("INSERT INTO techniques (id,name,description,state,directory_path,enabled) VALUES (?,?,?,'published',?,1)").run(id, `Name ${id}`, 'About it', dir);
  const v = new Float32Array([near, Math.sqrt(1 - near * near)]);
  db().prepare('INSERT INTO embeddings (id,source_type,source_id,agent_id,content_preview,embedding,embedding_model,dimensions) VALUES (?,?,?,NULL,?,?,?,2)')
    .run(`e-${id}`, 'technique', id, id, Buffer.from(v.buffer), embeddingModelKey());
}
function grant(ids: string[] | '*'): void {
  const g = deriveLegacyGrants(AGENT); g.techniques = ids;
  db().prepare('UPDATE agents SET permissions = ? WHERE id = ?').run(JSON.stringify({ grants: g }), AGENT); forgetAccessGrants();
}
async function shown(): Promise<string> {
  const messages: Array<{ role: string; content: unknown }> = [{ role: 'user', content: 'Do the job' }];
  const state = advance(initState({ agentId: AGENT } as Parameters<typeof initState>[0]), { loopCount: 1 });
  await injectTechniqueAndGapHints(state, { agentId: AGENT, personSaid: 'Do the job', mctx: {} as never, messages: messages as never });
  return JSON.stringify(messages.slice(1));
}
beforeEach(() => {
  vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ embedding: [1, 0] })));
  mockDb.current = new Database(':memory:'); runMigrations();
  root = fs.mkdtempSync(path.join(process.env.DOJO_TEST_HOME_ROOT || os.tmpdir(), 'no-place-'));
  db().prepare("INSERT INTO agents (id,name,status,classification,created_by) VALUES (?,?,'idle','apprentice','primary')").run(AGENT, AGENT);
});
afterEach(() => { vi.unstubAllGlobals(); mockDb.current?.close(); fs.rmSync(root, { recursive: true, force: true }); });

describe('a technique the agent cannot use takes no place among the suggestions', () => {
  it('six closer ones it is not granted do not hide the one it is', async () => {
    for (let i = 0; i < 6; i++) technique(`denied-${i}`, 0.99);
    technique('allowed', 0.9); grant(['allowed']);
    const out = await shown();
    expect(out).toContain('Name allowed'); expect(out).not.toContain('denied');
  });
  it('six closer ones that need an account it does not have do not hide the one it can run', async () => {
    for (let i = 0; i < 6; i++) technique(`office-${i}`, 0.99, '# Steps\nUse outlook_move_to_folder.\n');
    technique('plain', 0.9); grant('*');
    const out = await shown();
    expect(out).toContain('Name plain'); expect(out).not.toContain('office');
  });
  it('at most three are named', async () => {
    for (let i = 0; i < 9; i++) technique(`fits-${i}`, 0.5); grant('*');
    expect(((await shown()).match(/Name fits-/g) ?? []).length).toBe(3);
  });
});
