// A Google picture connection lists only Google's picture models, priced where the Dojo knows the price, and a
// model added from it is a picture model, never a chat model. A Google chat row with no declaration is untouched.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import realOs from 'node:os';
import path from 'node:path';

vi.mock('../../../home.js', async () => {
  const p = await import('node:path');
  const o = await import('node:os');
  const dir = p.join((process.env.DOJO_TEST_HOME_ROOT || o.tmpdir()), 'dojo-google-browse');
  return { homeDir: (): string => dir, dojoDir: (...segs: string[]): string => p.join(dir, '.dojo', ...segs) };
});
const mockDb: { current: Database.Database | null } = { current: null };
vi.mock('../../../db/connection.js', () => ({
  getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
  closeDb: vi.fn(),
}));
vi.mock('../../ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

import { runMigrations } from '../../../db/migrations.js';
import { clearSecretsCache } from '../../../config/loader.js';
import { configRouter } from '../config.js';

const GOOGLE_LIST = { models: [
  { name: 'models/gemini-9-pro', displayName: 'Gemini 9 Pro', inputTokenLimit: 1_000_000, supportedGenerationMethods: ['generateContent'] },
  { name: 'models/gemini-nano-banana-3', displayName: 'Nano Banana 3', inputTokenLimit: 131_072, outputTokenLimit: 32_768, supportedGenerationMethods: ['generateContent'] },
  { name: 'models/gemini-9-flash-image', displayName: 'Gemini 9 Flash Image', supportedGenerationMethods: ['generateContent'] },
  { name: 'models/gemini-nano-banana-2.1', displayName: 'Nano Banana 2.1', supportedGenerationMethods: ['generateContent'] },
  { name: 'models/text-embedding-image-9', supportedGenerationMethods: ['embedContent'] },
] };
const calls: Array<{ url: string; headers: Record<string, string> }> = [];

beforeEach(() => {
  fs.rmSync(path.join(process.env.DOJO_TEST_HOME_ROOT || realOs.tmpdir(), 'dojo-google-browse'), { recursive: true, force: true });
  clearSecretsCache();
  mockDb.current = new Database(':memory:');
  runMigrations();
  calls.length = 0;
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url: String(url), headers: (init?.headers ?? {}) as Record<string, string> });
    const body = String(url).includes('/v1beta/models') ? GOOGLE_LIST : { data: [{ id: 'gemini-9-pro' }] };
    return new Response(JSON.stringify(body), { status: 200 });
  }));
});
afterEach(() => { vi.unstubAllGlobals(); mockDb.current?.close(); mockDb.current = null; });

const post = (p: string, body: unknown): Promise<Response> => configRouter.request(p, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
});
const addProvider = (id: string, baseUrl: string, extra: Record<string, unknown> = {}): Promise<Response> =>
  post('/providers', { id, name: id, type: 'openai-compatible', authType: 'api_key', baseUrl, credential: 'AIza-k', ...extra });

describe('a Google picture connection lists only its picture models, with prices', () => {
  it('browse returns the picture models by name or "banana", the known one priced, the others asking for a token price', async () => {
    await addProvider('google', 'https://generativelanguage.googleapis.com/', { behavesLike: 'gemini-api' });
    const res = await configRouter.request('/providers/google/browse-models?q=gemini');
    const rows = (await res.json() as { data: Array<Record<string, unknown>> }).data;
    expect(rows.map((r) => [r.apiModelId, r.name])).toEqual([['gemini-nano-banana-3', 'Nano Banana 3'],
      ['gemini-9-flash-image', 'Gemini 9 Flash Image'], ['gemini-nano-banana-2.1', 'Nano Banana 2.1']]);
    expect(rows[0]).toMatchObject({ name: 'Nano Banana 3', inputCostPerM: 1.5, outputCostPerM: 30, priceAvailable: true, contextWindow: 131_072 });
    expect(rows[1]).toMatchObject({ inputCostPerM: null, outputCostPerM: null, priceAvailable: false });
    expect(rows[1].outputModalities, 'no image modality, so the Add modal proposes a token price').toBeUndefined();
    expect(calls[0].url).toBe('https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000');
    expect(calls[0].headers['x-goog-api-key']).toBe('AIza-k');
  });

  it('a model added from it is tagged a picture model and not a chat model', async () => {
    await addProvider('google', 'https://generativelanguage.googleapis.com', { behavesLike: 'gemini-api' });
    const res = await post('/providers/google/add-model', { apiModelId: 'gemini-nano-banana-3', name: 'Nano Banana 3', inputCostPerM: 1.5, outputCostPerM: 30 });
    expect(res.status).toBe(201);
    const row = mockDb.current!.prepare('SELECT capabilities FROM models WHERE api_model_id = ?').get('gemini-nano-banana-3') as { capabilities: string };
    expect(JSON.parse(row.capabilities)).toEqual(['image_generation']);
  });

  it('a Google chat row on the same host that declares nothing still browses with the Bearer list', async () => {
    await addProvider('google-chat', 'https://generativelanguage.googleapis.com/v1beta/openai');
    const res = await configRouter.request('/providers/google-chat/browse-models');
    const rows = (await res.json() as { data: Array<Record<string, unknown>> }).data;
    expect(rows.map((r) => r.apiModelId)).toEqual(['gemini-9-pro']);
    expect(calls[0].url).not.toContain('pageSize');
    expect(calls[0].headers.Authorization).toBe('Bearer AIza-k');
    expect(calls[0].headers['x-goog-api-key']).toBeUndefined();
  });
});
