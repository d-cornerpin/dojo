import { describe, it, expect, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';
import os from 'node:os';
const cur = vi.hoisted(() => ({ db: null as any, url: '' }));
vi.mock('../../logger.js', () => ({ createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }));
vi.mock('../../gateway/routes/services.js', () => ({ recordProviderError: vi.fn(), recordProviderSuccess: vi.fn() }));
vi.mock('../../db/connection.js', () => ({ getDb: () => cur.db, closeDb: vi.fn(), getDbPath: () => ':memory:' }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../memory/embedding-model.js', async (o) => ({ ...(await o() as object), getEmbeddingConfig: () => ({ provider: 'ollama', model: 'nomic-embed-text', dimensions: 768, baseUrl: cur.url, batchSize: 50 }), readEmbeddingConfig: () => ({ provider: 'ollama', model: 'nomic-embed-text', dimensions: 768, baseUrl: cur.url, batchSize: 50 }) }));
import { runMigrations } from '../../db/migrations.js';
import { clearClientCache } from '../model.js';
import { insertInboundMessageIfAbsent } from '../../work/ask-title.js';
import { generateEmbedding } from '../../memory/embeddings.js';
import { StandIn } from './ollama-stand-in.js';
import { seed, WRITER, DECIDER, EMBEDDER, AGENT, sleep } from './w-harness.js';
import { withTitleOrder } from '../../work/title-order.js';
let o: StandIn;
const content = 'please sort the holiday photos for me';
async function store(room: number, loadMs: number) {
  cur.db = new Database(':memory:'); runMigrations(cur.db); vi.spyOn(os, 'totalmem').mockReturnValue(16 * 2 ** 30);
  o = new StandIn({ [WRITER]: { bytes: 3.4e9, loadMs }, [DECIDER]: { bytes: 2.8e9, loadMs: 2300 }, [EMBEDDER]: { bytes: 0.3e9, loadMs: 500 }, [AGENT]: { bytes: 2e9, loadMs: 1500 } }, room);
  await o.start(); cur.url = o.url; seed(cur.db, o.url); clearClientCache();
  o.preload(DECIDER, Infinity);
  insertInboundMessageIfAbsent({ id: 'm1', agentId: 'a1', role: 'user', content, channel: 'dashboard', senderId: 'owner', authorized: true });
}
const titled = () => vi.waitFor(() => expect(cur.db.prepare("SELECT title FROM work WHERE kind = 'ask'").get()?.title).toMatch(/sorting the photos/i), { timeout: 6500 });
afterEach(async () => { vi.restoreAllMocks(); await o.stop(); cur.db.close(); });
describe('the first search after a quiet spell', () => {
  for (const room of [Infinity, 6e9]) it('finishes before the title, room ' + room, async () => {
    await store(room, 4000);
    await withTitleOrder('a1', async ready => {
      await sleep(120);
      const start = Date.now();
      expect(await generateEmbedding(content, { agentId: 'a1' })).toBeTruthy();
      expect(Date.now() - start).toBeLessThan(1000);
      expect(o.loads[WRITER]).toBeUndefined();
      ready();
      await titled();
    });
    expect(o.loaded.get(WRITER)?.life).toBe(5);
  }, 15000);
  for (const end of ['failed','stopped','absent']) it('still writes when the turn is ' + end, async () => {
    await store(Infinity, 1);
    if (end !== 'absent') await withTitleOrder('a1', async () => {
      await sleep(30);
      expect(o.loads[WRITER]).toBeUndefined();
      if (end === 'failed') throw Error('preflight');
    }).catch(e => expect(e.message).toBe('preflight'));
    await titled();
  }, 12000);
});
