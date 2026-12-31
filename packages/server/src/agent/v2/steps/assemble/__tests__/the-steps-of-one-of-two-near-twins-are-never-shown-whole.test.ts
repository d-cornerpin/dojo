// The engine shows one technique's steps whole only when it fits clearly better than the next one. Of two near twins it
// names both, with what tells them apart, and the agent chooses. The real injector and vector search; faked: the embedding.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../../../../db/connection.js', () => ({ getDb: () => mockDb.current!, getDbPath: () => ':memory:' }));
vi.mock('../../../../../gateway/ws.js', () => ({ broadcast: vi.fn() }));
import { runMigrations } from '../../../../../db/migrations.js';
import { embeddingModelKey } from '../../../../../memory/embedding-model.js';
import { advance, initState } from '../../../state.js';
import { injectTechniqueAndGapHints } from '../technique-hints.js';

const AGENT = 'helper', ASK = 'How many people filled in the web form last week? Leave out the refunds.';
let root = '';
const db = () => mockDb.current!;
/** `near` is the similarity the search gives it. */
function technique(id: string, description: string, near: number): void {
  const dir = path.join(root, id); fs.mkdirSync(dir); fs.writeFileSync(path.join(dir, 'TECHNIQUE.md'), `# Steps\nThe steps of ${id}.\n`);
  db().prepare("INSERT INTO techniques (id,name,description,state,directory_path,enabled) VALUES (?,?,?,'published',?,1)").run(id, `Name ${id}`, description, dir);
  const v = new Float32Array([near, Math.sqrt(1 - near * near)]);
  db().prepare('INSERT INTO embeddings (id,source_type,source_id,agent_id,content_preview,embedding,embedding_model,dimensions) VALUES (?,?,?,NULL,?,?,?,2)')
    .run(`e-${id}`, 'technique', id, id, Buffer.from(v.buffer), embeddingModelKey());
}
async function shown(): Promise<string> {
  const messages: Array<{ role: string; content: unknown }> = [{ role: 'user', content: ASK }];
  await injectTechniqueAndGapHints(advance(initState({ agentId: AGENT } as Parameters<typeof initState>[0]), { loopCount: 1 }), { agentId: AGENT, personSaid: ASK, mctx: {} as never, messages: messages as never });
  return messages.slice(1).map((m) => String(m.content)).join('\n');
}
beforeEach(() => {
  vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ embedding: [1, 0] })));
  mockDb.current = new Database(':memory:'); runMigrations();
  root = fs.mkdtempSync(path.join(process.env.DOJO_TEST_HOME_ROOT || os.tmpdir(), 'twins-'));
  db().prepare("INSERT INTO agents (id,name,status,classification,created_by) VALUES (?,?,'idle','apprentice','primary')").run(AGENT, AGENT);
});
afterEach(() => { vi.unstubAllGlobals(); mockDb.current?.close(); fs.rmSync(root, { recursive: true, force: true }); });

describe('techniques that fit a request well', () => {
  it('two that fit about equally are both named with their descriptions, neither with its steps', async () => {
    technique('with-refunds', 'Counts the forms, refunds included.', 0.786);
    technique('without-refunds', 'Counts the forms, refunds left out.', 0.746);
    const out = await shown();
    expect(out).toContain('- **Name with-refunds** (with-refunds): Counts the forms, refunds included.');
    expect(out).toContain('- **Name without-refunds** (without-refunds): Counts the forms, refunds left out.');
    expect(out).not.toContain('The steps of');
  });

  it('one that fits clearly better has its steps shown, and the next is named', async () => {
    technique('late-bills', 'Chases late bills.', 0.712);
    technique('invoices', 'Files invoices.', 0.602);
    const out = await shown();
    expect(out).toContain('The steps of late-bills.');
    expect(out).not.toContain('The steps of invoices.');
    expect(out).toContain('- **Name invoices** (invoices)');
  });
});
