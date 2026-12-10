// A Google picture connection is checked with Google's own key header, and a refused key is said in plain words.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import realOs from 'node:os';
import path from 'node:path';

vi.mock('../../../home.js', async () => {
  const p = await import('node:path');
  const o = await import('node:os');
  const dir = p.join((process.env.DOJO_TEST_HOME_ROOT || o.tmpdir()), 'dojo-google-key-check');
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

const KEY = 'AIza-test-key-123';
const calls: Array<{ url: string; headers: Record<string, string> }> = [];
let answer: { status: number; body: unknown } = { status: 200, body: { models: [] } };

beforeEach(() => {
  fs.rmSync(path.join(process.env.DOJO_TEST_HOME_ROOT || realOs.tmpdir(), 'dojo-google-key-check'), { recursive: true, force: true });
  clearSecretsCache();
  mockDb.current = new Database(':memory:');
  runMigrations();
  calls.length = 0;
  answer = { status: 200, body: { models: [] } };
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url: String(url), headers: (init?.headers ?? {}) as Record<string, string> });
    return new Response(JSON.stringify(answer.body), { status: answer.status });
  }));
});
afterEach(() => { vi.unstubAllGlobals(); mockDb.current?.close(); mockDb.current = null; });

const post = (p: string, body?: unknown): Promise<Response> => configRouter.request(p, {
  method: 'POST', headers: { 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});

async function validate(): Promise<{ status: number; text: string }> {
  await post('/providers', { id: 'google', name: 'Google (images)', type: 'openai-compatible', authType: 'api_key',
    baseUrl: 'https://generativelanguage.googleapis.com', credential: KEY, behavesLike: 'gemini-api' });
  const res = await post('/providers/google/validate');
  return { status: res.status, text: await res.text() };
}

describe('a Google key is checked in plain words', () => {
  it('a key Google accepts marks the connection validated, sent only in x-goog-api-key', async () => {
    const r = await validate();
    expect(JSON.parse(r.text)).toEqual({ ok: true, data: { valid: true } });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('https://generativelanguage.googleapis.com/v1beta/models?pageSize=1');
    expect(calls[0].headers['x-goog-api-key']).toBe(KEY);
    expect(calls[0].headers.Authorization).toBeUndefined();
    const row = mockDb.current!.prepare('SELECT is_validated FROM providers WHERE id = ?').get('google') as { is_validated: number };
    expect(row.is_validated).toBe(1);
  });

  it('a key Google calls invalid gets the key sentence, and the key is never echoed', async () => {
    answer = { status: 400, body: { error: { message: `API key not valid: ${KEY}`, status: 'INVALID_ARGUMENT', details: [{ reason: 'API_KEY_INVALID' }] } } };
    const r = await validate();
    expect(r.status).toBe(400);
    expect(JSON.parse(r.text).error).toBe('Google did not accept the API key saved for this connection. Copy the key again from Google AI Studio into Settings → Providers.');
    expect(r.text).not.toContain(KEY);
  });

  it('a key refused for permission gets the permission sentence', async () => {
    answer = { status: 403, body: { error: { message: 'Permission denied', status: 'PERMISSION_DENIED' } } };
    const r = await validate();
    expect(r.status).toBe(400);
    expect(JSON.parse(r.text).error).toBe('Google refused this key (permission denied). The Gemini API may not be turned on for the key\'s project in Google AI Studio.');
    expect(calls.every((c) => !c.url.includes(KEY))).toBe(true);
  });
});
