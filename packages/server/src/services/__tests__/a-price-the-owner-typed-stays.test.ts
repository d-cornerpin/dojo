// A price the owner typed on the Models page is his: the pricing route marks the row when it writes a
// price, a save that names no price leaves the mark off, and the public list no longer rewrites it.
import { describe, it, expect, beforeEach, afterEach, beforeAll, afterAll, vi } from 'vitest';
import Database from 'better-sqlite3';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';

vi.mock('../../home.js', async () => {
  const p = await import('node:path');
  const o = await import('node:os');
  const dir = p.join((process.env.DOJO_TEST_HOME_ROOT || o.tmpdir()), 'dojo-price-owner-typed');
  return {
    homeDir: (): string => dir,
    dojoDir: (...segs: string[]): string => p.join(dir, '.dojo', ...segs),
  };
});

const mockDb: { current: Database.Database | null } = { current: null };

vi.mock('../../db/connection.js', () => ({
  getDb: () => {
    if (!mockDb.current) throw new Error('test DB not initialized');
    return mockDb.current;
  },
  closeDb: vi.fn(),
}));
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
// Both sync paths ask the credential store for the provider's key before fetching; a fake one is enough.
vi.mock('../../config/loader.js', async (importActual) => {
  const actual = await importActual<typeof import('../../config/loader.js')>();
  return { ...actual, getProviderCredential: () => 'sk-test-key' };
});

import { runMigrations } from '../../db/migrations.js';
import { configRouter } from '../../gateway/routes/config.js';
import { syncLitellmPricing } from '../litellm-pricing-sync.js';
import { syncAllProviderPricing } from '../pricing-sync.js';

// ── The stub: an OpenAI-compatible server whose catalog lives at /v1/models ──

let server: http.Server;
let stubRoot = '';
const hits: string[] = [];

beforeAll(async () => {
  server = http.createServer((req, res) => {
    hits.push(req.url ?? '');
    if (req.url?.startsWith('/v1/models')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        object: 'list',
        data: [{
          id: 'deepseek-v4',
          pricing: {
            prompt: '0.0000004', completion: '0.0000016',
            input_cache_read: '0.0000001', input_cache_write: '0.0000025',
            input_cache_write_1h: '0.000005',
          },
        }],
      }));
      return;
    }
    res.writeHead(404, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: { message: 'not found' } }));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  stubRoot = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()));
});

function seedModel(id: string, apiModelId = 'test'): void {
  const db = mockDb.current!;
  db.prepare(`
    INSERT INTO providers (id, name, type, base_url, auth_type, is_validated, created_at, updated_at)
    VALUES (?, ?, 'openai-compatible', ?, 'api_key', 1, datetime('now'), datetime('now'))
  `).run(id, id, stubRoot);
  db.prepare(`
    INSERT INTO models (id, provider_id, name, api_model_id, context_window, max_output_tokens,
                        input_cost_per_m, output_cost_per_m, is_enabled, created_at, updated_at)
    VALUES (?, ?, 'Test model', ?, 128000, 8192, 1, 2, 1, datetime('now'), datetime('now'))
  `).run(id, id, apiModelId);
}

function seedAnthropicModel(id: string): void {
  const db = mockDb.current!;
  db.prepare(`
    INSERT INTO providers (id, name, type, base_url, auth_type, is_validated, created_at, updated_at)
    VALUES (?, ?, 'anthropic', NULL, 'api_key', 1, datetime('now'), datetime('now'))
  `).run(id, id);
  db.prepare(`
    INSERT INTO models (id, provider_id, name, api_model_id, context_window, max_output_tokens,
                        input_cost_per_m, output_cost_per_m, is_enabled, created_at, updated_at)
    VALUES (?, ?, 'Anthropic model', 'claude-test', 200000, 8192, 1, 2, 1, datetime('now'), datetime('now'))
  `).run(id, id);
}

/** Answer the LiteLLM price index with this body on a 200. Fake data only, no wire is touched. */
function answerList(entries: Record<string, unknown>): void {
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, text: async () => JSON.stringify(entries) })));
}

function priceRow(id: string): { input_cost_per_m: number; output_cost_per_m: number; price_set_by_owner: number } {
  return mockDb.current!
    .prepare('SELECT input_cost_per_m, output_cost_per_m, price_set_by_owner FROM models WHERE id = ?')
    .get(id) as { input_cost_per_m: number; output_cost_per_m: number; price_set_by_owner: number };
}

beforeEach(() => {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  mockDb.current = db;
  runMigrations();
  hits.length = 0;
});

afterEach(() => {
  vi.unstubAllGlobals();
  mockDb.current?.close();
  mockDb.current = null;
});

const put = (p: string, body: unknown): Promise<Response> => configRouter.request(p, {
  method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
});

describe('a price the owner typed stays', () => {
  it('a save naming both token prices keeps them and marks the row as the owner\'s', async () => {
    seedModel('typed');
    await put('/models/typed/pricing', { inputCostPerM: 7, outputCostPerM: 9 });

    expect(priceRow('typed')).toEqual({ input_cost_per_m: 7, output_cost_per_m: 9, price_set_by_owner: 1 });
  });

  it('a save that names no price leaves the mark off', async () => {
    seedAnthropicModel('unit-only');
    answerList({ 'claude-test': { input_cost_per_token: 0.000003, output_cost_per_token: 0.000015,
      cache_read_input_token_cost: 0.0000003, litellm_provider: 'anthropic' } });
    await syncLitellmPricing();

    await put('/models/unit-only/pricing', { pricingUnit: 'token' });

    expect(priceRow('unit-only').price_set_by_owner).toBe(0);
    const cacheRead = mockDb.current!.prepare(
      'SELECT cache_read_cost_per_m FROM models WHERE id = ?',
    ).get('unit-only') as { cache_read_cost_per_m: number | null };
    expect(cacheRead.cache_read_cost_per_m).toBeCloseTo(0.3, 9);
  });

  it('a typed price after a list sync replaces the list\'s cache prices with the owner\'s', async () => {
    seedAnthropicModel('typed-after-sync');
    answerList({ 'claude-test': { input_cost_per_token: 0.000003, output_cost_per_token: 0.000015,
      cache_read_input_token_cost: 0.0000003, cache_creation_input_token_cost: 0.00000375,
      cache_creation_input_token_cost_above_1hr: 0.000006, litellm_provider: 'anthropic' } });
    await syncLitellmPricing();

    const before = mockDb.current!.prepare(
      'SELECT cache_read_cost_per_m, cache_write_cost_per_m, cache_write_1h_cost_per_m FROM models WHERE id = ?',
    ).get('typed-after-sync') as { cache_read_cost_per_m: number | null; cache_write_cost_per_m: number | null; cache_write_1h_cost_per_m: number | null };
    expect(before.cache_read_cost_per_m).toBeCloseTo(0.3, 9);
    expect(before.cache_write_cost_per_m).toBeCloseTo(3.75, 9);
    expect(before.cache_write_1h_cost_per_m).toBeCloseTo(6, 9);

    await put('/models/typed-after-sync/pricing', { inputCostPerM: 7, outputCostPerM: 9 });

    expect(priceRow('typed-after-sync')).toEqual({ input_cost_per_m: 7, output_cost_per_m: 9, price_set_by_owner: 1 });
    const caches = mockDb.current!.prepare(
      'SELECT cache_read_cost_per_m, cache_write_cost_per_m, cache_write_1h_cost_per_m FROM models WHERE id = ?',
    ).get('typed-after-sync') as { cache_read_cost_per_m: number | null; cache_write_cost_per_m: number | null; cache_write_1h_cost_per_m: number | null };
    expect(caches).toEqual({ cache_read_cost_per_m: null, cache_write_cost_per_m: null, cache_write_1h_cost_per_m: null });
  });

  it('a list sync leaves a row whose price the owner saved alone', async () => {
    seedAnthropicModel('kept');
    await put('/models/kept/pricing', { inputCostPerM: 7, outputCostPerM: 9 });
    answerList({ 'claude-test': { input_cost_per_token: 0.000003, output_cost_per_token: 0.000015,
      cache_read_input_token_cost: 0.0000003, litellm_provider: 'anthropic' } });

    await syncLitellmPricing();

    expect(priceRow('kept')).toEqual({ input_cost_per_m: 7, output_cost_per_m: 9, price_set_by_owner: 1 });
    const caches = mockDb.current!.prepare(
      'SELECT cache_read_cost_per_m, cache_write_cost_per_m, cache_write_1h_cost_per_m FROM models WHERE id = ?',
    ).get('kept') as { cache_read_cost_per_m: number | null; cache_write_cost_per_m: number | null; cache_write_1h_cost_per_m: number | null };
    expect(caches).toEqual({ cache_read_cost_per_m: null, cache_write_cost_per_m: null, cache_write_1h_cost_per_m: null });
  });

  it('a row the owner never edited takes the list\'s prices at the sync', async () => {
    seedAnthropicModel('untyped');
    answerList({ 'claude-test': { input_cost_per_token: 0.000003, output_cost_per_token: 0.000015, litellm_provider: 'anthropic' } });

    await syncLitellmPricing();

    const row = priceRow('untyped');
    expect(row.input_cost_per_m).toBeCloseTo(3, 9);
    expect(row.output_cost_per_m).toBeCloseTo(15, 9);
    expect(row.price_set_by_owner).toBe(0);
  });

  it('a sync of the provider\'s /models list leaves the typed row and fills the untouched one', async () => {
    seedModel('sync-typed', 'deepseek-v4');
    seedModel('sync-untyped', 'deepseek-v4');
    await put('/models/sync-typed/pricing', { inputCostPerM: 7, outputCostPerM: 9 });

    await syncAllProviderPricing();

    expect(priceRow('sync-typed')).toEqual({ input_cost_per_m: 7, output_cost_per_m: 9, price_set_by_owner: 1 });
    const untyped = priceRow('sync-untyped');
    expect(untyped.input_cost_per_m).toBeCloseTo(0.4, 9);
    expect(untyped.output_cost_per_m).toBeCloseTo(1.6, 9);
    expect(untyped.price_set_by_owner).toBe(0);
  });

  it('a validate against the same list leaves the typed row alone', async () => {
    seedModel('validate-typed', 'deepseek-v4');
    await put('/models/validate-typed/pricing', { inputCostPerM: 7, outputCostPerM: 9 });

    const res = await configRouter.request('/providers/validate-typed/validate', { method: 'POST' });

    expect(res.status).toBe(200);
    expect(priceRow('validate-typed')).toEqual({ input_cost_per_m: 7, output_cost_per_m: 9, price_set_by_owner: 1 });
  });

  it('a /models entry carrying the provider\'s own cache prices fills the untouched row\'s cache columns', async () => {
    seedModel('cache-untyped', 'deepseek-v4');

    await syncAllProviderPricing();

    const caches = mockDb.current!.prepare(
      'SELECT cache_read_cost_per_m, cache_write_cost_per_m FROM models WHERE id = ?',
    ).get('cache-untyped') as { cache_read_cost_per_m: number | null; cache_write_cost_per_m: number | null };
    expect(caches.cache_read_cost_per_m).toBeCloseTo(0.1, 9);
    expect(caches.cache_write_cost_per_m).toBeCloseTo(2.5, 9);
  });

  it('a validate against the same list fills the untouched row\'s cache columns too', async () => {
    seedModel('validate-cache', 'deepseek-v4');

    const res = await configRouter.request('/providers/validate-cache/validate', { method: 'POST' });

    expect(res.status).toBe(200);
    const caches = mockDb.current!.prepare(
      'SELECT cache_read_cost_per_m, cache_write_cost_per_m FROM models WHERE id = ?',
    ).get('validate-cache') as { cache_read_cost_per_m: number | null; cache_write_cost_per_m: number | null };
    expect(caches.cache_read_cost_per_m).toBeCloseTo(0.1, 9);
    expect(caches.cache_write_cost_per_m).toBeCloseTo(2.5, 9);
  });

  it('the list\'s one-hour cache price fills the untouched row and leaves the owner\'s alone', async () => {
    seedModel('h1-untyped', 'deepseek-v4');
    seedModel('h1-typed', 'deepseek-v4');
    await put('/models/h1-typed/pricing', { inputCostPerM: 7, outputCostPerM: 9 });

    await syncAllProviderPricing();

    const read = (id: string): number | null => (mockDb.current!.prepare(
      'SELECT cache_write_1h_cost_per_m FROM models WHERE id = ?',
    ).get(id) as { cache_write_1h_cost_per_m: number | null }).cache_write_1h_cost_per_m;
    expect(read('h1-untyped')).toBeCloseTo(5, 9);
    expect(read('h1-typed')).toBeNull();
  });
});
