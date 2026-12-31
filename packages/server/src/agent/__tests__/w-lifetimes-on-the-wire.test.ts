// Every kind of local call, at four sizes of Mac, against every way the writer can be assigned.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';
import os from 'node:os';
const cur = vi.hoisted(() => ({ db: null as any, url: '' }));
vi.mock('../../logger.js', () => ({ createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }));
vi.mock('../../gateway/routes/services.js', () => ({ recordProviderError: vi.fn(), recordProviderSuccess: vi.fn() }));
vi.mock('../../db/connection.js', () => ({ getDb: () => cur.db, closeDb: vi.fn(), getDbPath: () => ':memory:' }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../memory/embedding-model.js', async (o) => ({ ...(await o() as object), getEmbeddingConfig: () => ({ provider: 'ollama', model: 'nomic-embed-text', dimensions: 768, baseUrl: cur.url, batchSize: 50 }), readEmbeddingConfig: () => ({ provider: 'ollama', model: 'nomic-embed-text', dimensions: 768, baseUrl: cur.url, batchSize: 50 }) }));
import { runMigrations } from '../../db/migrations.js';
import { callModel, clearClientCache } from '../model.js';
import { decide, __forgetResidencyForTests } from '../decide.js';
import { UTILITY_PURPOSES } from '../utility-dial.js';
import { StandIn } from './ollama-stand-in.js';
import { seed, WRITER, DECIDER, EMBEDDER, AGENT, sleep } from './w-harness.js';

const GB = 1e9;
let o: StandIn;
const up = async (room = Infinity, minuteMs = 60_000, load = 50): Promise<void> => {
  o = new StandIn({ [WRITER]: { bytes: 3.4 * GB, loadMs: load }, [DECIDER]: { bytes: 2.8 * GB, loadMs: load }, [EMBEDDER]: { bytes: 0.3 * GB, loadMs: load }, [AGENT]: { bytes: 2 * GB, loadMs: load } }, room, minuteMs);
  await o.start(); cur.url = o.url; seed(cur.db, o.url); clearClientCache(); __forgetResidencyForTests();
};
beforeEach(() => { cur.db = new Database(':memory:'); runMigrations(cur.db); });
afterEach(async () => { vi.restoreAllMocks(); await o.stop(); cur.db.close(); });
const mac = (gib: number): void => { vi.spyOn(os, 'totalmem').mockReturnValue(gib * 2 ** 30); };
const call = (modelId: string, purpose?: string) => callModel({ agentId: 'a1', modelId, systemPrompt: '', messages: [{ role: 'user', content: 'hello there' }], tools: false, ...(purpose ? { purpose } : {}) });
const tier = (t: string): void => { cur.db.prepare('INSERT OR REPLACE INTO router_tier_models (tier_id, model_id, priority) VALUES (?, ?, 5)').run(t, 'm-writer'); };
const auto = (): void => { cur.db.prepare("UPDATE agents SET model_id = 'auto' WHERE id = 'a1'").run(); };

const ways: Array<[string, () => void, boolean]> = [
  ['nobody', () => {}, false],
  ['a fixed agent', () => { cur.db.prepare("UPDATE agents SET model_id = 'm-writer'").run(); }, true],
  ['a terminated agent', () => { cur.db.prepare("UPDATE agents SET model_id = 'm-writer', status = 'terminated'").run(); }, false],
  ['the light tier with an auto agent', () => { tier('light'); auto(); }, true],
  ['the standard tier with an auto agent', () => { tier('standard'); auto(); }, true],
  ['the heavy tier with an auto agent', () => { tier('heavy'); auto(); }, true],
  ['the heavy tier with no auto agent', () => { tier('heavy'); }, false],
  ['the system tier with an auto agent', () => { cur.db.prepare("DELETE FROM router_tier_models WHERE tier_id = 'system'").run(); tier('system'); auto(); }, false],
];
describe('lifetime sent', () => {
  for (const gib of [8, 16, 18, 24]) for (const [name, arrange, shared] of ways) {
    it(`${gib} GiB, writer assigned to ${name}`, async () => {
      mac(gib); await up(); arrange();
      const want = gib > 16 || shared ? '30m' : '5m';
      for (const p of UTILITY_PURPOSES) { await call('m-writer', p); expect([p, o.bodies.at(-1)!.body.keep_alive]).toEqual([p, want]); }
      await call('m-writer'); expect(o.bodies.at(-1)!.body.keep_alive).toBeUndefined();            // an agent's turn on the writer
      await call('m-writer', 'agent_turn'); expect(o.bodies.at(-1)!.body.keep_alive).toBeUndefined();
      await call('m-agent', 'ask_title'); expect(o.bodies.at(-1)!.body.keep_alive).toBeUndefined();  // another local model
      await decide({ message: 'x' }, { q: { type: 'noul', instructions: 'Is it?' } }, { purpose: 't' });
      expect(o.bodies.at(-1)!.body).toMatchObject({ model: DECIDER, keep_alive: gib > 16 ? -1 : '30m' });
    });
  }
});

describe('a runner that keeps lifetimes as Ollama does', () => {
  it('a writer loaded for ever stays through quiet and agent turns; the first engine job ends that; it then leaves', async () => {
    mac(16); await up(Infinity, 60); o.preload(WRITER, Infinity);   // a "minute" is 60 ms
    await sleep(1000); expect(o.loaded.has(WRITER)).toBe(true);
    await call('m-writer'); await sleep(600); expect(o.loaded.get(WRITER)?.life).toBe(Infinity);   // an agent turn changes nothing
    await call('m-writer', 'ask_title'); expect(o.loaded.get(WRITER)?.life).toBe(5);
    await sleep(500); expect(o.loaded.has(WRITER)).toBe(false);
  });
  it('a larger Mac gives the writer back after 30 quiet minutes, one kept for ever too', async () => {
    mac(128); await up(Infinity, 20); o.preload(WRITER, Infinity);   // a "minute" is 20 ms
    await call('m-writer', 'ask_title'); expect(o.loaded.get(WRITER)?.life).toBe(30);
    await sleep(900); expect(o.loaded.has(WRITER)).toBe(false);
  });
  it('an agent turn after an engine job inherits its lifetime and restarts its clock', async () => {
    mac(16); await up(Infinity, 60);
    await call('m-writer', 'ask_title'); await sleep(200); await call('m-writer'); await sleep(200);
    expect(o.loaded.get(WRITER)?.life).toBe(5); await sleep(250); expect(o.loaded.has(WRITER)).toBe(false);
  });
  it('an assignment made while a job loads: that job keeps the lifetime and the window it began with; the next carries both new ones', async () => {
    mac(16); await up(Infinity, 60_000, 400);
    const first = call('m-writer', 'ask_title'); await sleep(150);
    cur.db.prepare("UPDATE agents SET model_id = 'm-writer'").run(); await first;
    expect(o.bodies[0].body).toMatchObject({ keep_alive: '5m', options: { num_ctx: 2048 } });
    await call('m-writer', 'ask_title'); expect(o.bodies[1].body.keep_alive).toBe('30m'); expect(o.bodies[1].body.options.num_ctx).toBeGreaterThan(2048);
    cur.db.prepare("UPDATE agents SET model_id = 'm-agent'").run();
    expect(o.loaded.get(WRITER)?.life).toBe(30);   // nothing else tells Ollama until the next job
    await call('m-writer', 'ask_title'); expect(o.loaded.get(WRITER)?.life).toBe(5);
  });
  it('a loading agent model takes the resting writer before the decision model', async () => {
    mac(16); await up(7.2 * GB); o.preload(DECIDER, Infinity); await call('m-writer', 'ask_title');
    await call('m-agent'); expect(o.evicted[0]).toBe(WRITER); expect(o.loaded.has(DECIDER)).toBe(true);
  });
});
