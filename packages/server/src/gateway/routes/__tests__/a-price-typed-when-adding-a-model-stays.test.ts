// A price typed on an add-model form is the owner's: the route marks the row when the request says the
// price was typed, and an unmarked row keeps the mark off so the public list still owns it.
import { describe, it, expect, beforeEach, afterEach, beforeAll, afterAll, vi } from 'vitest';
import Database from 'better-sqlite3';
import http from 'node:http';
import realOs from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';

// The platform resolves `~/.dojo` in exactly one place — `src/home.ts` — so that is
// what a test redirects. Computed inside the factory, which runs before this module's
// own bindings initialise.
vi.mock('../../../home.js', async () => {
  const p = await import('node:path');
  const o = await import('node:os');
  const dir = p.join((process.env.DOJO_TEST_HOME_ROOT || o.tmpdir()), 'dojo-add-price-typed');
  return {
    homeDir: (): string => dir,
    dojoDir: (...segs: string[]): string => p.join(dir, '.dojo', ...segs),
  };
});

const mockDb: { current: Database.Database | null } = { current: null };

vi.mock('../../../db/connection.js', async () => {
  const os = await import('node:os');
  const p = await import('node:path');
  return {
    getDb: () => {
      if (!mockDb.current) throw new Error('test DB not initialized');
      return mockDb.current;
    },
    closeDb: vi.fn(),
    getDbPath: () => p.join((process.env.DOJO_TEST_HOME_ROOT || os.tmpdir()), 'dojo-add-price-typed', 'dojo.db'),
  };
});
vi.mock('../../ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
// The pricing sync asks the credential store for the provider's key before fetching; a fake one is enough.
vi.mock('../../../config/loader.js', async (importActual) => {
  const actual = await importActual<typeof import('../../../config/loader.js')>();
  return { ...actual, getProviderCredential: () => 'sk-test-key' };
});

import { runMigrations } from '../../../db/migrations.js';
import { configRouter } from '../config.js';
import { syncAllProviderPricing } from '../../../services/pricing-sync.js';

// The stub: an OpenAI-compatible server whose /v1/models list prices ds4 at 0.4 / 1.6 per million tokens.
let server: http.Server;
let stubRoot = '';

beforeAll(async () => {
  server = http.createServer((req, res) => {
    if (req.url?.startsWith('/v1/models')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        object: 'list',
        data: [{ id: 'ds4', pricing: { prompt: '0.0000004', completion: '0.0000016' } }],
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

beforeEach(() => {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  mockDb.current = db;
  runMigrations();
  db.prepare(
    `INSERT INTO providers (id, name, type, base_url, auth_type, is_validated)
     VALUES ('local-ds4', 'Local DS4', 'openai-compatible', ?, 'api_key', 1)`,
  ).run(stubRoot);
});

afterEach(() => {
  mockDb.current?.close();
  mockDb.current = null;
});

const send = (method: string, p: string, body?: unknown): Promise<Response> =>
  configRouter.request(p, {
    method,
    headers: { 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

const addModel = (body: Record<string, unknown>): Promise<Response> =>
  send('POST', '/providers/local-ds4/add-model', body);

const priceRow = (): { input_cost_per_m: number; output_cost_per_m: number; price_set_by_owner: number } =>
  mockDb.current!
    .prepare('SELECT input_cost_per_m, output_cost_per_m, price_set_by_owner FROM models WHERE api_model_id = ?')
    .get('ds4') as { input_cost_per_m: number; output_cost_per_m: number; price_set_by_owner: number };

describe('a price typed when adding a model stays', () => {
  it('a price typed on the add form marks the row and survives the list sync', async () => {
    const res = await addModel({
      apiModelId: 'ds4', capabilities: ['text'], inputCostPerM: 7, outputCostPerM: 9, priceSetByOwner: true,
    });
    expect(res.status).toBe(201);
    expect(priceRow()).toEqual({ input_cost_per_m: 7, output_cost_per_m: 9, price_set_by_owner: 1 });

    await syncAllProviderPricing();

    expect(priceRow()).toEqual({ input_cost_per_m: 7, output_cost_per_m: 9, price_set_by_owner: 1 });
  });

  it('a pre-filled price the owner did not touch keeps the mark off', async () => {
    const res = await addModel({ apiModelId: 'ds4', capabilities: ['text'], inputCostPerM: 0.4, outputCostPerM: 1.6 });
    expect(res.status).toBe(201);
    expect(priceRow().price_set_by_owner).toBe(0);
  });
});
